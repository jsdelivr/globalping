import config from 'config';
import apmAgent from 'elastic-apm-node';
import createHttpError from 'http-errors';
import type { ExtendedContext } from '../types.js';
import type { HttpTest, UserRequest } from './types.js';

type HttpAuthConfig = {
	mode: 'off' | 'warn' | 'enforce';
	deprecationDate: string;
	sunsetDate: string;
	infoUrl: string;
};

// The probe overwrites these headers, so they can't carry any input.
const overwrittenHeaders = new Set([ 'user-agent', 'connection', 'host' ]);
const listFormat = new Intl.ListFormat('en', { type: 'conjunction' });

// Paths that don't count as input: common public files, and opt-in `globalping-*` files in folders without dots.
const allowedPaths = [
	/^\/?$/,
	/^\/(?:robots\.txt|favicon\.ico)$/,
	/^\/\.well-known(?:\/[A-Za-z0-9._-]+)*\/?$/,
	/^(?:\/[A-Za-z0-9_-]+)*\/globalping-[A-Za-z0-9._-]+$/,
];

const isAllowedPath = (path: string) => !path.includes('..') && allowedPaths.some(pattern => pattern.test(path));

const getHttpRequestInputs = (userRequest: UserRequest): string[] => {
	if (userRequest.type !== 'http') {
		return [];
	}

	const { path, query, headers } = (userRequest.measurementOptions as HttpTest).request;
	const inputs = [];

	if (!isAllowedPath(path)) {
		inputs.push('path');
	}

	if (query !== '') {
		inputs.push('query');
	}

	if (Object.keys(headers).some(name => !overwrittenHeaders.has(name.toLowerCase()))) {
		inputs.push('headers');
	}

	return inputs;
};

export const checkHttpAuth = (ctx: ExtendedContext, userRequest: UserRequest): void => {
	const inputs = ctx.state.user?.accountId ? [] : getHttpRequestInputs(userRequest);

	if (!inputs.length) {
		return;
	}

	const { mode: configMode, deprecationDate, sunsetDate, infoUrl } = config.get<HttpAuthConfig>('measurement.httpAuth');
	const mode = ctx.get('X-Globalping-Preview') === 'http-auth' ? 'enforce' : configMode;

	apmAgent.addLabels({
		gpHttpAuth: mode,
		gpHttpAuthInputs: inputs.join(','),
		gpUserAgent: ctx.get('User-Agent'),
		gpOrigin: ctx.get('Origin'),
	});

	if (mode === 'enforce') {
		ctx.set('WWW-Authenticate', 'Bearer');
		throw createHttpError(401, `Authentication is required for HTTP measurements with custom ${listFormat.format(inputs)}. Learn more: ${infoUrl}`, { type: 'authentication_required', documentation: infoUrl });
	}

	if (mode === 'warn') {
		const title = 'Anonymous HTTP measurements with custom path, query, or headers are deprecated';
		ctx.set('Deprecation', `@${Date.parse(deprecationDate) / 1000}`);
		ctx.set('Sunset', new Date(sunsetDate).toUTCString());
		ctx.append('Link', [ 'deprecation', 'sunset' ].map(rel => `<${infoUrl}>; rel="${rel}"; type="text/html"; audience="developers users"; title="${title}"`));
	}
};
