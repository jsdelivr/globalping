import config from 'config';
import _ from 'lodash';
import { scopedLogger } from '../lib/logger.js';
import { metricsAgent } from '../lib/metrics.js';
import { getPersistentNoEvictionRedisClient, type RedisClient } from '../lib/redis/persistent-no-eviction-client.js';
import type { SettledProbeTest } from '../lib/redis/scripts.js';
import { parseMeasurementId } from '../measurement/id.js';
import type { FailureSource, RequestType, TestResult } from '../measurement/types.js';
import type { ServerProbe } from './types.js';
import { getProbeTestRuns, type ProbeTestRuns } from './test-runs.js';
import type { ProbeTestOutcome, ProbeTestRun } from './test-runs-storage.js';
import { createEmptyCounters, getProbeTestStatsStorage, type ProbeTestCounter, type ProbeTestStatsRow, type ProbeTestStatsStorage } from './test-stats-storage.js';

const logger = scopedLogger('probe-test-stats');

const HOUR = 60 * 60 * 1000;
const MAX_MEASUREMENT_DURATION = (config.get<number>('measurement.timeout') + 5) * 1000;
const SETTLE_DELAY = 60 * 1000;
const MAX_FLUSH_INTERVAL = 60 * 1000;
const FLUSH_LEASE_TIME = 3 * 60 * 1000;
const CREATED_TTL = 2 * HOUR;
const ERROR_LOG_INTERVAL = 60 * 1000;

const KEY_PREFIX = 'gp:probe-test-stats:{probe-test-stats}';
const BUCKETS_KEY = `${KEY_PREFIX}:buckets`;

const FAILURE_SOURCE_OUTCOMES: Record<FailureSource, ProbeTestOutcome> = {
	target: 'failedTarget',
	resolver: 'failedResolver',
	internal: 'failedInternal',
};

const getProbeTestOutcome = (result: Pick<TestResult, 'status' | 'failureSource'>): ProbeTestOutcome => {
	return result.status === 'finished' ? 'finished' : FAILURE_SOURCE_OUTCOMES[result.failureSource ?? 'internal'];
};

const getBucketKeys = (hour: number) => {
	const prefix = `${KEY_PREFIX}:${hour}`;
	return { pending: `${prefix}:pending`, counters: `${prefix}:counters`, created: `${prefix}:created`, lease: `${prefix}:lease` };
};

const getBucketHour = (measurementId: string) => {
	const { minutesSinceEpoch } = parseMeasurementId(measurementId);
	return Math.floor(minutesSinceEpoch / 60) * HOUR;
};

const getTestKey = (measurementId: string, testId: string | number) => `${measurementId}_${testId}`;

// A run is dated by the creation of its measurement. Tests assigned by an API version that did not store creation times have none and get no run.
const toRuns = (tests: SettledProbeTest[], outcome: ProbeTestOutcome): ProbeTestRun[] => tests.flatMap(({ testKey, base, createdAt }) => {
	if (createdAt === null) {
		return [];
	}

	const [ measurementId, testId ] = testKey.split('_') as [ string, string ];
	const [ probeUuid, testType ] = base.split(':') as [ string, RequestType ];

	return [{ probeUuid, timestamp: new Date(createdAt), measurementId, testId: Number(testId), testType, outcome }];
});

export class ProbeTestStats {
	private readonly logError = _.throttle((operation: string, error: unknown) => logger.error(`Probe test stats ${operation} operation failed.`, error), ERROR_LOG_INTERVAL, { trailing: false });

	constructor (
		private readonly redis: RedisClient,
		private readonly storage: ProbeTestStatsStorage,
		private readonly runs: ProbeTestRuns,
	) {}

	recordAssignments (measurementId: string, type: RequestType, probes: Map<number, ServerProbe>, createdAt: Date): void {
		if (probes.size === 0) {
			return;
		}

		const hour = getBucketHour(measurementId);
		const { pending, counters, created } = getBucketKeys(hour);
		const tests = Array.from(probes, ([ testId, probe ]) => ({ testKey: getTestKey(measurementId, testId), base: `${probe.uuid}:${type}` }));

		this.redis.recordProbeTestAssignments(pending, counters, created, BUCKETS_KEY, hour, CREATED_TTL, measurementId, createdAt.getTime(), tests)
			.catch(error => this.onError('assignment', error));
	}

	recordResult (measurementId: string, testId: string, result: Pick<TestResult, 'status' | 'failureSource'>): void {
		const { pending, counters, created } = getBucketKeys(getBucketHour(measurementId));
		const outcome = getProbeTestOutcome(result);

		this.redis.settleProbeTests(pending, counters, created, outcome, [ getTestKey(measurementId, testId) ])
			.then(settled => this.runs.record(toRuns(settled, outcome)))
			.catch(error => this.onError('result', error));
	}

	recordTimeouts (measurementId: string, testIds: number[]): void {
		if (testIds.length === 0) {
			return;
		}

		const { pending, counters, created } = getBucketKeys(getBucketHour(measurementId));

		this.redis.settleProbeTests(pending, counters, created, 'timedOut', testIds.map(testId => getTestKey(measurementId, testId)))
			.then(settled => this.runs.record(toRuns(settled, 'timedOut')))
			.catch(error => this.onError('timeout', error));
	}

	async getFlushBacklog (): Promise<{ count: number; oldestAge: number }> {
		const now = Date.now();
		const hours = await this.getClosedBuckets(now, this.redis.withCommandOptions({ timeout: 5000 }));

		return {
			count: hours.length,
			oldestAge: hours.length ? now - hours[0]! - HOUR : 0,
		};
	}

	async flush (): Promise<void> {
		for (const hour of await this.getClosedBuckets()) {
			await this.flushBucket(hour);
		}
	}

	scheduleFlush () {
		setTimeout(() => {
			this.flush()
				.finally(() => this.scheduleFlush())
				.catch((error) => {
					logger.error('Failed to persist probe test stats.', error);
					metricsAgent.recordProbeTestStatsError('flush');
				});
		}, Math.round(Math.random() * MAX_FLUSH_INTERVAL)).unref();
	}

	private async getClosedBuckets (now = Date.now(), redis = this.redis): Promise<number[]> {
		const hours = await redis.zRangeByScore(BUCKETS_KEY, 0, now - HOUR - MAX_MEASUREMENT_DURATION - SETTLE_DELAY);
		return hours.map(Number);
	}

	private async flushBucket (hour: number): Promise<void> {
		const { pending, counters, created, lease } = getBucketKeys(hour);
		const now = Date.now();
		const claim = await this.redis.claimProbeTestStats(pending, counters, created, lease, now, now + FLUSH_LEASE_TIME);

		if (!claim) {
			return;
		}

		// Record the runs before writing the counts: the claim has already deleted the pending tests, so a retry after a failed write would not return them again.
		this.runs.record(toRuns(claim.pending, 'timedOut'));
		await this.storage.writeHourly(this.toRows(hour, claim.counters));
		await this.redis.multi().unlink([ pending, counters, created, lease ]).zRem(BUCKETS_KEY, hour.toString()).exec();
	}

	private toRows (hour: number, values: Record<string, string>): ProbeTestStatsRow[] {
		const rows: Record<string, ProbeTestStatsRow> = {};

		for (const [ field, value ] of Object.entries(values)) {
			const [ probeUuid, testType, counter ] = field.split(':') as [ string, RequestType, ProbeTestCounter ];
			const row = rows[`${probeUuid}:${testType}`] ??= { probeUuid, hour: new Date(hour), testType, ...createEmptyCounters() };
			row[counter] = Number(value);
		}

		return Object.values(rows);
	}

	private onError (operation: 'assignment' | 'result' | 'timeout', error: unknown) {
		metricsAgent.recordProbeTestStatsError(operation);
		this.logError(operation, error);
	}
}

let probeTestStats: ProbeTestStats;

export const getProbeTestStats = () => {
	if (!probeTestStats) {
		probeTestStats = new ProbeTestStats(getPersistentNoEvictionRedisClient(), getProbeTestStatsStorage(), getProbeTestRuns());
	}

	return probeTestStats;
};
