import apmAgent from 'elastic-apm-node';
import createHttpError from 'http-errors';
import { parseMeasurementId } from '../id.js';
import { getMeasurementStore } from '../store.js';
import { checkGetMeasurementRateLimit } from '../../lib/rate-limiter/rate-limiter-get.js';
import type { ExtendedContext, ExtendedRouter } from '../../types.js';

const store = getMeasurementStore();
const notFound = () => createHttpError(404, `Couldn't find the requested measurement.`, { type: 'not_found' });

const handle = async (ctx: ExtendedContext): Promise<void> => {
	const { id } = ctx.params;

	if (!id || !/^[a-zA-Z0-9]+$/.test(id)) {
		ctx.status = 400;
		return;
	}

	await checkGetMeasurementRateLimit(ctx);

	const result = await store.getMeasurementBufferCompressed(id);
	apmAgent.addLabels({ gpMeasurementId: id });

	if (!result) {
		throw notFound();
	}

	let minutesSinceEpoch: number;

	try {
		({ minutesSinceEpoch } = parseMeasurementId(id));
	} catch {
		throw notFound();
	}

	const measurementAgeSeconds = Math.floor((Date.now() - minutesSinceEpoch * 60_000) / 1000);
	const isStableMeasurement = measurementAgeSeconds >= 3 * 60;

	ctx.set(
		'Cache-Control',
		isStableMeasurement
			? `public, max-age=${365 * 24 * 60 * 60}, immutable`
			: 'public, max-age=0',
	);

	ctx.type = 'application/json';
	ctx.compressed(result);
};

export const registerGetMeasurementRoute = (router: ExtendedRouter): void => {
	router.get('/measurements/:id', '/measurements/:id', handle);
};
