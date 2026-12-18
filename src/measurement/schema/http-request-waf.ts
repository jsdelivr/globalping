import cluster from 'node:cluster';
import { createHash } from 'node:crypto';
import process from 'node:process';
import config from 'config';
import _ from 'lodash';
import { LRUCache } from 'lru-cache';
import apmAgent from 'elastic-apm-node';
import { createWAFPool, type Logger as CorazaLogger, type RequestInfo, type WAFPool } from '@coraza/core';
import { recommended } from '@coraza/coreruleset';
import createHttpError from 'http-errors';
import pTimeout from 'p-timeout';
import { ipcWorker } from '../../lib/ipc/ipc-worker.js';
import { scopedLogger } from '../../lib/logger.js';
import { captureSpan } from '../../lib/metrics.js';
import type { ExtendedContext } from '../../types.js';
import type { HttpRequest, HttpTest, UserRequest } from '../types.js';

type HttpRequestWafConfig = {
	enabled: boolean;
	timeout: number;
	poolSize: number;
	maxPendingChecks: number;
};

// Each pool keeps its own unfinished checks, so checks stuck in a replaced pool don't count against the new one.
type HttpRequestWaf = {
	pool: WAFPool;
	pendingChecks: Set<{ startedAt: number }>;
};

const logger = scopedLogger('http-request-waf');
const wafConfig = config.get<HttpRequestWafConfig>('measurement.httpRequestWaf');

// CRS rules that block a request. Other matches, and the anomaly score, are ignored.
const blockingCrsRules = new Set([
	// null byte
	920270,
	// CR/LF injection, response splitting, request smuggling
	921120,
	921130,
	921160,
	921190,
	// path traversal
	930100,
	930110,
	// unix shell paths, shellshock
	932160,
	932170,
	// php:// wrappers, php serialized objects
	933140,
	933170,
	// SSRF to metadata or localhost addresses, prototype pollution
	934110,
	934130,
	// XSS
	941100,
	941101,
	941110,
	941160,
	941330,
	941340,
	941390,
	// SQLi
	942100,
	942101,
	942160,
	942170,
	942280,
	942390,
	942400,
	// java, OGNL, Spring4Shell, Log4Shell (944110 and 944151 match everything 944100 and 944150 do)
	944110,
	944130,
	944151,
]);

// CRS runs t:utf8toUnicode before t:urlDecodeUni, which keeps only the low byte of each character,
// so non-latin text (e.g., Arabic slugs) turns into quotes and parentheses that libinjection reads as SQL.
const crsTransformationOverrides = `
SecRuleUpdateActionById 930110 "t:none,t:urlDecodeUni,t:removeNulls,t:cmdLine"
SecRuleUpdateActionById 941100 "t:none,t:urlDecodeUni,t:htmlEntityDecode,t:jsDecode,t:cssDecode,t:removeNulls"
SecRuleUpdateActionById 941101 "t:none,t:urlDecodeUni,t:htmlEntityDecode,t:jsDecode,t:cssDecode,t:removeNulls"
SecRuleUpdateActionById 941110 "t:none,t:urlDecodeUni,t:htmlEntityDecode,t:jsDecode,t:cssDecode,t:removeNulls"
SecRuleUpdateActionById 941160 "t:none,t:urlDecodeUni,t:htmlEntityDecode,t:jsDecode,t:cssDecode,t:removeNulls"
SecRuleUpdateActionById 942100 "t:none,t:urlDecodeUni,t:removeNulls"
SecRuleUpdateActionById 942101 "t:none,t:urlDecodeUni,t:removeNulls"
`;

// Only the block rules are loaded. CRS numbers detection rules x100-x999 within each request category (911-944);
// lower IDs are setup and paranoia-level rules and stay. Response rules never run, as only the request is processed.
const crsOtherRuleRemovals = _.range(911, 945).flatMap((category) => {
	const removals = [];
	let start = category * 1000 + 100;

	for (const id of _.sortBy([ ...blockingCrsRules ].filter(id => Math.floor(id / 1000) === category))) {
		if (id > start) {
			removals.push(`SecRuleRemoveById ${start}-${id - 1}`);
		}

		start = id + 1;
	}

	return [ ...removals, `SecRuleRemoveById ${start}-${category * 1000 + 999}` ];
}).join('\n');

const corazaLogger: CorazaLogger = {
	debug: () => {},
	info: (message, meta) => logger.info(message, meta),
	warn: (message, meta) => logger.warn(message, meta),
	error: (message, meta) => logger.error(message, meta),
};

// A check normally takes milliseconds. @coraza/core keeps a dead worker in the pool, and checks sent to it never finish.
const stuckCheckTime = 2_000;
const minRestartInterval = 60_000;

let waf: HttpRequestWaf | null = null;
let lastRestartAt = 0;

const createHttpRequestWaf = async (): Promise<HttpRequestWaf> => ({
	pool: await createWAFPool({
		rules: recommended({ paranoia: 2, exclude: [], extra: `${crsTransformationOverrides}${crsOtherRuleRemovals}\n` }),
		mode: 'detect',
		size: wafConfig.poolSize,
		logger: corazaLogger,
	}),
	pendingChecks: new Set(),
});

export const initHttpRequestWaf = async () => {
	if (!wafConfig.enabled) {
		return;
	}

	// Each pool worker reads this when its WASM instance starts. JS regexps differ from Go's and change rule matches.
	process.env['CORAZA_HOST_RX'] = 'off';
	waf = await createHttpRequestWaf();
};

const restartStuckHttpRequestWaf = (current: HttpRequestWaf) => {
	// Sets keep insertion order, so the first check is the oldest one.
	const oldestCheck = current.pendingChecks.values().next().value;

	if (!oldestCheck || Date.now() - oldestCheck.startedAt < stuckCheckTime || Date.now() - lastRestartAt < minRestartInterval) {
		return;
	}

	lastRestartAt = Date.now();
	logger.error('An HTTP request WAF check is stuck. Restarting the WAF.', { pendingChecks: current.pendingChecks.size });

	createHttpRequestWaf().then((replacement) => {
		waf = replacement;
		current.pool.destroy().catch((error: unknown) => logger.error('Failed to stop the stuck HTTP request WAF.', error));
	}).catch((error: unknown) => logger.error('Failed to restart the HTTP request WAF.', error));
};

// Percent-encodes a path or query as the probe sends it: control characters, spaces and non-ASCII characters
// are encoded as UTF-8, existing %XX escapes are kept but uppercased, and a `?` or `#` in `delimiters` is encoded
// so it doesn't end the part early. Lone surrogates are sent as U+FFFD.
const encodeRequestTargetPart = (value: string, delimiters: string): string => value.replace(
	/%[\dA-Fa-f]{2}|[\u0000- \u007f-\u{10ffff}]+|[?#]/gu,
	(match) => {
		if (match.startsWith('%')) {
			return match.toUpperCase();
		}

		if ('?#'.includes(match) && !delimiters.includes(match)) {
			return match;
		}

		return encodeURIComponent(match.toWellFormed());
	},
);

// The following mirror how the probe builds the request (globalping-probe src/command/handlers/http/undici.ts).
export const getRequestTarget = (request: HttpRequest): string => {
	const path = encodeRequestTargetPart(request.path.startsWith('/') ? request.path : `/${request.path}`, '?#');
	const rawQuery = request.query.startsWith('?') ? request.query.slice(1) : request.query;
	const query = request.query.length > 0 ? `?${encodeRequestTargetPart(rawQuery, '#')}` : '';

	return `${path}${query}`;
};

export const getProbeRequest = (target: string, request: HttpRequest, options: Pick<HttpTest, 'protocol' | 'port'>): RequestInfo => {
	return {
		method: request.method,
		url: getRequestTarget(request),
		protocol: 'HTTP/1.1',
		headers: Object.entries({
			..._.mapKeys({ 'Accept-Encoding': 'gzip, deflate, br', ...request.headers }, (_value, key) => key.toLowerCase()),
			'user-agent': 'globalping probe (https://github.com/jsdelivr/globalping)',
			'host': request.host ?? target,
			'connection': 'close',
		}),
		remoteAddr: '192.0.2.1',
		remotePort: 35000,
		serverPort: options.port || (options.protocol === 'HTTP' ? 80 : 443),
	};
};

const getBlockingCrsRules = async (pool: WAFPool, request: RequestInfo): Promise<number[]> => {
	const transaction = await pool.newTransaction();

	try {
		await transaction.processRequestBundle(request, undefined);
		return _.uniq((await transaction.matchedRules()).map(rule => rule.id).filter(id => blockingCrsRules.has(id)));
	} finally {
		// Not awaited: closing queues behind other checks in the same worker and doesn't change the result.
		transaction.close().catch((error: unknown) => logger.error('Failed to close an HTTP request WAF transaction.', error));
	}
};

// Runs in the cluster primary, which holds one WAF for all API processes.
export const checkRequestInWaf = async (request: RequestInfo): Promise<number[] | 'overload'> => {
	if (!waf) {
		throw new Error('The HTTP request WAF is not running.');
	}

	const current = waf;
	restartStuckHttpRequestWaf(current);

	if (current.pendingChecks.size >= wafConfig.maxPendingChecks) {
		return 'overload';
	}

	const check = { startedAt: Date.now() };
	current.pendingChecks.add(check);
	return getBlockingCrsRules(current.pool, request).finally(() => current.pendingChecks.delete(check));
};

// The primary's limit applies only once it reads a check, so each API process also limits the checks it has sent.
// This bounds memory and keeps a slow primary from flooding the IPC channel that credits also use.
// A check is pending until its IPC call ends, also after the request stopped waiting for it.
let pendingIpcChecks = 0;

const checkInPrimary = async (request: RequestInfo): Promise<number[] | 'overload'> => {
	if (pendingIpcChecks >= wafConfig.maxPendingChecks) {
		return 'overload';
	}

	pendingIpcChecks++;

	try {
		return await ipcWorker.request('waf', 'check', [ request ]) as number[] | 'overload';
	} finally {
		pendingIpcChecks--;
	}
};

// In the primary (and single-process runs, e.g. tests) the WAF is called directly.
const checkInWaf = cluster.isPrimary ? checkRequestInWaf : checkInPrimary;

// Most requests repeat exactly, and the result changes only with the rules, so it's kept until the process restarts.
const verdictCache = new LRUCache<string, number[]>({ max: 25_000 });

// Runs before the measurement uses the rate limit. Fails open if the WAF errors, is overloaded, or doesn't answer in time.
export const checkHttpRequestWaf = async (ctx: ExtendedContext, userRequest: UserRequest): Promise<void> => {
	if (!wafConfig.enabled || userRequest.type !== 'http') {
		return;
	}

	const options = userRequest.measurementOptions as HttpTest;
	const request = getProbeRequest(userRequest.target, options.request, options);
	const cacheKey = createHash('sha256').update(JSON.stringify(request)).digest('base64');
	let blockedBy = verdictCache.get(cacheKey);

	if (!blockedBy) {
		let result: number[] | 'overload' | 'timeout';

		try {
			// Cached even if it finishes after the timeout, so the next identical request gets the real result.
			result = await captureSpan('httpRequestWaf', () => pTimeout(checkInWaf(request).then((rules) => {
				if (rules !== 'overload') {
					verdictCache.set(cacheKey, rules);
				}

				return rules;
			}), { milliseconds: wafConfig.timeout, fallback: () => 'timeout' as const }));
		} catch (error) {
			apmAgent.addLabels({ gpHttpRequestWaf: 'error' });
			logger.error('HTTP request WAF check failed. Allowing the request.', error, { target: userRequest.target, httpRequest: options.request });
			return;
		}

		if (result === 'overload') {
			apmAgent.addLabels({ gpHttpRequestWaf: 'overload' });
			logger.warn('HTTP request WAF is overloaded. Allowing the request.', { target: userRequest.target });
			return;
		}

		if (result === 'timeout') {
			apmAgent.addLabels({ gpHttpRequestWaf: 'timeout' });
			logger.warn('HTTP request WAF check timed out. Allowing the request.', { target: userRequest.target, httpRequest: options.request });
			return;
		}

		blockedBy = result;
	}

	if (blockedBy.length === 0) {
		return;
	}

	apmAgent.addLabels({
		gpHttpRequestWaf: 'blocked',
		gpHttpRequestWafRules: blockedBy.join(','),
	});

	logger.warn('Blocked an HTTP measurement request.', {
		rules: blockedBy,
		target: userRequest.target,
		measurementOptions: options,
		userId: ctx.state.user?.id,
		accountId: ctx.state.user?.accountId,
		clientIp: ctx.request.ip,
	});

	// The same response as when the request fails schema validation.
	throw createHttpError(400, 'Parameter validation failed.', {
		type: 'validation_error',
		params: { 'measurementOptions.request': '"measurementOptions.request" contains a value that is not allowed for security reasons' },
	});
};
