import { readFileSync } from 'node:fs';
import _ from 'lodash';
import type { CustomHelpers, ErrorReport } from 'joi';
import { fromProjectRoot } from '../../lib/paths.js';
import { getRequestTarget } from './http-request-waf.js';
import type { HttpRequest } from '../types.js';

type HttpRequestBlacklistRule = (request: HttpRequest) => boolean;

const pathBlacklistPath = fromProjectRoot('data', 'HTTP_REQUEST_BLACKLIST_PATHS.txt');
const blacklistedPaths = readFileSync(pathBlacklistPath, 'utf8')
	.split(/\r?\n/)
	.map(value => value.trim())
	.filter(Boolean)
	.map(value => _.escapeRegExp(value));

if (blacklistedPaths.length === 0) {
	throw new Error('HTTP request blacklist is empty');
}

const blacklistedPathRegExp = new RegExp(`(?:^|/)(?:${blacklistedPaths.join('|')})/?$`, 'i');

// Coraza's cost grows with the request size, and steeply with the number of query params and cookies,
// so larger requests are rejected before the WAF runs. Real traffic stays well below these limits.
// Sizes are counted as Coraza reads them: the encoded URL and the UTF-8 bytes of the headers.
const maxCookies = 32;
const maxQueryParams = 64;
const maxUrlLength = 8 * 1024;
const maxRequestLength = 16 * 1024;

// A % not followed by two hex digits makes the URL invalid. In the path, it also stops Coraza from checking the query.
const malformedPercentEncodingRegExp = /%(?![\dA-Fa-f]{2})/;

const requestBlacklistRules: HttpRequestBlacklistRule[] = [
	(request) => {
		if (blacklistedPathRegExp.test(request.path)) {
			return true;
		}

		try {
			return blacklistedPathRegExp.test(decodeURIComponent(request.path));
		} catch {
			return false;
		}
	},
	(request) => {
		return malformedPercentEncodingRegExp.test(request.path) || malformedPercentEncodingRegExp.test(request.query);
	},
	(request) => {
		// Encoding never makes the URL shorter.
		if (request.path.length + request.query.length > maxUrlLength) {
			return true;
		}

		const urlLength = getRequestTarget(request).length;
		const headersLength = _.sumBy(Object.entries(request.headers), ([ name, value ]) => Buffer.byteLength(name) + Buffer.byteLength(value));

		return urlLength > maxUrlLength
			|| urlLength + headersLength > maxRequestLength;
	},
	(request) => {
		return request.query.split('&').length > maxQueryParams;
	},
	(request) => {
		return _.sumBy(Object.entries(request.headers), ([ name, value ]) => name.toLowerCase() === 'cookie' ? value.split(';').length : 0) > maxCookies;
	},
];

export const joiValidateHttpRequest = (value: HttpRequest, helpers: CustomHelpers): HttpRequest | ErrorReport => {
	if (requestBlacklistRules.some(rule => rule(value))) {
		return helpers.error('http.request.blacklisted');
	}

	return value;
};
