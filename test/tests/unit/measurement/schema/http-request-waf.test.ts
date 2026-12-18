import { expect } from 'chai';
import apmAgent from 'elastic-apm-node';
import * as sinon from 'sinon';
import * as td from 'testdouble';
import { getProbeRequest } from '../../../../../src/measurement/schema/http-request-waf.js';
import type { HttpRequest, UserRequest } from '../../../../../src/measurement/types.js';
import type { ExtendedContext } from '../../../../../src/types.js';

describe('http request waf', () => {
	describe('getProbeRequest', () => {
		const request = (overrides: Partial<HttpRequest> = {}): HttpRequest => ({ method: 'GET', path: '/', query: '', headers: {}, ...overrides });
		const getUrl = (overrides: Partial<HttpRequest>) => getProbeRequest('example.com', request(overrides), { protocol: 'HTTPS' }).url;

		it('should build the probe request', () => {
			expect(getProbeRequest('example.com', request({ method: 'HEAD', path: '/a', query: 'b=c' }), { protocol: 'HTTPS' })).to.deep.equal({
				method: 'HEAD',
				url: '/a?b=c',
				protocol: 'HTTP/1.1',
				headers: [
					[ 'accept-encoding', 'gzip, deflate, br' ],
					[ 'user-agent', 'globalping probe (https://github.com/jsdelivr/globalping)' ],
					[ 'host', 'example.com' ],
					[ 'connection', 'close' ],
				],
				remoteAddr: '192.0.2.1',
				remotePort: 35000,
				serverPort: 443,
			});
		});

		it('should normalize the path', () => {
			expect(getUrl({ path: '' })).to.equal('/');
			expect(getUrl({ path: 'a/b' })).to.equal('/a/b');
			expect(getUrl({ path: '/a?b#c' })).to.equal('/a%3Fb%23c');
		});

		it('should normalize the query', () => {
			expect(getUrl({ query: '?a=b' })).to.equal('/?a=b');
			expect(getUrl({ query: '?' })).to.equal('/?');
			expect(getUrl({ query: 'a=b?c#d' })).to.equal('/?a=b?c%23d');
		});

		it('should encode like the probe', () => {
			expect(getUrl({ path: '/a b/%2f%e2/ž', query: 'q=%3c x\t' })).to.equal('/a%20b/%2F%E2/%C5%BE?q=%3C%20x%09');
			expect(getUrl({ path: '/\u0000\u007f/%zz' })).to.equal('/%00%7F/%zz');
			expect(getUrl({ path: '/قيادة' })).to.equal('/%D9%82%D9%8A%D8%A7%D8%AF%D8%A9');
		});

		it('should merge headers like the probe', () => {
			const { headers } = getProbeRequest('example.com', request({
				host: 'other.example.com',
				headers: {
					'ACCEPT-ENCODING': 'identity',
					'User-Agent': '${jndi:ldap://x}',
					'Host': 'x',
					'Connection': 'keep-alive',
					'X-Custom': 'value',
				},
			}), { protocol: 'HTTPS' });

			expect(headers).to.deep.equal([
				[ 'accept-encoding', 'identity' ],
				[ 'user-agent', 'globalping probe (https://github.com/jsdelivr/globalping)' ],
				[ 'host', 'other.example.com' ],
				[ 'connection', 'close' ],
				[ 'x-custom', 'value' ],
			]);
		});

		it('should use the port like the probe', () => {
			expect(getProbeRequest('example.com', request(), { protocol: 'HTTP' }).serverPort).to.equal(80);
			expect(getProbeRequest('example.com', request(), { protocol: 'HTTPS' }).serverPort).to.equal(443);
			expect(getProbeRequest('example.com', request(), { protocol: 'HTTP2' }).serverPort).to.equal(443);
			expect(getProbeRequest('example.com', request(), { protocol: 'HTTP', port: 8080 }).serverPort).to.equal(8080);
		});
	});

	describe('WAF checks from an API process', () => {
		const sandbox = sinon.createSandbox();
		const sent: unknown[][] = [];
		let reply: Promise<unknown>;
		let check: (query: string) => Promise<void>;

		before(async () => {
			await td.replaceEsm('node:cluster', null, { isPrimary: false });

			await td.replaceEsm('../../../../../src/lib/ipc/ipc-worker.ts', {
				ipcWorker: { request: (...args: unknown[]) => { sent.push(args); return reply; } },
			});

			const { checkHttpRequestWaf: checkInApiProcess } = await import('../../../../../src/measurement/schema/http-request-waf.js');

			check = query => checkInApiProcess({ state: {}, request: { ip: '192.0.2.10' } } as unknown as ExtendedContext, {
				type: 'http',
				target: 'example.com',
				measurementOptions: { protocol: 'HTTPS', request: { method: 'HEAD', path: '/', query, headers: {} } },
			} as unknown as UserRequest);
		});

		beforeEach(() => {
			sent.length = 0;
		});

		afterEach(() => {
			sandbox.restore();
		});

		after(() => {
			td.reset();
		});

		it('should allow requests without sending them when 64 checks are waiting for the primary', async () => {
			let replyToChecks!: (rules: number[]) => void;
			reply = new Promise((resolve) => { replyToChecks = resolve; });
			const waiting = Array.from({ length: 64 }, (_, i) => check(`id=${i}`));
			const addLabels = sandbox.spy(apmAgent, 'addLabels');

			try {
				await check('id=64');
				expect(sent.length).to.equal(64);
				expect(sent[0]!.slice(0, 2)).to.deep.equal([ 'waf', 'check' ]);
				expect(addLabels.args).to.deep.equal([ [{ gpHttpRequestWaf: 'overload' }] ]);
			} finally {
				replyToChecks([]);
				await Promise.all(waiting);
			}

			await check('id=65');
			expect(sent.length).to.equal(65);
		});

		it('should free the slots of checks that failed', async () => {
			let failChecks!: (error: Error) => void;
			reply = new Promise((_resolve, reject) => { failChecks = reject; });
			const waiting = Array.from({ length: 64 }, (_, i) => check(`failed=${i}`));

			try {
				await check('failed=64');
				expect(sent.length).to.equal(64);
			} finally {
				failChecks(new Error('IPC request "waf.check" timed out.'));
				await Promise.all(waiting);
			}

			await check('failed=65');
			expect(sent.length).to.equal(65);
		});
	});
});
