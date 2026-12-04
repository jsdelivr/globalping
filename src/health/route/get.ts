import type { Context } from 'koa';
import type { Router } from '@koa/router';

import termListener from '../../lib/term-listener.js';

const handle = (ctx: Context): void => {
	const isTerminating = termListener.getIsTerminating();
	ctx.status = isTerminating ? 503 : 200;
	ctx.body = isTerminating ? 'Received SIGTERM, shutting down' : 'Alive';
};

export const registerHealthRoute = (router: Router): void => {
	router.get('/health', '/health', handle);
};
