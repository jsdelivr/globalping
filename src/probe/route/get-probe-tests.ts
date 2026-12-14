import createHttpError from 'http-errors';
import type { IoContext } from '../../lib/server.js';
import type { ExtendedContext, ExtendedRouter } from '../../types.js';
import { authenticate } from '../../lib/http/middleware/authenticate.js';
import { corsAuthHandler } from '../../lib/http/middleware/cors.js';
import { getProbeTestRunsStorage } from '../test-runs-storage.js';
import { formatCursor, schema } from '../schema/get-probe-tests-schema.js';
import { getAuthorizedProbe } from './utils.js';

const probeTestRunsStorage = getProbeTestRunsStorage();

export const registerGetProbeTestsRoute = (router: ExtendedRouter, context: IoContext): void => {
	const handle = async (ctx: ExtendedContext) => {
		const valid = schema.validate(ctx.query);

		if (valid.error) {
			throw createHttpError(400, valid.error.message, { type: 'validation_error' });
		}

		const probe = await getAuthorizedProbe(ctx, context.adoptedProbes, true);
		const { runs, hasOlder } = await probeTestRunsStorage.readRuns(probe.uuid, valid.value);
		const oldestRun = runs.at(-1);

		ctx.body = {
			tests: runs,
			cursor: oldestRun ? formatCursor(oldestRun) : null,
			hasOlder,
		};
	};

	router.get('/probes/:id/tests', '/probes/:id/tests', corsAuthHandler(), authenticate(), handle)
		.options('/probes/:id/tests', '/probes/:id/tests', corsAuthHandler());
};
