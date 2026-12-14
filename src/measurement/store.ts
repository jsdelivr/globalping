import { promisify } from 'node:util';
import { brotliDecompress as brotliDecompressCallback } from 'node:zlib';
import Bluebird from 'bluebird';
import config from 'config';
import _ from 'lodash';
import { RESP_TYPES } from 'redis';

import { parseCompressedJsonBuffer } from '../lib/redis/compressed.js';
import type { OfflineProbe, ServerProbe } from '../probe/types.js';
import { scopedLogger } from '../lib/logger.js';
import type {
	MeasurementProgressMessage,
	MeasurementRecord,
	MeasurementRequest,
	MeasurementResult,
	MeasurementResultMessage,
	RequestType,
} from './types.js';
import { getDefaults } from './schema/utils.js';
import { getMeasurementRedisClient, type RedisCluster } from '../lib/redis/measurement-client.js';
import { AuthenticateStateUser } from '../lib/http/middleware/authenticate.js';
import { generateMeasurementId, parseMeasurementId } from './id.js';
import { MeasurementStoreOffloader } from './store-offloader.js';
import { measurementStoreClient } from '../lib/sql/client.js';
import { scopedFlight } from '../lib/single-flight.js';
import type { ExportMeta } from './types.js';
import { metricsAgent } from '../lib/metrics.js';
import { getPublicTagValues } from '../lib/geoip/utils.js';
import { getProbeTestStats } from '../probe/test-stats.js';

const logger = scopedLogger('store');
const singleFlight = scopedFlight('store');
const brotliDecompress = promisify(brotliDecompressCallback);

export const getMeasurementKey = (id: string, suffix: string = 'results'): string => {
	return `gp:m:{${id}}:${suffix}`;
};

const subtractObjects = (obj1: Record<string, unknown>, obj2: Record<string, unknown> = {}) => {
	const result: Record<string, unknown> = {};
	const keys1 = Object.keys(obj1);
	keys1.forEach((key) => {
		const value1 = obj1[key];
		const value2 = obj2[key];

		if (_.isPlainObject(value1) && _.isPlainObject(value2)) {
			const difference = subtractObjects(value1 as Record<string, unknown>, value2 as Record<string, unknown>);

			if (!_.isEmpty(difference)) {
				result[key] = difference;
			}
		} else if (!_.isEqual(value1, value2)) {
			result[key] = value1;
		}
	});

	return result;
};


export class MeasurementStore {
	private offloader = new MeasurementStoreOffloader(measurementStoreClient, this);
	private probeTestStats = getProbeTestStats();

	constructor (private readonly redis: RedisCluster) {
		this.redis = redis.withCommandOptions({ timeout: 60_000 }) as RedisCluster;
	}

	async getMeasurementBufferCompressed (id: string): Promise<Buffer | null> {
		return this.getFromRedisOrOffloaderBufferCompressed(id);
	}

	async getMeasurement (id: string): Promise<MeasurementRecord | null> {
		return this.getFromRedisOrOffloaderBufferCompressed(id)
			.then(b => b?.length ? brotliDecompress(b) : b)
			.then(b => b ? JSON.parse(b.toString('utf8')) as MeasurementRecord : null);
	}

	private async getFromRedisOrOffloaderBufferCompressed (id: string): Promise<Buffer | null> {
		let userTier;
		let minutesSinceEpoch;

		try {
			({ minutesSinceEpoch, userTier } = parseMeasurementId(id));
		} catch {
			return null;
		}

		const createdAtMs = minutesSinceEpoch * 60_000;
		const isOlderThan30m = Date.now() - createdAtMs > 30 * 60_000;

		return singleFlight(getMeasurementKey(id), async (key) => {
			if (isOlderThan30m) {
				try {
					const offloaded = await this.offloader.getMeasurementBufferCompressed(id, userTier, createdAtMs);

					if (offloaded) {
						return offloaded;
					}
				} catch {
					// Fall back to Redis.
				}
			}

			return this.redis.compressedJsonGetBufferCompressed(key);
		});
	}

	async getMeasurementsForOffloader (ids: string[]): Promise<(MeasurementRecord | null)[]> {
		return Bluebird.map(ids, id => this.redis.compressedJsonGet<MeasurementRecord>(getMeasurementKey(id)), { concurrency: 8 });
	}

	async getMeasurementIps (id: string): Promise<string[]> {
		const ips = await singleFlight(getMeasurementKey(id, 'ips'), key => this.redis.json.get(key) as Promise<string[] | null>);
		return ips || [];
	}

	async getMeasurementMetas (ids: string[]): Promise<Array<ExportMeta | null>> {
		return Bluebird.map(ids, id => singleFlight(getMeasurementKey(id, 'meta'), key => this.redis.json.get(key) as Promise<ExportMeta | null>), { concurrency: 8 });
	}

	async createMeasurement (request: MeasurementRequest, onlineProbesMap: Map<number, ServerProbe>, allProbes: (ServerProbe | OfflineProbe)[], userType?: AuthenticateStateUser['userType'], exportMeta: ExportMeta = {}): Promise<string> {
		const startTime = new Date();
		const isFinishedImmediately = onlineProbesMap.size === 0;
		const timeoutSeconds = request.timeout + 5;
		const timeoutTime = timeoutSeconds * 1000;
		const results = this.probesToResults(allProbes, request.type);
		const id = generateMeasurementId(startTime, userType);
		const key = getMeasurementKey(id);

		const measurement: Partial<MeasurementRecord> = {
			id,
			type: request.type,
			status: isFinishedImmediately ? 'finished' : 'in-progress',
			createdAt: startTime.toISOString(),
			updatedAt: startTime.toISOString(),
			target: request.target,
			timeout: request.timeout,
			...(request.limit && { limit: request.limit }),
			probesCount: allProbes.length,
			...(request.locations && { locations: request.locations }),
			measurementOptions: request.measurementOptions,
			...(request.scheduleId && { scheduleId: request.scheduleId }),
			...(request.configurationId && { configurationId: request.configurationId }),
			results,
		};
		const measurementWithoutDefaults = this.removeDefaults(measurement, request);
		const testsToProbes = Object.fromEntries(Array.from(onlineProbesMap, ([ testId, probe ]) => [ `${id}_${testId}`, probe.uuid ]));

		await Promise.all([
			!isFinishedImmediately && this.redis.zAdd('gp:in-progress-timeouts', { score: startTime.getTime() + timeoutTime, value: id }),
			!isFinishedImmediately && this.redis.set(getMeasurementKey(id, 'probes_awaiting'), onlineProbesMap.size, { EX: timeoutSeconds + 30 }),
			this.redis.json.set(key, '$', measurementWithoutDefaults),
			this.redis.json.set(getMeasurementKey(id, 'ips'), '$', allProbes.map(probe => probe.ipAddress)),
			this.redis.json.set(getMeasurementKey(id, 'meta'), '$', exportMeta),
			this.redis.expire(key, config.get<number>('measurement.resultTTL')),
			this.redis.expire(getMeasurementKey(id, 'ips'), config.get<number>('measurement.resultTTL')),
			this.redis.expire(getMeasurementKey(id, 'meta'), config.get<number>('measurement.resultTTL')),
			!_.isEmpty(testsToProbes) && this.redis.hSet('gp:test-to-probe', testsToProbes),
			!_.isEmpty(testsToProbes) && this.redis.hExpire('gp:test-to-probe', Object.keys(testsToProbes), timeoutSeconds + 120),
		]);

		this.probeTestStats.recordAssignments(id, request.type, onlineProbesMap, startTime);

		if (isFinishedImmediately) {
			await this.redis.compressedJsonCompress(key);
			this.offloader.enqueueForOffload(measurementWithoutDefaults as MeasurementRecord);
		}

		return id;
	}

	async storeMeasurementProgress (data: MeasurementProgressMessage): Promise<void> {
		if (data.overwrite) {
			await this.redis.recordProgress(data.measurementId, data.testId, data.result);
		} else {
			await this.redis.recordProgressAppend(data.measurementId, data.testId, data.result);
		}
	}

	async storeMeasurementResult (data: MeasurementResultMessage): Promise<MeasurementRecord | null> {
		const result = await this.redis.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer }).recordResult(data.measurementId, data.testId, data.result);

		if (!result) {
			return null;
		}

		this.probeTestStats.recordResult(data.measurementId, data.testId, data.result);
		const record = await parseCompressedJsonBuffer<MeasurementRecord>(result.recordBuffer);

		if (record) {
			this.offloader.enqueueForOffload(record);
			metricsAgent.recordMeasurementCompleted(record.type);
			await this.redis.zRem('gp:in-progress-timeouts', data.measurementId);
		}

		return record;
	}

	async markFinishedByTimeout (ids: string[]): Promise<void> {
		if (ids.length === 0) {
			return;
		}

		await Bluebird.map(ids, async (id) => {
			const result = await this.redis.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer }).markFinishedByTimeout(id);

			if (!result) {
				return;
			}

			this.probeTestStats.recordTimeouts(id, result.timedOutTestIds);
			const measurement = await parseCompressedJsonBuffer<MeasurementRecord>(result.recordBuffer);

			if (!measurement) {
				return;
			}

			this.offloader.enqueueForOffload(measurement);
			metricsAgent.recordMeasurementTimeout(measurement.type, result.timedOutTestIds.length);
		}, { concurrency: 32 });

		await this.redis.zRem('gp:in-progress-timeouts', ids);
	}

	async cleanup () {
		const SCAN_BATCH_SIZE = 2000;
		const CLEANUP_LEASE_TIME = 30_000;
		const now = Date.now();
		const timedOutIds = await this.redis.claimTimedOutMeasurements('gp:in-progress-timeouts', now, SCAN_BATCH_SIZE, now + CLEANUP_LEASE_TIME);

		await this.markFinishedByTimeout(timedOutIds);
	}

	scheduleCleanup () {
		const SCAN_INTERVAL_TIME = 5_000;
		const intervalTime = Math.round(Math.random() * SCAN_INTERVAL_TIME);

		setTimeout(() => {
			this.cleanup()
				.finally(() => this.scheduleCleanup())
				.catch(error => logger.error('Error in MeasurementStore.cleanup()', error));
		}, intervalTime).unref();
	}

	startOffloadWorker () {
		this.offloader.startRetryWorker();
	}

	async setOffloadedExpiration (ids: string[]): Promise<void> {
		if (ids.length === 0) {
			return;
		}

		await Bluebird.map(ids, id => this.redis.expire(getMeasurementKey(id), 60 * 60), { concurrency: 8 });
	}

	removeDefaults (measurement: Partial<MeasurementRecord>, request: MeasurementRequest): Partial<MeasurementRecord> {
		const defaults = getDefaults(request);

		// Removes `"limit": 1` from locations. E.g. [{"country": "US", "limit": 1}] => [{"country": "US"}]
		if (_.isArray(measurement.locations)) {
			measurement.locations = measurement.locations.map(location => location.limit === 1 ? _.omit(location, 'limit') : location);
		}

		return subtractObjects(measurement, defaults);
	}

	probesToResults (probes: (ServerProbe | OfflineProbe)[], type: RequestType) {
		const results = probes.map(probe => ({
			probe: {
				continent: probe.location.continent,
				region: probe.location.region,
				country: probe.location.country,
				state: probe.location.state ?? null,
				city: probe.location.city,
				asn: probe.location.asn,
				longitude: probe.location.longitude,
				latitude: probe.location.latitude,
				network: probe.location.network,
				tags: getPublicTagValues(probe.tags),
				resolvers: probe.resolvers,
			},
			result: this.getInitialResult(type, probe.status),
		} as MeasurementResult));

		return results;
	}

	getInitialResult (type: RequestType, status: ServerProbe['status'] | OfflineProbe['status']) {
		if (status === 'offline') {
			return {
				status: 'offline',
				rawOutput: 'This probe is currently offline. Please try again later.',
			};
		}

		if (type === 'http') {
			return {
				status: 'in-progress',
				rawHeaders: '',
				rawBody: '',
				rawOutput: '',
			};
		}

		return {
			status: 'in-progress',
			rawOutput: '',
		};
	}
}

let store: MeasurementStore;

export const getMeasurementStore = () => {
	if (!store) {
		store = new MeasurementStore(getMeasurementRedisClient());
		store.scheduleCleanup();
		store.startOffloadWorker();
	}

	return store;
};
