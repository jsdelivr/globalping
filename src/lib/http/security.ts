import type { Router } from '@koa/router';

export const registerSecurityRoutes = (router: Router): void => {
	router.get('/.well-known/security.txt', (ctx) => {
		const expires = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000);

		ctx.type = 'text/plain';
		ctx.body = `Contact: mailto:d@globalping.io\nExpires: ${expires.toISOString()}\n`;
		ctx.set('Cache-Control', 'public, max-age=3600');
	});

	router.get('/security.txt', (ctx) => {
		ctx.status = 301;
		ctx.redirect('/.well-known/security.txt');
	});
};
