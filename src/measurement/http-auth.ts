import config from 'config';
import apmAgent from 'elastic-apm-node';
import type { ExtendedMiddleware } from '../types.js';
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

const getHttpRequestInputs = (userRequest: UserRequest): string[] => {
	if (userRequest.type !== 'http') {
		return [];
	}

	const { path, query, headers } = (userRequest.measurementOptions as HttpTest).request;
	const inputs = [];

	if (path !== '/') {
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

export const httpAuth = (): ExtendedMiddleware => async (ctx, next) => {
	const inputs = ctx.state.user ? [] : getHttpRequestInputs(ctx.request.body as UserRequest);

	if (!inputs.length) {
		await next();
		return;
	}

	const { mode: configMode, deprecationDate, sunsetDate, infoUrl } = config.get<HttpAuthConfig>('measurement.httpAuth');
	const mode = ctx.get('X-Globalping-Preview') === 'http-auth' ? 'enforce' : configMode;

	apmAgent.addLabels({ gpHttpAuth: mode, gpHttpAuthInputs: inputs.join(','), gpUserAgent: ctx.get('User-Agent'), gpOrigin: ctx.get('Origin') });

	if (mode === 'enforce') {
		ctx.status = 401;
		ctx.set('WWW-Authenticate', 'Bearer');

		ctx.body = {
			error: {
				type: 'authentication_required',
				message: `Authentication is required for HTTP measurements with a custom ${listFormat.format(inputs)}.`,
			},
			links: {
				documentation: infoUrl,
			},
		};

		return;
	}

	if (mode === 'warn') {
		ctx.set('Deprecation', `@${Date.parse(deprecationDate) / 1000}`);
		ctx.set('Sunset', new Date(sunsetDate).toUTCString());
		ctx.append('Link', `<${infoUrl}>; rel="deprecation"; type="text/html"`);
	}

	await next();
};
