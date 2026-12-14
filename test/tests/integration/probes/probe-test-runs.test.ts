import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import _ from 'lodash';
import { RESP_TYPES } from 'redis';
import * as sinon from 'sinon';
import { getPersistentNoEvictionRedisClient } from '../../../../src/lib/redis/persistent-no-eviction-client.js';
import { timeSeriesClient } from '../../../../src/lib/sql/client.js';
import { generateMeasurementId } from '../../../../src/measurement/id.js';
import { getProbeTestRuns } from '../../../../src/probe/test-runs.js';
import { getProbeTestRunsStorage, type ProbeTestRun } from '../../../../src/probe/test-runs-storage.js';
import { getProbeTestStats } from '../../../../src/probe/test-stats.js';
import { createEmptyCounters, getProbeTestStatsStorage } from '../../../../src/probe/test-stats-storage.js';
import type { ServerProbe } from '../../../../src/probe/types.js';

const HOUR = 60 * 60 * 1000;
const PROBE_A = 'fb9756c9-a4d7-423f-9ed2-3b848e915159';
const PROBE_B = '1b6c8f3e-7c1a-4f6e-9a0f-2d3c4b5a6e7f';

describe('Probe test runs collection and persistence', () => {
	const redis = getPersistentNoEvictionRedisClient();
	const probeTestStats = getProbeTestStats();
	const probeTestRuns = getProbeTestRuns();
	const statsStorage = getProbeTestStatsStorage();
	const runsStorage = getProbeTestRunsStorage();
	const sandbox = sinon.createSandbox();
	let settleSpy: sinon.SinonSpy<Parameters<typeof redis.settleProbeTests>, ReturnType<typeof redis.settleProbeTests>>;
	let hour: number;
	let createdAt: Date;

	// Runs are recorded by the reply handlers of the fire-and-forget settle commands, which precede the handlers attached here.
	const waitForRecordedRuns = () => Promise.allSettled(settleSpy.returnValues);

	const createMeasurementId = () => generateMeasurementId(createdAt);
	const expireLease = (bucketHour: number) => redis.set(`gp:probe-test-stats:{probe-test-stats}:${bucketHour}:lease`, Date.now() - 1);
	const toProbes = (...uuids: string[]) => new Map(uuids.map((uuid, index) => [ index, { uuid } as ServerProbe ]));
	const createRuns = (count: number) => _.range(count).map(() => ({ probeUuid: PROBE_A, timestamp: createdAt, measurementId: createMeasurementId(), testId: 0, testType: 'ping', outcome: 'finished' } as const));

	const getRuns = (...measurementIds: string[]) => timeSeriesClient<ProbeTestRun>('probe_test_run')
		.select('probeUuid', 'timestamp', 'measurementId', 'testId', 'testType', 'outcome')
		.whereIn('measurementId', measurementIds)
		.orderBy([ 'measurementId', 'testId' ]);

	const getRunsWithoutTime = async (...measurementIds: string[]) => (await getRuns(...measurementIds)).map(run => _.omit(run, 'timestamp'));

	const getHourlyRows = () => timeSeriesClient('probe_test_stats_hourly')
		.select('probeUuid', 'testType', 'assigned', 'finished', 'failedTarget', 'failedResolver', 'failedInternal', 'timedOut')
		.where('hour', new Date(hour))
		.orderBy([ 'probeUuid', 'testType' ]);

	beforeEach(async () => {
		const keys = await redis.keys('gp:probe-test-stats:*');
		keys.length && await redis.del(keys);
		await timeSeriesClient('probe_test_stats_hourly').delete();
		await probeTestRuns.flush();
		await timeSeriesClient('probe_test_run').delete();
		hour = Math.floor(Date.now() / HOUR) * HOUR - 3 * HOUR;
		createdAt = new Date(hour + 30 * 60 * 1000 + 123);
		settleSpy = sandbox.spy(redis, 'settleProbeTests');
	});

	afterEach(() => {
		sandbox.restore();
	});

	it('stores one run with the outcome of each settled test and the creation time of its measurement', async () => {
		const measurementId = createMeasurementId();
		const probeUuids = _.times(6, () => randomUUID());

		const results = [
			{ status: 'finished' },
			{ status: 'failed', failureSource: 'target' },
			{ status: 'failed', failureSource: 'resolver' },
			{ status: 'failed', failureSource: 'internal' },
			{ status: 'failed' },
		] as const;

		probeTestStats.recordAssignments(measurementId, 'http', toProbes(...probeUuids), createdAt);

		results.forEach((result, testId) => probeTestStats.recordResult(measurementId, testId.toString(), result));
		probeTestStats.recordTimeouts(measurementId, [ 5 ]);
		await waitForRecordedRuns();

		await probeTestRuns.flush();

		const runs = await getRuns(measurementId);

		expect(runs.map(run => _.omit(run, 'timestamp'))).to.deep.equal([
			{ probeUuid: probeUuids[0], measurementId, testId: 0, testType: 'http', outcome: 'finished' },
			{ probeUuid: probeUuids[1], measurementId, testId: 1, testType: 'http', outcome: 'failedTarget' },
			{ probeUuid: probeUuids[2], measurementId, testId: 2, testType: 'http', outcome: 'failedResolver' },
			{ probeUuid: probeUuids[3], measurementId, testId: 3, testType: 'http', outcome: 'failedInternal' },
			{ probeUuid: probeUuids[4], measurementId, testId: 4, testType: 'http', outcome: 'failedInternal' },
			{ probeUuid: probeUuids[5], measurementId, testId: 5, testType: 'http', outcome: 'timedOut' },
		]);

		expect(runs.map(run => run.timestamp)).to.deep.equal(Array(6).fill(createdAt));
	});

	it('stores runs that agree with the hourly counters of the same tests', async () => {
		const assignPingTest = (probeUuid: string) => {
			const measurementId = createMeasurementId();
			probeTestStats.recordAssignments(measurementId, 'ping', toProbes(probeUuid), createdAt);
			return measurementId;
		};

		const pingMeasurementIds = {
			finished: assignPingTest(PROBE_A),
			failedTarget: assignPingTest(PROBE_A),
			failedResolver: assignPingTest(PROBE_A),
			failedInternal: assignPingTest(PROBE_A),
			timedOut: assignPingTest(PROBE_A),
			pending: assignPingTest(PROBE_A),
			finishedOnProbeB: assignPingTest(PROBE_B),
		};

		probeTestStats.recordResult(pingMeasurementIds.finished, '0', { status: 'finished' });
		probeTestStats.recordResult(pingMeasurementIds.failedTarget, '0', { status: 'failed', failureSource: 'target' });
		probeTestStats.recordResult(pingMeasurementIds.failedResolver, '0', { status: 'failed', failureSource: 'resolver' });
		probeTestStats.recordResult(pingMeasurementIds.failedInternal, '0', { status: 'failed', failureSource: 'internal' });
		probeTestStats.recordTimeouts(pingMeasurementIds.timedOut, [ 0 ]);
		probeTestStats.recordResult(pingMeasurementIds.finishedOnProbeB, '0', { status: 'finished' });

		const dnsMeasurementId = createMeasurementId();
		probeTestStats.recordAssignments(dnsMeasurementId, 'dns', toProbes(PROBE_A, PROBE_B), createdAt);
		probeTestStats.recordResult(dnsMeasurementId, '0', { status: 'failed' });
		probeTestStats.recordTimeouts(dnsMeasurementId, [ 1 ]);
		await waitForRecordedRuns();

		// The pending ping test has no outcome until its hour is flushed.
		await probeTestStats.flush();
		await probeTestRuns.flush();

		const hourlyRows = await getHourlyRows();

		expect(hourlyRows).to.deep.equal([
			{ probeUuid: PROBE_B, testType: 'dns', ...createEmptyCounters(), assigned: 1, failedInternal: 1, timedOut: 1 },
			{ probeUuid: PROBE_B, testType: 'ping', ...createEmptyCounters(), assigned: 1, finished: 1 },
			{ probeUuid: PROBE_A, testType: 'dns', ...createEmptyCounters(), assigned: 1, failedInternal: 1 },
			{ probeUuid: PROBE_A, testType: 'ping', assigned: 6, finished: 1, failedTarget: 1, failedResolver: 1, failedInternal: 3, timedOut: 2 },
		]);

		const runs = await getRuns(...Object.values(pingMeasurementIds), dnsMeasurementId);

		const countersOfRuns = hourlyRows.map(({ probeUuid, testType }) => {
			const outcomes = _.countBy(runs.filter(run => run.probeUuid === probeUuid && run.testType === testType), 'outcome');

			return {
				probeUuid,
				testType,
				...createEmptyCounters(),
				...outcomes,
				assigned: _.sum(Object.values(outcomes)),
				failedInternal: (outcomes['failedInternal'] ?? 0) + (outcomes['timedOut'] ?? 0),
			};
		});

		expect(runs).to.have.length(9);
		expect(countersOfRuns).to.deep.equal(hourlyRows);
	});

	it('stores a test with no outcome as timed out when its hour is flushed', async () => {
		const measurementId = createMeasurementId();
		probeTestStats.recordAssignments(measurementId, 'dns', toProbes(PROBE_A, PROBE_B), createdAt);
		probeTestStats.recordResult(measurementId, '0', { status: 'finished' });
		await waitForRecordedRuns();

		await probeTestStats.flush();
		await probeTestRuns.flush();

		const runs = await getRuns(measurementId);

		expect(runs.map(run => _.omit(run, 'timestamp'))).to.deep.equal([
			{ probeUuid: PROBE_A, measurementId, testId: 0, testType: 'dns', outcome: 'finished' },
			{ probeUuid: PROBE_B, measurementId, testId: 1, testType: 'dns', outcome: 'timedOut' },
		]);

		expect(runs.map(run => run.timestamp)).to.deep.equal([ createdAt, createdAt ]);
	});

	it('stores the tests pending at a flush once when the hourly write fails and is retried', async () => {
		const measurementId = createMeasurementId();
		probeTestStats.recordAssignments(measurementId, 'ping', toProbes(PROBE_A, PROBE_B), createdAt);

		const writeStub = sandbox.stub(statsStorage, 'writeHourly').rejects(new Error('Database unavailable.'));
		const error = await probeTestStats.flush().catch((error: unknown) => error);
		expect(error).to.be.instanceOf(Error).with.property('message', 'Database unavailable.');

		writeStub.restore();
		await expireLease(hour);
		await probeTestStats.flush();
		await probeTestRuns.flush();

		expect(await getRunsWithoutTime(measurementId)).to.deep.equal([
			{ probeUuid: PROBE_A, measurementId, testId: 0, testType: 'ping', outcome: 'timedOut' },
			{ probeUuid: PROBE_B, measurementId, testId: 1, testType: 'ping', outcome: 'timedOut' },
		]);

		expect(await getHourlyRows()).to.deep.equal([
			{ probeUuid: PROBE_B, testType: 'ping', ...createEmptyCounters(), assigned: 1, failedInternal: 1, timedOut: 1 },
			{ probeUuid: PROBE_A, testType: 'ping', ...createEmptyCounters(), assigned: 1, failedInternal: 1, timedOut: 1 },
		]);
	});

	it('writes the runs of a failed write again and stores each run once', async () => {
		const measurementId = createMeasurementId();
		probeTestStats.recordAssignments(measurementId, 'ping', toProbes(PROBE_A, PROBE_B), createdAt);

		// The failed write stores part of its runs first, like a failure after the first of several chunks.
		const writeRuns = runsStorage.writeRuns.bind(runsStorage);

		sandbox.stub(runsStorage, 'writeRuns').callThrough().onFirstCall().callsFake(async (runs) => {
			await writeRuns(runs.slice(0, 1));
			throw new Error('Database unavailable.');
		});

		probeTestStats.recordResult(measurementId, '0', { status: 'finished' });
		probeTestStats.recordTimeouts(measurementId, [ 1 ]);
		await waitForRecordedRuns();

		const error = await probeTestRuns.flush().catch((error: unknown) => error);
		expect(error).to.be.instanceOf(Error).with.property('message', 'Database unavailable.');
		expect(await getRunsWithoutTime(measurementId)).to.have.lengthOf(1);

		await probeTestRuns.flush();

		expect(await getRunsWithoutTime(measurementId)).to.deep.equal([
			{ probeUuid: PROBE_A, measurementId, testId: 0, testType: 'ping', outcome: 'finished' },
			{ probeUuid: PROBE_B, measurementId, testId: 1, testType: 'ping', outcome: 'timedOut' },
		]);
	});

	it('keeps the runs recorded during a failed write for the next write', async () => {
		const failedMeasurementId = createMeasurementId();
		const laterMeasurementId = createMeasurementId();
		probeTestStats.recordAssignments(failedMeasurementId, 'ping', toProbes(PROBE_A), createdAt);
		probeTestStats.recordAssignments(laterMeasurementId, 'ping', toProbes(PROBE_B), createdAt);

		let rejectWrite!: (error: Error) => void;
		sandbox.stub(runsStorage, 'writeRuns').callThrough().onFirstCall().returns(new Promise((_resolve, reject) => { rejectWrite = reject; }));

		probeTestStats.recordResult(failedMeasurementId, '0', { status: 'finished' });
		await waitForRecordedRuns();
		const failedFlush = probeTestRuns.flush();

		probeTestStats.recordResult(laterMeasurementId, '0', { status: 'finished' });
		await waitForRecordedRuns();
		rejectWrite(new Error('Database unavailable.'));
		await failedFlush.catch(() => {});

		await probeTestRuns.flush();

		expect(await getRunsWithoutTime(failedMeasurementId, laterMeasurementId)).to.have.deep.members([
			{ probeUuid: PROBE_A, measurementId: failedMeasurementId, testId: 0, testType: 'ping', outcome: 'finished' },
			{ probeUuid: PROBE_B, measurementId: laterMeasurementId, testId: 0, testType: 'ping', outcome: 'finished' },
		]);
	});

	it('keeps the newest 10,000 runs while a write is pending', async () => {
		const runs = createRuns(10_001);
		let finishWrite!: () => void;
		sandbox.stub(runsStorage, 'writeRuns').callThrough().onFirstCall().returns(new Promise<void>((resolve) => { finishWrite = resolve; }));

		const pendingFlush = probeTestRuns.flush();
		probeTestRuns.record(runs);
		finishWrite();
		await pendingFlush;
		await probeTestRuns.flush();

		const storedIds = await timeSeriesClient('probe_test_run').pluck('measurementId');
		expect(storedIds.sort()).to.deep.equal(runs.slice(1).map(run => run.measurementId).sort());
	});

	it('keeps the newest 10,000 runs for the next write when a write fails', async () => {
		const failedRuns = createRuns(6_000);
		const laterRuns = createRuns(6_000);
		let rejectWrite!: (error: Error) => void;
		sandbox.stub(runsStorage, 'writeRuns').callThrough().onFirstCall().returns(new Promise((_resolve, reject) => { rejectWrite = reject; }));

		probeTestRuns.record(failedRuns);
		const failedFlush = probeTestRuns.flush();
		probeTestRuns.record(laterRuns);
		rejectWrite(new Error('Database unavailable.'));
		await failedFlush.catch(() => {});
		await probeTestRuns.flush();

		const storedIds = await timeSeriesClient('probe_test_run').pluck('measurementId');
		expect(storedIds.sort()).to.deep.equal([ ...failedRuns.slice(2_000), ...laterRuns ].map(run => run.measurementId).sort());
	});

	it('keeps the first outcome of a test settled again from a bucket restored from an older Redis snapshot', async () => {
		const measurementId = createMeasurementId();
		probeTestStats.recordAssignments(measurementId, 'ping', toProbes(PROBE_A), createdAt);

		const keys = await redis.keys('gp:probe-test-stats:*');
		const dumps = await Promise.all(keys.map(key => redis.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer }).dump(key)));

		probeTestStats.recordResult(measurementId, '0', { status: 'finished' });
		await waitForRecordedRuns();
		await probeTestStats.flush();
		await probeTestRuns.flush();

		await Promise.all(keys.map((key, index) => redis.restore(key, 0, dumps[index]!, { REPLACE: true })));
		await probeTestStats.flush();
		await probeTestRuns.flush();

		expect(await getRunsWithoutTime(measurementId)).to.deep.equal([
			{ probeUuid: PROBE_A, measurementId, testId: 0, testType: 'ping', outcome: 'finished' },
		]);
	});

	it('removes runs after 3 days', async () => {
		const retentionJob = await timeSeriesClient('timescaledb_information.jobs')
			.where({ hypertable_name: 'probe_test_run', proc_name: 'policy_retention' })
			.first<{ job_id: number; config: Record<string, string> } | undefined>('job_id', 'config');

		expect(retentionJob?.config['drop_after']).to.equal('3 days');

		const run = { probeUuid: PROBE_A, testId: 0, testType: 'ping', outcome: 'finished' };

		await timeSeriesClient('probe_test_run').insert([
			{ ...run, measurementId: 'old', timestamp: timeSeriesClient.raw(`CURRENT_TIMESTAMP - INTERVAL '5 days'`) },
			{ ...run, measurementId: 'recent', timestamp: timeSeriesClient.raw(`CURRENT_TIMESTAMP - INTERVAL '1 day'`) },
		]);

		await timeSeriesClient.raw('CALL run_job(?)', [ retentionJob!.job_id ]);

		expect(await getRunsWithoutTime('old', 'recent')).to.deep.equal([{ ...run, measurementId: 'recent' }]);
	});
});
