import * as sinon from 'sinon';
import { Server } from 'socket.io';
import { expect } from 'chai';
import * as td from 'testdouble';
import { MeasurementStore } from '../../../../src/measurement/store.js';
import { ProbeRouter } from '../../../../src/probe/router.js';
import type { ServerProbe } from '../../../../src/probe/types.js';
import type { MeasurementRunner } from '../../../../src/measurement/runner.js';
import type { MeasurementRecord, MeasurementResultMessage } from '../../../../src/measurement/types.js';
import createHttpError from 'http-errors';
import type { ExtendedContext } from '../../../../src/types.js';
import * as metricsModule from '../../../../src/lib/metrics.js';

const getProbe = (id: number) => ({ client: id } as unknown as ServerProbe);

const req = {
	headers: {
		'X-Forwarded-For': '1.1.1.1',
	},
};

describe('MeasurementRunner', () => {
	const sandbox = sinon.createSandbox();
	const set = sandbox.stub();
	const emit = sandbox.stub();
	const to = sandbox.stub();
	const io = sandbox.createStubInstance(Server);
	const store = sandbox.createStubInstance(MeasurementStore);
	const router = sandbox.createStubInstance(ProbeRouter, {
		findMatchingProbes: sandbox.stub(),
	});
	const recordMeasurement = sandbox.stub();
	const recordMeasurementTime = sandbox.stub();
	const recordNoProbesFound = sandbox.stub();
	const recordMeasurementCompleted = sandbox.stub();
	const rateLimit = sandbox.stub();
	const precheckRateLimit = sandbox.stub();
	let runner: MeasurementRunner;
	let testId: number;

	const mockedMeasurementId = '2E2SZgEwA6W6HvzlT0001z9VK';
	const get = sandbox.stub();

	before(async () => {
		await td.replaceEsm('crypto-random-string', null, () => testId++);

		await td.replaceEsm('../../../../src/lib/metrics.ts', {
			...metricsModule,
			metricsAgent: {
				recordMeasurement,
				recordMeasurementTime,
				recordNoProbesFound,
				recordMeasurementCompleted,
			},
		});

		const { MeasurementRunner } = await import('../../../../src/measurement/runner.js');
		runner = new MeasurementRunner(io, store, router, precheckRateLimit, rateLimit);
	});

	beforeEach(() => {
		sandbox.resetHistory();
		get.resetHistory();
		to.returns({ emit });
		io.of.withArgs('/probes').returns({ to } as any);
		store.createMeasurement.resolves(mockedMeasurementId);
		precheckRateLimit.resolves();
		testId = 0;
	});

	afterEach(() => {
		clock.unpause();
	});

	after(() => {
		td.reset();
	});

	it('should run measurement for the required amount of probes', async () => {
		const request = {
			type: 'ping' as const,
			target: 'jsdelivr.com',
			measurementOptions: {
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
			} as const,
			locations: [],
			limit: 10,
			inProgressUpdates: false,
			timeout: 17,
		};

		router.findMatchingProbes.resolves({
			onlineProbesMap: new Map([ getProbe(0), getProbe(1), getProbe(2), getProbe(3) ].entries()),
			allProbes: [ getProbe(0), getProbe(1), getProbe(2), getProbe(3) ],
			request,
		});

		await runner.run({
			set,
			get,
			req,
			request: {
				body: request,
			},
			state: {},
		} as unknown as ExtendedContext);


		expect(router.findMatchingProbes.callCount).to.equal(1);
		expect(router.findMatchingProbes.args[0]).to.deep.equal([ request ]);
		expect(store.createMeasurement.callCount).to.equal(1);

		expect(store.createMeasurement.args[0]).to.deep.equal([
			{
				type: 'ping',
				target: 'jsdelivr.com',
				measurementOptions: { packets: 3, ipVersion: 4, port: 80, protocol: 'ICMP' },
				locations: [],
				limit: 10,
				inProgressUpdates: false,
				timeout: 17,
			},
			new Map([ getProbe(0), getProbe(1), getProbe(2), getProbe(3) ].entries()),
			[ getProbe(0), getProbe(1), getProbe(2), getProbe(3) ],
			undefined,
			{ origin: null, userAgent: null },
		]);

		expect(to.callCount).to.equal(4);
		expect(emit.callCount).to.equal(4);
		expect(to.args[0]![0]).to.equal(0);

		expect(emit.args[0]).to.deep.equal([ 'probe:measurement:request', {
			measurement: {
				inProgressUpdates: false,
				timeout: 17,
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
				target: 'jsdelivr.com',
				type: 'ping',
			},
			measurementId: mockedMeasurementId,
			testId: '0',
		}]);

		expect(to.args[1]![0]).to.equal(1);

		expect(emit.args[1]).to.deep.equal([ 'probe:measurement:request', {
			measurement: {
				inProgressUpdates: false,
				timeout: 17,
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
				target: 'jsdelivr.com',
				type: 'ping',
			},
			measurementId: mockedMeasurementId,
			testId: '1',
		}]);

		expect(to.args[2]![0]).to.equal(2);

		expect(emit.args[2]).to.deep.equal([ 'probe:measurement:request', {
			measurement: {
				inProgressUpdates: false,
				timeout: 17,
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
				target: 'jsdelivr.com',
				type: 'ping',
			},
			measurementId: mockedMeasurementId,
			testId: '2',
		}]);

		expect(to.args[3]![0]).to.equal(3);

		expect(emit.args[3]).to.deep.equal([ 'probe:measurement:request', {
			measurement: {
				inProgressUpdates: false,
				timeout: 17,
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
				target: 'jsdelivr.com',
				type: 'ping',
			},
			measurementId: mockedMeasurementId,
			testId: '3',
		}]);

		expect(recordMeasurement.callCount).to.equal(1);
		expect(recordMeasurement.args[0]).to.deep.equal([ 'ping', 4 ]);
	});

	it('should send `inProgressUpdates: true` to the first N probes if requested', async () => {
		const request = {
			type: 'ping' as const,
			target: 'jsdelivr.com',
			measurementOptions: {
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
			} as const,
			locations: [],
			limit: 10,
			inProgressUpdates: true,
			timeout: 5,
		};

		router.findMatchingProbes.resolves({
			onlineProbesMap: new Map([ getProbe(0), getProbe(1), getProbe(2), getProbe(3) ].entries()),
			allProbes: [ getProbe(0), getProbe(1), getProbe(2), getProbe(3) ],
			request,
		});

		await runner.run({
			set,
			get,
			req,
			request: {
				body: request,
			},
			state: {},
		} as unknown as ExtendedContext);


		expect(router.findMatchingProbes.callCount).to.equal(1);
		expect(router.findMatchingProbes.args[0]).to.deep.equal([ request ]);
		expect(store.createMeasurement.callCount).to.equal(1);

		expect(store.createMeasurement.args[0]).to.deep.equal([
			{
				type: 'ping',
				target: 'jsdelivr.com',
				measurementOptions: { packets: 3, ipVersion: 4, port: 80, protocol: 'ICMP' },
				locations: [],
				limit: 10,
				inProgressUpdates: true,
				timeout: 5,
			},
			new Map([ getProbe(0), getProbe(1), getProbe(2), getProbe(3) ].entries()),
			[ getProbe(0), getProbe(1), getProbe(2), getProbe(3) ],
			undefined,
			{ origin: null, userAgent: null },
		]);

		expect(to.callCount).to.equal(4);
		expect(emit.callCount).to.equal(4);

		expect(emit.args[0]).to.deep.equal([ 'probe:measurement:request', {
			measurement: {
				inProgressUpdates: true,
				timeout: 5,
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
				target: 'jsdelivr.com',
				type: 'ping',
			},
			measurementId: mockedMeasurementId,
			testId: '0',
		}]);

		expect(emit.args[1]).to.deep.equal([ 'probe:measurement:request', {
			measurement: {
				inProgressUpdates: true,
				timeout: 5,
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
				target: 'jsdelivr.com',
				type: 'ping',
			},
			measurementId: mockedMeasurementId,
			testId: '1',
		}]);

		expect(emit.args[2]).to.deep.equal([ 'probe:measurement:request', {
			measurement: {
				inProgressUpdates: false,
				timeout: 5,
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
				target: 'jsdelivr.com',
				type: 'ping',
			},
			measurementId: mockedMeasurementId,
			testId: '2',
		}]);

		expect(emit.args[3]).to.deep.equal([ 'probe:measurement:request', {
			measurement: {
				inProgressUpdates: false,
				timeout: 5,
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
				target: 'jsdelivr.com',
				type: 'ping',
			},
			measurementId: mockedMeasurementId,
			testId: '3',
		}]);

		expect(recordMeasurement.callCount).to.equal(1);
		expect(recordMeasurement.args[0]).to.deep.equal([ 'ping', 4 ]);
	});

	it('should properly handle result events from probes', async () => {
		const start = clock.pause().now;

		store.storeMeasurementResult
			.onFirstCall().resolves(null)
			.onSecondCall().resolves({ type: 'ping', createdAt: new Date(start).toISOString() } as MeasurementRecord)
			.onThirdCall().resolves(null);

		await clock.tickAsyncStepped(25_000);
		await runner.recordResult({ measurementId: mockedMeasurementId, testId: 'testid1', result: {} as MeasurementResultMessage['result'] });
		await runner.recordResult({ measurementId: mockedMeasurementId, testId: 'testid2', result: {} as MeasurementResultMessage['result'] });
		await runner.recordResult({ measurementId: mockedMeasurementId, testId: 'testid3', result: {} as MeasurementResultMessage['result'] });

		expect(store.storeMeasurementResult.callCount).to.equal(3);
		expect(store.storeMeasurementResult.args[0]).to.deep.equal([{ measurementId: mockedMeasurementId, testId: 'testid1', result: {} }]);
		expect(store.storeMeasurementResult.args[1]).to.deep.equal([{ measurementId: mockedMeasurementId, testId: 'testid2', result: {} }]);
		expect(store.storeMeasurementResult.args[2]).to.deep.equal([{ measurementId: mockedMeasurementId, testId: 'testid3', result: {} }]);
		expect(recordMeasurementTime.callCount).to.equal(1);
		expect(recordMeasurementTime.args[0]).to.deep.equal([ 'ping', 25000 ]);
	});

	it('should call rate limiter with the number of online probes', async () => {
		const request = {
			type: 'ping' as const,
			target: 'jsdelivr.com',
			measurementOptions: {
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
			} as const,
			locations: [],
			limit: 10,
			inProgressUpdates: false,
			timeout: 5,
		};

		router.findMatchingProbes.resolves({
			onlineProbesMap: new Map([ getProbe(0) ].entries()),
			allProbes: [ getProbe(0), getProbe(1) ],
			request,
		});

		const ctx = {
			set,
			get,
			req,
			request: {
				body: request,
			},
			state: {},
		} as unknown as ExtendedContext;

		await runner.run(ctx);

		expect(rateLimit.callCount).to.equal(1);
		expect(rateLimit.args[0]).to.deep.equal([ ctx, 1 ]);
	});

	it('should throw 422 error if no probes found', async () => {
		const request = {
			type: 'ping' as const,
			target: 'jsdelivr.com',
			measurementOptions: {
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
			} as const,
			locations: [],
			limit: 10,
			inProgressUpdates: false,
			timeout: 5,
		};

		router.findMatchingProbes.resolves({
			onlineProbesMap: new Map([].entries()),
			allProbes: [],
			request,
		});

		const err = await runner.run({
			set,
			get,
			req,
			request: {
				body: request,
			},
			state: {},
		} as unknown as ExtendedContext).catch((err: unknown) => err);
		expect(err).to.deep.equal(createHttpError(422, 'No matching IPv4 probes available.', { type: 'no_probes_found' }));
	});

	it('should create the measurement without sending requests if there are no online probes', async () => {
		const request = {
			type: 'ping' as const,
			target: 'jsdelivr.com',
			measurementOptions: {
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
			} as const,
			locations: [],
			limit: 10,
			inProgressUpdates: false,
			timeout: 5,
		};

		router.findMatchingProbes.resolves({
			onlineProbesMap: new Map([].entries()),
			allProbes: [ getProbe(0) ],
			request,
		});

		await runner.run({
			set,
			get,
			req,
			request: {
				body: request,
			},
			state: {},
		} as unknown as ExtendedContext);

		expect(store.createMeasurement.callCount).to.equal(1);
		expect(to.callCount).to.equal(0);
		expect(emit.callCount).to.equal(0);
	});

	it('should precheck the rate limit before matching probes', async () => {
		const request = {
			type: 'ping' as const,
			target: 'jsdelivr.com',
			measurementOptions: {
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
			} as const,
			locations: [{ country: 'US' }, { country: 'DE' }],
			limit: 10,
			inProgressUpdates: false,
			timeout: 5,
		};

		router.findMatchingProbes.resolves({
			onlineProbesMap: new Map([ getProbe(0) ].entries()),
			allProbes: [ getProbe(0) ],
			request,
		});

		const ctx = {
			set,
			get,
			req,
			request: {
				body: request,
			},
			state: {},
		} as unknown as ExtendedContext;

		await runner.run(ctx);

		expect(precheckRateLimit.callCount).to.equal(1);
		expect(precheckRateLimit.args[0]).to.deep.equal([ ctx, request ]);
		expect(precheckRateLimit.calledBefore(router.findMatchingProbes)).to.equal(true);
	});

	it('should not match probes if the precheck rejects', async () => {
		const request = {
			type: 'ping' as const,
			target: 'jsdelivr.com',
			measurementOptions: {
				packets: 3,
				ipVersion: 4,
				port: 80,
				protocol: 'ICMP',
			} as const,
			locations: [],
			limit: 10,
			inProgressUpdates: false,
			timeout: 5,
		};

		const error = createHttpError(429, 'This measurement exceeds the remaining hourly rate limit for your IP address.', { type: 'rate_limit_exceeded' });
		precheckRateLimit.rejects(error);

		const err = await runner.run({
			set,
			get,
			req,
			request: {
				body: request,
			},
			state: {},
		} as unknown as ExtendedContext).catch((err: unknown) => err);

		expect(err).to.equal(error);
		expect(router.findMatchingProbes.callCount).to.equal(0);
		expect(store.createMeasurement.callCount).to.equal(0);
	});

	it('should check http authentication before the rate limit', async () => {
		const err = await runner.run({
			set,
			get: (name: string) => name === 'X-Globalping-Preview' ? 'http-auth' : '',
			req,
			request: {
				body: {
					type: 'http',
					target: 'jsdelivr.com',
					measurementOptions: { request: { method: 'HEAD', path: '/a', query: '', headers: {} } },
				},
			},
			state: {},
		} as unknown as ExtendedContext).catch((err: unknown) => err);

		expect(err).to.have.property('status', 401);
		expect(precheckRateLimit.callCount).to.equal(0);
	});
});
