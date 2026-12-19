module.exports = {
	server: {
		host: 'https://api.globalping.io',
		docsHost: 'https://globalping.io',
		port: 3000,
		processes: 2,
		cors: {
			trustedOrigins: [
				/^https:\/\/(?:[\w-]+\.)*globalping\.io$/,
				/^http:\/\/localhost:(?:13000|13010)$/,
			],
		},
		session: {
			cookieName: 'dash_session_token',
			cookieSecret: '',
		},
		trustedProxies: [],
		fastlySharedSecret: '',
	},
	websocketServer: {
		pingInterval: 3000,
		pingTimeout: 3000,
		minProbeVersion: '0.52.0',
		channelPrefix: 'socket.io',
	},
	redis: {
		standalonePersistent: {
			url: 'redis://localhost:7001',
		},
		standalonePersistentNoEviction: {
			url: 'redis://localhost:7003',
		},
		standaloneNonPersistent: {
			url: 'redis://localhost:7002',
		},
		clusterMeasurements: {
			// listing three nodes here is enough, the rest will be discovered automatically
			nodes: {
				0: 'redis://localhost:7101',
				1: 'redis://localhost:7102',
				2: 'redis://localhost:7103',
			},
			options: {
				RESP: 3,
				commandOptions: { timeout: undefined },
			},
		},
		sharedOptions: {
			RESP: 3,
			commandOptions: { timeout: undefined },
			password: 'PASSWORD',
			socket: {
				tls: false,
				keepAliveInitialDelay: 5000,
			},
		},
	},
	dashboardDb: {
		type: 'mysql',
		connection: {
			host: 'localhost',
			user: 'directus',
			password: 'password',
			database: 'dashboard-globalping',
			port: 3306,
		},
	},
	measurementStoreDb: {
		type: 'pg',
		connection: {
			host: 'localhost',
			user: 'globalping-api',
			password: 'password',
			database: 'globalping-measurement-store-1',
			port: 5432,
		},
	},
	timeSeriesDb: {
		type: 'pg',
		connection: {
			host: 'localhost',
			user: 'globalping-api',
			password: 'password',
			database: 'globalping-time-series-1',
			port: 5432,
		},
	},
	data: {
		domainBlacklistPath: 'data/DOMAIN_BLACKLIST.json',
		ipBlacklistPath: 'data/IP_BLACKLIST.json',
	},
	dashboard: {
		directusUrl: 'https://dash-directus.globalping.io',
	},
	admin: {
		key: '',
	},
	systemApi: {
		key: '',
	},
	geoip: {
		cache: {
			enabled: true,
			ttl: 3 * 24 * 60 * 60 * 1000, // 3 days
		},
	},
	maxmind: {
		accountId: '',
		licenseKey: '',
	},
	ipinfo: {
		apiKey: '',
	},
	ip2location: {
		apiKey: '',
	},
	adoptedProbes: {
		syncInterval: 60000,
	},
	probeLimit: {
		asnCityPerAccount: 2,
	},
	probeLogScopes: {
		activeWindow: 864_000, // 10 days in seconds
		readCacheTtl: 3_600_000, // 1 hour in ms
		minReporters: 10,
		fleetShare: 0.5,
		maxScopesPerReporter: 64,
	},
	adminData: {
		syncInterval: 60000,
	},
	scheduleData: {
		syncInterval: 60000,
	},
	measurement: {
		maxInProgressTests: 5,
		// Timeout after which measurement will be marked as finished even if not all probes respond
		timeout: 30, // 30 seconds
		// measurement result TTL in redis
		resultTTL: 7 * 24 * 60 * 60, // 7 days
		rateLimit: {
			post: {
				anonymousLimit: 250,
				authenticatedLimit: 500,
				reset: 3600,
			},
			getPerMeasurement: {
				limit: 5,
				reset: 2,
			},
		},
		limits: {
			anonymousTestsPerLocation: 50,
			anonymousTestsPerMeasurement: 50,
			authenticatedTestsPerLocation: 500,
			authenticatedTestsPerMeasurement: 500,
		},
		// Blocks HTTP requests matching selected OWASP CRS rules. Fails open on errors and timeouts.
		httpRequestWaf: {
			enabled: true,
			timeout: 200, // ms
			poolSize: 2, // worker threads in the cluster primary, shared by all API processes
			maxPendingChecks: 64, // for the whole host, and for each API process's checks sent to it; above this, requests aren't checked
		},
		// Anonymous HTTP measurements with a custom path, query, or headers require authentication.
		// The X-Globalping-Preview: http-auth request header applies the enforce mode to that request.
		httpAuth: {
			mode: 'warn', // off, warn (adds Deprecation, Sunset, and Link headers), or enforce (401)
			deprecationDate: '2026-12-15T00:00:00Z',
			sunsetDate: '2027-02-22T00:00:00Z',
			infoUrl: 'https://blog.globalping.io/http-measurements-authentication/',
		},
		globalDistribution: {
			AF: 5,
			AS: 15,
			EU: 30,
			OC: 10,
			NA: 30,
			SA: 10,
		},
	},
	reconnectProbesDelay: 2 * 60 * 1000,
	sigtermDelay: 25000,
};
