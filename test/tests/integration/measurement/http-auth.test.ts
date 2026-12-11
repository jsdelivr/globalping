import config from 'config';
import { expect } from 'chai';
import apmAgent from 'elastic-apm-node';
import _ from 'lodash';
import request, { type Agent, type Response } from 'supertest';
import * as sinon from 'sinon';
import { getTestServer } from '../../../utils/server.js';
import { getSignedJwt } from '../../../utils/session.js';
import type { AuthenticateOptions } from '../../../../src/lib/http/middleware/authenticate.js';

const sessionConfig = config.get<AuthenticateOptions['session']>('server.session');

describe('HTTP measurement authentication', () => {
	let requestAgent: Agent;
	const sandbox = sinon.createSandbox();

	before(async () => {
		requestAgent = request(await getTestServer());
	});

	afterEach(() => {
		sandbox.restore();
	});

	// The config instance is not extensible, so the stub goes on its prototype.
	const setMode = (mode: string) => {
		const configPrototype = Object.getPrototypeOf(config) as typeof config;
		const getConfig = configPrototype.get;

		sandbox.stub(configPrototype, 'get').callsFake(function (this: typeof config, key: string) {
			if (key === 'measurement.httpAuth') {
				return { mode, deprecationDate: '2026-12-15T00:00:00Z', sunsetDate: '2027-02-01T00:00:00Z', infoUrl: 'https://blog.globalping.io/http-auth' };
			}

			return getConfig.call(this, key);
		});
	};

	const createMeasurement = (httpRequest: Record<string, unknown>, headers: Record<string, string> = {}, type = 'http') => requestAgent.post('/v1/measurements')
		.set(headers)
		.send({
			type,
			target: 'example.com',
			// Matches no probes, so requests that pass every check get a 422.
			locations: [{ magic: 'no-probe-matches-this' }],
			...type === 'http' ? { measurementOptions: { request: httpRequest } } : {},
		});

	const preview = { 'X-Globalping-Preview': 'http-auth' };

	const expectAllowed = (response: Response) => {
		expect(response.status, response.text).to.equal(422);
		expect(response.body.error.type).to.equal('no_probes_found');
	};

	const expectRejected = (response: Response, inputs: string) => {
		expect(response.status).to.equal(401);
		expect(response.headers['www-authenticate']).to.equal('Bearer');

		expect(response.body).to.deep.equal({
			error: {
				type: 'authentication_required',
				message: `Authentication is required for HTTP measurements with a custom ${inputs}.`,
			},
			links: {
				documentation: 'https://blog.globalping.io/http-auth',
			},
		});

		expect(response).to.matchApiSchema();
	};

	const expectNoWarning = (response: Response) => {
		expect(response.headers).to.not.have.any.keys('deprecation', 'sunset', 'www-authenticate');
		expect(response.headers['link']).to.not.include('rel="deprecation"');
	};

	const bareHostRequests = [
		{},
		{ path: '/' },
		{ method: 'GET', host: 'www.example.org' },
		{ headers: { 'User-Agent': 'test', 'connection': 'keep-alive', 'HOST': 'example.org' } },
	];

	const inputRequests: [string, Record<string, unknown>][] = [
		[ 'path', { path: '/a' }],
		[ 'query', { query: 'a=1' }],
		[ 'headers', { headers: { 'X-A': 'b' } }],
		[ 'path, query, and headers', { path: 'a', query: 'a=1', headers: { 'User-Agent': 'test', 'Accept': '*/*' } }],
	];

	describe('mode off', () => {
		beforeEach(() => {
			setMode('off');
		});

		it('should respond to requests with input the same way as to bare-host requests', async () => {
			const omitVolatile = (response: Response) => _.omit(response.headers, [ 'date', 'x-response-time' ]);
			const bareHostResponse = await createMeasurement({});

			for (const [ , httpRequest ] of inputRequests) {
				const response = await createMeasurement(httpRequest);

				expect(response.status).to.equal(bareHostResponse.status);
				expect(response.text).to.equal(bareHostResponse.text);
				expect(omitVolatile(response)).to.deep.equal(omitVolatile(bareHostResponse));
			}
		});

		it('should apply the enforce mode to requests with the preview header', async () => {
			expectRejected(await createMeasurement({ path: '/a' }, preview), 'path');
		});

		it('should label requests with input in APM', async () => {
			const addLabels = sandbox.spy(apmAgent, 'addLabels');
			const httpAuthLabels = () => addLabels.args.map(([ labels ]) => labels).filter(labels => 'gpHttpAuth' in labels);

			await createMeasurement({}, { 'User-Agent': 'test-agent', 'Origin': 'https://example.org' });
			expect(httpAuthLabels()).to.deep.equal([]);

			await createMeasurement({ path: '/a', query: 'a=1' }, { 'User-Agent': 'test-agent', 'Origin': 'https://example.org' });
			expect(httpAuthLabels()).to.deep.equal([{ gpHttpAuth: 'off', gpHttpAuthInputs: 'path,query', gpUserAgent: 'test-agent', gpOrigin: 'https://example.org' }]);
		});

		it('should ignore other preview header values', async () => {
			const response = await createMeasurement({ path: '/a' }, { 'X-Globalping-Preview': 'other' });

			expectAllowed(response);
			expectNoWarning(response);
		});
	});

	describe('mode warn', () => {
		beforeEach(() => {
			setMode('warn');
		});

		for (const [ name, httpRequest ] of inputRequests) {
			it(`should add the deprecation headers to requests with input in the ${name}`, async () => {
				const response = await createMeasurement(httpRequest);

				expectAllowed(response);
				expect(response.headers['deprecation']).to.equal('@1797292800');
				expect(response.headers['sunset']).to.equal('Mon, 01 Feb 2027 00:00:00 GMT');
				expect(response.headers['link']).to.match(/^<https:\/\/blog\.globalping\.io\/http-auth>; rel="deprecation"; type="text\/html", <.+>; rel="service-desc"/);
			});
		}

		it('should not change the response body', async () => {
			const bareHostResponse = await createMeasurement({});
			const response = await createMeasurement({ path: '/a' });

			expect(response.status).to.equal(bareHostResponse.status);
			expect(response.text).to.equal(bareHostResponse.text);
		});

		it('should apply the enforce mode to requests with the preview header', async () => {
			expectRejected(await createMeasurement({ path: '/a' }, preview), 'path');
		});
	});

	describe('mode enforce', () => {
		beforeEach(() => {
			setMode('enforce');
		});

		for (const [ name, httpRequest ] of inputRequests) {
			it(`should reject anonymous requests with input in the ${name}`, async () => {
				expectRejected(await createMeasurement(httpRequest), name);
			});
		}

		it('should allow requests with input from signed-in users', async () => {
			const jwt = await getSignedJwt({ id: 'user-id', app_access: true });

			const response = await createMeasurement({ path: '/a', query: 'a=1', headers: { 'X-A': 'b' } }, { Cookie: `${sessionConfig.cookieName}=${jwt}` });

			expectAllowed(response);
			expectNoWarning(response);
		});

		it('should allow other measurement types', async () => {
			expectAllowed(await createMeasurement({}, {}, 'ping'));
		});

		it('should validate the request first', async () => {
			const response = await createMeasurement({ path: '/a', method: 'POST' });

			expect(response.status).to.equal(400);
			expect(response.body.error.type).to.equal('validation_error');
		});
	});

	for (const [ mode, headers ] of [ [ 'off', {}], [ 'warn', {}], [ 'enforce', {}], [ 'off', preview ] ] as const) {
		it(`should allow bare-host requests in mode ${mode}${headers === preview ? ' with the preview header' : ''}`, async () => {
			setMode(mode);

			for (const httpRequest of bareHostRequests) {
				const response = await createMeasurement(httpRequest, headers);

				expectAllowed(response);
				expectNoWarning(response);
			}
		});
	}

	it('should still reject host overrides that are not valid public domains', async () => {
		setMode('enforce');

		for (const host of [ 'localhost', '1.1.1.1', 'example.com/a' ]) {
			const response = await createMeasurement({ host }, preview);

			expect(response.status, host).to.equal(400);
			expect(response.body.error.params).to.have.property('measurementOptions.request.host');
		}
	});
});
