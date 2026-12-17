import config from 'config';
import type { Server } from 'socket.io';
import createHttpError from 'http-errors';
import apmAgent from 'elastic-apm-node';
import { PROBES_NAMESPACE } from '../lib/ws/server.js';
import type { ProbeRouter } from '../probe/router.js';
import type { ServerProbe } from '../probe/types.js';
import { metricsAgent } from '../lib/metrics.js';
import type { MeasurementStore } from './store.js';
import { getMeasurementStore } from './store.js';
import { checkHttpRequestWaf } from './schema/http-request-waf.js';
import { checkHttpAuth } from './http-auth.js';
import type { MeasurementRequest, MeasurementResultMessage, MeasurementProgressMessage, UserRequest, MeasurementRequestMessage } from './types.js';
import { checkPostMeasurementRateLimit, precheckPostMeasurementRateLimit } from '../lib/rate-limiter/rate-limiter-post.js';
import type { ExtendedContext } from '../types.js';

export class MeasurementRunner {
	constructor (
		private readonly io: Server,
		private readonly store: MeasurementStore,
		private readonly router: ProbeRouter,
		private readonly precheckRateLimit: typeof precheckPostMeasurementRateLimit,
		private readonly checkRateLimit: typeof checkPostMeasurementRateLimit,
	) {}

	async run (ctx: ExtendedContext): Promise<{ measurementId: string; probesCount: number }> {
		const userRequest = ctx.request.body as UserRequest;

		checkHttpAuth(ctx, userRequest);
		await this.precheckRateLimit(ctx, userRequest);
		await checkHttpRequestWaf(ctx, userRequest);

		const { onlineProbesMap, allProbes, request } = await this.router.findMatchingProbes(userRequest);
		const ipVersion = userRequest.measurementOptions?.ipVersion;

		if (allProbes.length === 0) {
			metricsAgent.recordNoProbesFound();
			throw createHttpError(422, `No matching IPv${ipVersion} probes available.`, { type: 'no_probes_found' });
		}

		await this.checkRateLimit(ctx, onlineProbesMap.size);

		const origin = this.toOrigin(ctx.get('Origin') || ctx.get('Referrer') || null);
		const userAgent = ctx.get('User-Agent') || null;
		const measurementId = await this.store.createMeasurement(request, onlineProbesMap, allProbes, ctx.state.user?.userType, { userAgent, origin });
		apmAgent.addLabels({ gpMeasurementId: measurementId, gpMeasurementType: request.type, gpMeasurementTarget: request.target, gpMeasurementProbes: onlineProbesMap.size }, false);

		if (onlineProbesMap.size) {
			this.sendToProbes(measurementId, onlineProbesMap, request);
		} else {
			metricsAgent.recordMeasurementCompleted(request.type);
		}

		metricsAgent.recordMeasurement(request.type, onlineProbesMap.size);

		return { measurementId, probesCount: allProbes.length };
	}

	async recordProgress (data: MeasurementProgressMessage): Promise<void> {
		await this.store.storeMeasurementProgress(data);
	}

	async recordResult (data: MeasurementResultMessage): Promise<void> {
		const record = await this.store.storeMeasurementResult(data);

		if (record) {
			metricsAgent.recordMeasurementTime(record.type, Date.now() - new Date(record.createdAt).getTime());
		}
	}

	private sendToProbes (measurementId: string, onlineProbesMap: Map<number, ServerProbe>, request: MeasurementRequest) {
		let inProgressTests = 0;
		const maxInProgressTests = config.get<number>('measurement.maxInProgressTests');
		onlineProbesMap.forEach((probe, index) => {
			const inProgressUpdates = request.inProgressUpdates && inProgressTests++ < maxInProgressTests;
			const requestMessage: MeasurementRequestMessage = {
				measurementId,
				testId: index.toString(),
				measurement: {
					...request.measurementOptions,
					type: request.type,
					target: request.target,
					inProgressUpdates,
					timeout: request.timeout,
				},
			};
			this.io.of(PROBES_NAMESPACE).to(probe.client).emit('probe:measurement:request', requestMessage);
		});
	}

	private toOrigin (value: string | null): string | null {
		if (!value) {
			return null;
		}

		try {
			const parsed = new URL(value);
			return `${parsed.protocol}//${parsed.host}`;
		} catch {
			return null;
		}
	}
}

export const initMeasurementRunner = (io: Server, router: ProbeRouter) => {
	return new MeasurementRunner(
		io,
		getMeasurementStore(),
		router,
		precheckPostMeasurementRateLimit,
		checkPostMeasurementRateLimit,
	);
};
