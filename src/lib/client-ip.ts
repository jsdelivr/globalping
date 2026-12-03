import { IncomingMessage } from 'node:http';
import { isIP, isIPv6, SocketAddress } from 'node:net';
import proxyaddr from 'proxy-addr';
import config from 'config';

const trustedProxies = config.get<string[]>('server.trustedProxies');
const fastlySharedSecret = config.get<string>('server.fastlySharedSecret');
const trustPredicate = proxyaddr.compile([
	...trustedProxies,
	'loopback',
	'linklocal',
]);

const getSingleHeaderValue = (value: string | string[] | undefined) => {
	if (Array.isArray(value)) {
		if (value.length !== 1) {
			return undefined;
		}

		return value[0];
	}

	return value;
};

const normalizeIp = (ip: string) => {
	if (!isIPv6(ip)) {
		return ip;
	}

	// Strip the zone before parsing to avoid truncating long IPv6 literals.
	const { address } = new SocketAddress({ address: ip.replace(/%.*/, ''), family: 'ipv6' });
	return /^::ffff:(\d+(?:\.\d+){3})$/.exec(address)?.[1] ?? ip;
};

const getFastlyClientIp = (req: IncomingMessage) => {
	if (!fastlySharedSecret) {
		return null;
	}

	const headerSecret = getSingleHeaderValue(req.headers['fastly-shared-secret']);

	if (!headerSecret) {
		return null;
	}

	if (headerSecret !== fastlySharedSecret) {
		return null;
	}

	const fastlyClientIp = getSingleHeaderValue(req.headers['fastly-client-ip']);

	if (!fastlyClientIp || !isIP(fastlyClientIp)) {
		return null;
	}

	return fastlyClientIp;
};

/**
 * Returns the real client IP, taking into account the configured trusted proxies.
 * Normalizes IPv4-mapped IPv6 address into IPv4.
 */
export const getIpFromRequest = (req: IncomingMessage) => {
	const fastlyClientIp = getFastlyClientIp(req);

	if (fastlyClientIp) {
		return normalizeIp(fastlyClientIp);
	}

	const ip = proxyaddr(req, (address, index) => isIP(address) !== 0 && trustPredicate(address, index));
	return normalizeIp(ip && isIP(ip) ? ip : req.socket.remoteAddress ?? '');
};
