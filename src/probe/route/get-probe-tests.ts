import createHttpError from 'http-errors';
import type { IoContext } from '../../lib/server.js';
import type { ExtendedContext, ExtendedRouter } from '../../types.js';
import { authenticate } from '../../lib/http/middleware/authenticate.js';
import { corsAuthHandler } from '../../lib/http/middleware/cors.js';
import { getProbeTestRunsStorage } from '../test-runs-storage.js';
import { formatCursor, schema } from '../schema/get-probe-tests-schema.js';
import { getAuthorizedProbe } from './utils.js';

// Runs settled by another API process can be written up to one flush later, so live reads repeat the last 5 seconds.
const LIVE_CURSOR_DELAY = 5000;

const probeTestRunsStorage = getProbeTestRunsStorage();

export const registerGetProbeTestsRoute = (router: ExtendedRouter, context: IoContext): void => {
	const handle = async (ctx: ExtendedContext) => {
		const liveCursor = formatCursor({ timestamp: new Date(Date.now() - LIVE_CURSOR_DELAY), measurementId: '' });
		const valid = schema.validate(ctx.query);

		if (valid.error) {
			throw createHttpError(400, valid.error.message, { type: 'validation_error' });
		}

		const probe = await getAuthorizedProbe(ctx, context.adoptedProbes, true);
		const { runs, hasOlder } = await probeTestRunsStorage.readRuns(probe.uuid, valid.value);
		const oldestRun = runs.at(-1);

		ctx.body = {
			tests: runs,
			oldestCursor: oldestRun ? formatCursor(oldestRun) : null,
			liveCursor,
			hasOlder,
		};
	};

	router.get('/probes/:id/tests', '/probes/:id/tests', corsAuthHandler(), authenticate(), handle)
		.options('/probes/:id/tests', '/probes/:id/tests', corsAuthHandler());
};
