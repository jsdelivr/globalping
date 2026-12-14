import request, { type Agent } from 'supertest';
import * as td from 'testdouble';
import nock from 'nock';
import type { Socket } from 'socket.io-client';
import * as sinon from 'sinon';
import { expect } from 'chai';
import nockGeoIpProviders from '../../../utils/nock-geo-ip.js';
import { waitFor } from '../../../utils/wait.js';
import * as id from '../../../../src/measurement/id.js';
import { dashboardClient, timeSeriesClient } from '../../../../src/lib/sql/client.js';
import type { RedisClient } from '../../../../src/lib/redis/shared.js';
import type { MeasurementStore } from '../../../../src/measurement/store.js';
import type { ProbeTestRuns } from '../../../../src/probe/test-runs.js';
import type { ProbeTestStats } from '../../../../src/probe/test-stats.js';

const HOUR = 60 * 60 * 1000;
const PROBE_UUID = '11111111-1111-4111-8111-111111111111';
const PING_RESULT = { rawOutput: '', resolvedHostname: 'jsdelivr.com', resolvedAddress: '1.1.1.1', timings: [], stats: { min: 1, avg: 1, max: 1, total: 4, rcv: 4, drop: 0, loss: 0 } };
const DNS_RESULT = { rawOutput: '', statusCodeName: 'NOERROR', statusCode: 0, resolver: '1.1.1.1', timings: { total: 1 }, answers: [] };

describe('Probe test runs of measurements', function () {
	this.timeout(60_000);

	const sandbox = sinon.createSandbox();
	const requestHandlerStub = sandbox.stub();
	let settleSpy: sinon.SinonSpy<Parameters<RedisClient['settleProbeTests']>, ReturnType<RedisClient['settleProbeTests']>>;
	let redis: RedisClient;
	let probe: Socket;
	let requestAgent: Agent;
	let waitForProbesUpdate: () => Promise<void>;
	let addFakeProbe: typeof import('../../../utils/server.js').addFakeProbe;
	let deleteFakeProbes: () => Promise<void>;
	let store: MeasurementStore;
	let probeTestStats: ProbeTestStats;
	let probeTestRuns: ProbeTestRuns;
	let syncSchedules: () => Promise<void>;
	let hour: number;

	// Measurements are created in a closed hour, so flushing the hourly stats settles their tests that have no outcome.
	const generateMeasurementId = (_createdAt: Date, userType?: Parameters<typeof id.generateMeasurementId>[1]) => id.generateMeasurementId(new Date(hour), userType);

	// Runs are recorded by the reply handlers of the fire-and-forget settle commands, which precede the handlers attached here.
	const waitForRecordedRuns = () => Promise.allSettled(settleSpy.returnValues);

	const createMeasurement = async (body: object): Promise<string> => {
		const response = await requestAgent.post('/v1/measurements').send({ type: 'ping', measurementOptions: { packets: 4 }, ...body }).expect(202);
		return response.body.id;
	};

	const waitForMeasurements = (measurementIds: string[]) => {
		const deadline = Date.now() + 20_000;

		return waitFor(async () => {
			expect(Date.now(), 'Measurements did not finish before the deadline.').to.be.lessThan(deadline);
			const responses = await Promise.all(measurementIds.map(measurementId => requestAgent.get(`/v1/measurements/${measurementId}`).timeout(5000).send()));
			return responses.every(response => response.body.status === 'finished');
		}, 200);
	};

	const getRuns = (measurementIds: string[]) => timeSeriesClient('probe_test_run')
		.select('probeUuid', 'measurementId', 'testId', 'testType', 'outcome')
		.whereIn('measurementId', measurementIds);

	const getRunTimes = async (measurementIds: string[]) => (await timeSeriesClient('probe_test_run').select('measurementId', 'timestamp').whereIn('measurementId', measurementIds))
		.map(run => ({ measurementId: run.measurementId, timestamp: run.timestamp.toISOString() }));

	const deleteSchedule = async () => {
		await dashboardClient('gp_schedule').where({ id: 'runs-schedule' }).delete();
		await syncSchedules();
	};

	before(async () => {
		await td.replaceEsm('../../../../src/measurement/id.ts', { ...id, generateMeasurementId }, {});
		await td.replaceEsm('../../../../src/lib/cloud-ip-ranges.ts', { getCloudTags: () => [], populateMemList: () => Promise.resolve() });

		const server = await import('../../../utils/server.js');
		({ waitForProbesUpdate, addFakeProbe, deleteFakeProbes } = server);
		requestAgent = request(await server.getTestServer());

		const { getPersistentNoEvictionRedisClient } = await import('../../../../src/lib/redis/persistent-no-eviction-client.js');
		const { getMeasurementStore } = await import('../../../../src/measurement/store.js');
		const { getProbeTestStats } = await import('../../../../src/probe/test-stats.js');
		const { getProbeTestRuns } = await import('../../../../src/probe/test-runs.js');
		const { getStreamScheduleLoader } = await import('../../../../src/schedule/loader.js');
		redis = getPersistentNoEvictionRedisClient();
		store = getMeasurementStore();
		probeTestStats = getProbeTestStats();
		probeTestRuns = getProbeTestRuns();
		syncSchedules = () => getStreamScheduleLoader().sync();
	});

	beforeEach(async () => {
		const keys = await redis.keys('gp:probe-test-stats:*');
		keys.length && await redis.del(keys);
		await timeSeriesClient('probe_test_stats_hourly').delete();
		await probeTestRuns.flush();
		await timeSeriesClient('probe_test_run').delete();
		hour = Math.floor(Date.now() / HOUR) * HOUR - 3 * HOUR;
		settleSpy = sandbox.spy(redis, 'settleProbeTests');

		nockGeoIpProviders();
		probe = await addFakeProbe({ 'probe:measurement:request': requestHandlerStub });
		probe.emit('probe:status:update', 'ready');
		probe.emit('probe:isIPv4Supported:update', true);
		probe.emit('probe:isIPv6Supported:update', true);
		await waitForProbesUpdate();
	});

	afterEach(async () => {
		await deleteSchedule();
		sandbox.restore();
		requestHandlerStub.reset();
		await deleteFakeProbes();
		nock.cleanAll();
	});

	after(() => {
		td.reset();
	});

	it('stores the outcome and the measurement creation time of each test assigned to the probe', async () => {
		requestHandlerStub.callsFake(({ measurementId, testId, measurement }) => {
			if (measurement.target === 'finished.example') {
				probe.emit('probe:measurement:result', { measurementId, testId, result: { status: 'finished', ...PING_RESULT } });
			} else if (measurement.target === 'failed.example') {
				probe.emit('probe:measurement:result', { measurementId, testId, result: { status: 'failed', failureSource: 'target', rawOutput: 'Unreachable.' } });
			}
		});

		const finishedId = await createMeasurement({ target: 'finished.example' });
		const failedId = await createMeasurement({ target: 'failed.example' });
		const timedOutId = await createMeasurement({ target: 'timeout.example' });
		await waitForMeasurements([ finishedId, failedId ]);

		// The timeout is applied here instead of waiting for it, so this server records it and not the cleanup of a server left by another test file.
		await store.markFinishedByTimeout([ timedOutId ]);
		await waitForRecordedRuns();
		await probeTestRuns.flush();

		expect(await getRuns([ finishedId, failedId, timedOutId ])).to.have.deep.members([
			{ probeUuid: PROBE_UUID, measurementId: finishedId, testId: 0, testType: 'ping', outcome: 'finished' },
			{ probeUuid: PROBE_UUID, measurementId: failedId, testId: 0, testType: 'ping', outcome: 'failedTarget' },
			{ probeUuid: PROBE_UUID, measurementId: timedOutId, testId: 0, testType: 'ping', outcome: 'timedOut' },
		]);

		const measurements = await Promise.all([ finishedId, failedId, timedOutId ].map(measurementId => requestAgent.get(`/v1/measurements/${measurementId}`).send().expect(200)));
		expect(await getRunTimes([ finishedId, failedId, timedOutId ])).to.have.deep.members(measurements.map(({ body }) => ({ measurementId: body.id, timestamp: body.createdAt })));
	});

	it('stores the outcome of each probe of a measurement under its own test', async () => {
		const otherUuid = '22222222-2222-4222-8222-222222222222';
		const otherRequestHandler = sandbox.stub();
		nockGeoIpProviders({ ipmap: 'empty', ip2location: 'empty', maxmind: 'empty', ipinfo: 'turkey', fastly: 'empty' });
		const otherProbe = await addFakeProbe({ 'probe:measurement:request': otherRequestHandler }, { query: { uuid: otherUuid } });

		otherProbe.emit('probe:status:update', 'ready');
		otherProbe.emit('probe:isIPv4Supported:update', true);
		await waitForProbesUpdate();

		requestHandlerStub.callsFake(({ measurementId, testId }) => {
			probe.emit('probe:measurement:result', { measurementId, testId, result: { status: 'finished', ...PING_RESULT } });
		});

		otherRequestHandler.callsFake(({ measurementId, testId }) => {
			otherProbe.emit('probe:measurement:result', { measurementId, testId, result: { status: 'failed', failureSource: 'target', rawOutput: 'Unreachable.' } });
		});

		const measurementId = await createMeasurement({ target: 'example.com', locations: [{ country: 'US' }, { country: 'TR' }] });
		await waitForMeasurements([ measurementId ]);
		await waitForRecordedRuns();
		await probeTestRuns.flush();

		const [ testId, otherTestId ] = [ requestHandlerStub, otherRequestHandler ].map(handler => Number(handler.firstCall.args[0].testId));
		expect([ testId, otherTestId ]).to.have.members([ 0, 1 ]);

		expect(await getRuns([ measurementId ])).to.have.deep.members([
			{ probeUuid: PROBE_UUID, measurementId, testId, testType: 'ping', outcome: 'finished' },
			{ probeUuid: otherUuid, measurementId, testId: otherTestId, testType: 'ping', outcome: 'failedTarget' },
		]);
	});

	it('keeps the timed out run when a late result arrives before the timeout is recorded', async () => {
		const measurementId = await createMeasurement({ target: 'example.com' });
		const recordTimeouts = probeTestStats.recordTimeouts.bind(probeTestStats);
		sandbox.stub(probeTestStats, 'recordTimeouts');

		await store.markFinishedByTimeout([ measurementId ]);
		await store.storeMeasurementResult({ measurementId, testId: '0', result: { status: 'finished', ...PING_RESULT } });

		recordTimeouts(measurementId, [ 0 ]);
		await waitForRecordedRuns();
		await probeTestRuns.flush();

		expect(await getRuns([ measurementId ])).to.deep.equal([
			{ probeUuid: PROBE_UUID, measurementId, testId: 0, testType: 'ping', outcome: 'timedOut' },
		]);
	});

	it('stores the outcomes of scheduled measurements', async () => {
		requestHandlerStub.callsFake(({ measurementId, testId }) => {
			probe.emit('probe:measurement:result', { measurementId, testId, result: { status: 'finished', ...DNS_RESULT } });
		});

		await dashboardClient('gp_schedule').insert({ id: 'runs-schedule', user_created: '1', name: 'runs', mode: 'stream', interval: 1, locations: '[]', enabled: 1, time_series_enabled: 0 });
		await dashboardClient('gp_schedule_configuration').insert({ id: 'runs-configuration', user_created: '1', schedule_id: 'runs-schedule', name: 'dns', measurement_type: 'dns', measurement_target: 'example.com', measurement_options: '{}', enabled: 1 });
		await syncSchedules();

		await waitFor(() => requestHandlerStub.callCount >= 2, 50);
		await deleteSchedule();

		const measurementIds: string[] = requestHandlerStub.args.map(([ message ]) => message.measurementId);
		await waitForMeasurements(measurementIds);
		await waitForRecordedRuns();
		await probeTestRuns.flush();

		expect(await getRuns(measurementIds)).to.have.deep.members(measurementIds.map(measurementId => ({ probeUuid: PROBE_UUID, measurementId, testId: 0, testType: 'dns', outcome: 'finished' })));
	});

	it('stores no run for a probe that is offline in a reused measurement', async () => {
		requestHandlerStub.callsFake(({ measurementId, testId }) => {
			probe.emit('probe:measurement:result', { measurementId, testId, result: { status: 'finished', ...PING_RESULT } });
		});

		const firstId = await createMeasurement({ target: 'example.com' });
		await waitForMeasurements([ firstId ]);

		probe.emit('probe:status:update', 'ping-test-failed');
		await waitForProbesUpdate();

		const reusedId = await createMeasurement({ target: 'example.com', locations: firstId });
		const response = await requestAgent.get(`/v1/measurements/${reusedId}`).send().expect(200);
		expect(response.body.results[0].result.status).to.equal('offline');

		// An assigned test without an outcome would become a timed out run here.
		await waitForRecordedRuns();
		await probeTestStats.flush();
		await probeTestRuns.flush();

		expect(await getRuns([ firstId, reusedId ])).to.deep.equal([
			{ probeUuid: PROBE_UUID, measurementId: firstId, testId: 0, testType: 'ping', outcome: 'finished' },
		]);
	});
});
