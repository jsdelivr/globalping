import type { Knex } from 'knex';
import Bluebird from 'bluebird';
import _ from 'lodash';
import config from 'config';
import got from 'got';
import { scopedLogger } from '../logger.js';
import type { ExtendedProbeLocationWithOverrides, ServerProbe, SocketProbe, ProbeLocation, Tag } from '../../probe/types.js';
import { getGroupingKey, normalizeCoordinate, normalizeFromPublicName, normalizeTags } from '../geoip/utils.js';
import { getContinentByCountry, getContinentName, getCountryByIso, getIndex, getRegionByCountry, getStateNameByIso } from '../location/location.js';
import { countries } from 'countries-list';
import { randomUUID } from 'crypto';

const logger = scopedLogger('adopted-probes');

export const PROBES_TABLE = 'gp_probes';
export const USERS_TABLE = 'directus_users';
export const ACCOUNTS_TABLE = 'gp_accounts';
export const ORGS_TABLE = 'gp_orgs';
export const MEMBERS_TABLE = 'gp_org_members';
const NOTIFICATIONS_TABLE = 'directus_notifications';
const directusUrl = config.get<string>('dashboard.directusUrl');
const systemKey = config.get<string>('systemApi.key');

export const escapeMdSymbols = (value: string): string => value
	.replace(/&/g, '&amp;')
	.replace(/</g, '&lt;')
	.replace(/>/g, '&gt;')
	.replace(/\r\n|\r|\n|\u2028|\u2029/g, ' ')
	.replace(/\\/g, '\\\\')
	.replace(/\[/g, '\\[')
	.replace(/\]/g, '\\]')
	.replace(/\*/g, '\\*')
	.replace(/_/g, '\\_')
	.replace(/`/g, '\\`');

type DProbe = {
	id: string;
	accountId: string | null;
	ip: string | null;
	name: string | null;
	altIps: string[];
	uuid: string;
	lastSyncDate: Date;
	tags: {
		type: 'user';
		value: string;
	}[];
	systemTags: string[];
	status: string;
	isIPv4Supported: boolean;
	isIPv6Supported: boolean;
	version: string;
	nodeVersion: string;
	hardwareDevice: string | null;
	hardwareDeviceFirmware: string | null;
	imageNodeVersion: string | null;
	debianVersion: string | null;
	arch: string | null;
	country: string;
	countryName: string;
	city: string;
	state: string | null;
	stateName: string | null;
	continent: string;
	continentName: string;
	region: string;
	latitude: number;
	longitude: number;
	asn: number;
	network: string;
	defaultPrefix: string | null;
	deprecatedPrefix: string | null;
	publicProbes: boolean;
	adoptionToken: string | null;
	extraAdoptionTokens: string[];
	allowedCountries: string[];
	customLocation: {
		country: string;
		city: string;
		latitude: number;
		longitude: number;
		state: string | null;
	} | null;
	originalLocation: {
		country: string;
		city: string;
		latitude: number;
		longitude: number;
		state: string | null;
	} | null;
	localAdoptionServer: {
		token: string;
		expiresAt: string;
		ips: string[];
	} | null;
	settings: {
		meteredConnection: boolean;
	};
};

export type Adoption = Omit<DProbe, 'accountId'> & {
	accountId: string;
};

type AdoptionWithCustomLocation = Adoption & {
	customLocation: NonNullable<DProbe['customLocation']>;
	originalLocation: NonNullable<DProbe['originalLocation']>;
};

export type Row = Omit<DProbe, 'tags' | 'systemTags' | 'altIps' | 'isIPv4Supported' | 'isIPv6Supported' | 'publicProbes' | 'allowedCountries' | 'customLocation' | 'originalLocation' | 'localAdoptionServer' | 'settings' | 'extraAdoptionTokens'> & {
	altIps: string;
	tags: string;
	systemTags: string;
	isIPv4Supported: number;
	isIPv6Supported: number;
	publicProbes: number;
	allowedCountries: string;
	customLocation: string | null;
	originalLocation: string | null;
	localAdoptionServer: string | null;
	settings: string;
	extraAdoptionTokens: string | null;
};

type DProbeFieldDescription = {
	probeField: string;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	format?: (probeValue: any, probe: SocketProbe, dProbe?: DProbe) => unknown;
	getCustomValue?: (dProbe: AdoptionWithCustomLocation) => unknown;
};

export class AdoptedProbes {
	private dProbes: DProbe[] = [];
	private idToDProbe: Map<string, DProbe> = new Map();
	private ipToDProbe: Map<string, DProbe> = new Map();
	private uuidToDProbe: Map<string, DProbe> = new Map();
	private syncBackToDashboard = process.env['SHOULD_SYNC_ADOPTIONS'] === 'true';
	static readonly dProbeFieldToProbeField = {
		uuid: {
			probeField: 'uuid',
		},
		ip: {
			probeField: 'ipAddress',
		},
		altIps: {
			probeField: 'altIpAddresses',
		},
		status: {
			probeField: 'status',
		},
		isIPv4Supported: {
			probeField: 'isIPv4Supported',
		},
		isIPv6Supported: {
			probeField: 'isIPv6Supported',
		},
		version: {
			probeField: 'version',
		},
		nodeVersion: {
			probeField: 'nodeVersion',
		},
		hardwareDevice: {
			probeField: 'hardwareDevice',
		},
		hardwareDeviceFirmware: {
			probeField: 'hardwareDeviceFirmware',
		},
		imageNodeVersion: {
			probeField: 'hostInfo.imageNodeVersion',
		},
		debianVersion: {
			probeField: 'hostInfo.debianVersion',
		},
		arch: {
			probeField: 'hostInfo.arch',
		},
		systemTags: {
			probeField: 'tags',
			format: (probeTags: Tag[], _probe?: SocketProbe, dProbe?: DProbe) => [
				...(dProbe && dProbe.publicProbes && dProbe.defaultPrefix ? [ AdoptedProbes.getGlobalUserTag(dProbe.defaultPrefix) ] : []),
				...probeTags.filter(({ type, subtype }) => type === 'system' && subtype !== 'deprecated').map(({ value }) => value),
			],
		},
		asn: {
			probeField: 'location.asn',
		},
		network: {
			probeField: 'location.network',
		},
		country: {
			probeField: 'location.country',
			getCustomValue: (dProbe: AdoptionWithCustomLocation) => dProbe.customLocation.country,
		},
		countryName: {
			probeField: 'location.country',
			format: (country: string) => getCountryByIso(country),
			getCustomValue: (dProbe: AdoptionWithCustomLocation) => getCountryByIso(dProbe.customLocation.country),
		},
		city: {
			probeField: 'location.city',
			getCustomValue: (dProbe: AdoptionWithCustomLocation) => dProbe.customLocation.city,
		},
		state: {
			probeField: 'location.state',
			getCustomValue: (dProbe: AdoptionWithCustomLocation) => dProbe.customLocation.state,
		},
		stateName: {
			probeField: 'location.state',
			format: (state: string | null) => state ? getStateNameByIso(state) : null,
			getCustomValue: (dProbe: AdoptionWithCustomLocation) => dProbe.customLocation.state ? getStateNameByIso(dProbe.customLocation.state) : null,
		},
		continent: {
			probeField: 'location.continent',
			getCustomValue: (dProbe: AdoptionWithCustomLocation) => getContinentByCountry(dProbe.customLocation.country),
		},
		continentName: {
			probeField: 'location.continent',
			format: (continent: string) => getContinentName(continent),
			getCustomValue: (dProbe: AdoptionWithCustomLocation) => getContinentName(getContinentByCountry(dProbe.customLocation.country)),
		},
		region: {
			probeField: 'location.region',
			getCustomValue: (dProbe: AdoptionWithCustomLocation) => getRegionByCountry(dProbe.customLocation.country),
		},
		latitude: {
			probeField: 'location.latitude',
			format: (latitude: number) => normalizeCoordinate(latitude),
			getCustomValue: (dProbe: AdoptionWithCustomLocation) => normalizeCoordinate(dProbe.customLocation.latitude),
		},
		longitude: {
			probeField: 'location.longitude',
			format: (longitude: number) => normalizeCoordinate(longitude),
			getCustomValue: (dProbe: AdoptionWithCustomLocation) => normalizeCoordinate(dProbe.customLocation.longitude),
		},
		allowedCountries: {
			probeField: 'location.allowedCountries',
		},
		originalLocation: {
			probeField: 'location',
			format: (location: ProbeLocation, _probe: SocketProbe, dProbe?: DProbe) => dProbe?.customLocation ? {
				country: location.country,
				city: location.city,
				latitude: location.latitude,
				longitude: location.longitude,
				state: location.state,
			} : null,
		},
		localAdoptionServer: {
			probeField: 'localAdoptionServer',
			format: (value: SocketProbe['localAdoptionServer'], _probe: SocketProbe, dProbe?: DProbe) => {
				const parsedDate = value?.expiresAt && Date.parse(value.expiresAt);

				if (!value || dProbe?.accountId || (parsedDate && parsedDate <= Date.now())) {
					return null;
				}

				return value;
			},
		},
	};

	constructor (
		private readonly sql: Knex,
		private readonly getProbesWithAdminData: () => SocketProbe[],
		private readonly emitToProbe: (client: string, event: string, payload: unknown) => void,
	) {}

	getById (id: string) {
		return this.idToDProbe.get(id) || null;
	}

	getByIp (ip: string) {
		return this.ipToDProbe.get(ip) || null;
	}

	getByUuid (uuid: string) {
		return this.uuidToDProbe.get(uuid) || null;
	}

	getUpdatedLocation (probe: SocketProbe, adminLocation?: ProbeLocation | null): ExtendedProbeLocationWithOverrides | null {
		const adoption = this.getByIp(probe.ipAddress);
		const location = adminLocation || probe.location;

		if (!adoption || !adoption.customLocation || !adoption.country || !probe.location.allowedCountries.includes(adoption.country)) {
			return null;
		}

		return {
			...location,
			continent: getContinentByCountry(adoption.country),
			region: getRegionByCountry(adoption.country),
			country: adoption.country,
			city: adoption.city,
			normalizedCity: normalizeFromPublicName(adoption.city),
			state: adoption.state,
			latitude: adoption.latitude,
			longitude: adoption.longitude,
			groupingKey: getGroupingKey(adoption.country, adoption.state, normalizeFromPublicName(adoption.city), location.asn),
			hasOverridesApplied: true,
		};
	}

	getUpdatedTags (probe: SocketProbe): Tag[] | null {
		const adoption = this.getByIp(probe.ipAddress);

		if (!adoption || (!adoption.tags.length && !adoption.publicProbes)) {
			return null;
		}

		return [
			...probe.tags,
			...(adoption.publicProbes && adoption.defaultPrefix ? [{
				type: 'system' as const,
				value: AdoptedProbes.getGlobalUserTag(adoption.defaultPrefix),
			}] : []),
			...(adoption.publicProbes && adoption.deprecatedPrefix ? [{
				type: 'system' as const,
				subtype: 'deprecated' as const,
				value: AdoptedProbes.getGlobalUserTag(adoption.deprecatedPrefix),
			}] : []),
			...adoption.tags,
		];
	}

	getUpdatedProbes (probes: SocketProbe[]): ServerProbe[] {
		return probes.map((probe) => {
			const adoption = this.getByIp(probe.ipAddress);

			if (!adoption || !adoption.accountId) {
				return { ...probe, location: { ...probe.location, hasOverridesApplied: true } };
			}

			const customLocation = this.getUpdatedLocation(probe);
			const newLocation = customLocation || { ...probe.location, hasOverridesApplied: true as const };
			const customTags = this.getUpdatedTags(probe);
			const newTags = customTags || probe.tags;
			const newNormalizedTags = customTags ? normalizeTags(customTags) : probe.normalizedTags;
			const newIndex = customLocation || customTags ? getIndex(newLocation, newNormalizedTags) : probe.index;

			return {
				...probe,
				location: newLocation,
				tags: newTags,
				normalizedTags: newNormalizedTags,
				index: newIndex,
				owner: { id: adoption.accountId },
			};
		});
	}

	scheduleSync () {
		setTimeout(() => {
			this.syncDashboardData()
				.finally(() => this.scheduleSync())
				.catch(error => logger.error('Error in AdoptedProbes.syncDashboardData() (affects all probes)', error));
		}, config.get<number>('adoptedProbes.syncInterval')).unref();
	}

	async syncDashboardData () {
		await this.fetchDProbes();

		if (!this.syncBackToDashboard) {
			return;
		}

		const probes = this.getProbesWithAdminData();
		// 'probe' - usual API probe. 'dProbe' - dashboard probe data stored in sql.
		const { dProbesWithProbe, dProbesWithoutProbe, probesWithoutDProbe } = this.matchDProbesAndProbes(probes);
		this.syncProbeSettings(dProbesWithProbe);

		const { updatedDProbes, dProbeDataUpdates } = this.generateUpdatedDProbes(dProbesWithProbe, dProbesWithoutProbe);
		const { dProbesToDelete, nullifyIpUpdates, dProbeAltIpUpdates } = this.findDProbeDuplicates(updatedDProbes);

		const dProbeUpdates = this.mergeUpdates(dProbeDataUpdates, dProbeAltIpUpdates, dProbesToDelete);

		await this.resolveIfError(this.deleteDProbes(dProbesToDelete));
		// Nullify dProbe IPs before any other updates to avoid duplicate entry conflicts.
		await Bluebird.map(nullifyIpUpdates, ({ dProbe, update }) => this.resolveIfError(this.updateDProbe(dProbe, update)), { concurrency: 8 });
		await Bluebird.map(dProbeUpdates, ({ dProbe, update }) => this.resolveIfError(this.updateDProbe(dProbe, update)), { concurrency: 8 });
		probesWithoutDProbe.length && logger.info('probesWithoutDProbe:', { probes: probesWithoutDProbe });
		await Bluebird.map(probesWithoutDProbe, probe => this.resolveIfError(this.createDProbe(probe)), { concurrency: 8 });
	}

	private async resolveIfError (pr: Promise<void>): Promise<void> {
		return pr.catch((e) => {
			logger.error('Error while syncing individual probe data.', e);
		});
	}

	public async fetchDProbes () {
		const rows = await this.sql(PROBES_TABLE)
			.leftJoin(ACCOUNTS_TABLE, `${PROBES_TABLE}.account_id`, `${ACCOUNTS_TABLE}.id`)
			.leftJoin(USERS_TABLE, function () {
				this.on(`${ACCOUNTS_TABLE}.user`, `${USERS_TABLE}.id`)
					.andOnVal(`${USERS_TABLE}.status`, '=', 'active');
			})
			.leftJoin(ORGS_TABLE, `${ACCOUNTS_TABLE}.org`, `${ORGS_TABLE}.id`)
			// First item will be preserved, so we are prioritizing adopted and online probes.
			// Sorting by id at the end so order is the same in any table state.
			.orderByRaw(`IF (${PROBES_TABLE}.account_id IS NOT NULL, 1, 2), ${PROBES_TABLE}.lastSyncDate DESC, ${PROBES_TABLE}.onlineTimesToday DESC, FIELD(${PROBES_TABLE}.status, 'ready') DESC, ${PROBES_TABLE}.id DESC`)
			.select<Row[]>(
				`${PROBES_TABLE}.*`,
				this.sql.raw(`IF(${USERS_TABLE}.id IS NOT NULL OR ${ORGS_TABLE}.id IS NOT NULL, ${PROBES_TABLE}.account_id, NULL) AS accountId`),
				this.sql.raw(`COALESCE(${ORGS_TABLE}.name, ${USERS_TABLE}.default_prefix) AS defaultPrefix`),
				this.sql.raw(`COALESCE(${ORGS_TABLE}.deprecated_prefix, ${USERS_TABLE}.deprecated_prefix) AS deprecatedPrefix`),
				this.sql.raw(`COALESCE(${ORGS_TABLE}.public_probes, ${USERS_TABLE}.public_probes) AS publicProbes`),
				this.sql.raw(`COALESCE(${ORGS_TABLE}.adoption_token, ${USERS_TABLE}.adoption_token) AS adoptionToken`),
				this.sql.raw(`${ORGS_TABLE}.extra_adoption_tokens AS extraAdoptionTokens`),
			);

		const dProbes: DProbe[] = rows.map(row => ({
			...row,
			extraAdoptionTokens: row.extraAdoptionTokens ? (JSON.parse(row.extraAdoptionTokens) as { token: string }[]).map(extra => extra.token) : [],
			altIps: JSON.parse(row.altIps) as string[],
			tags: (JSON.parse(row.tags) as { prefix: string; value: string; format?: string }[])
				.map(({ prefix, value, format }) => {
					if (format === 'v1') {
						return { type: 'user' as const, value: `u-${prefix}-${value}` };
					}

					return { type: 'user' as const, value: `u-${prefix}:${value}` };
				}),
			systemTags: JSON.parse(row.systemTags) as string[],
			isIPv4Supported: Boolean(row.isIPv4Supported),
			isIPv6Supported: Boolean(row.isIPv6Supported),
			latitude: row.latitude ? normalizeCoordinate(row.latitude) : row.latitude,
			longitude: row.longitude ? normalizeCoordinate(row.longitude) : row.longitude,
			publicProbes: Boolean(row.publicProbes),
			allowedCountries: JSON.parse(row.allowedCountries) as string[],
			customLocation: row.customLocation ? JSON.parse(row.customLocation) as DProbe['customLocation'] : null,
			originalLocation: row.originalLocation ? JSON.parse(row.originalLocation) as DProbe['originalLocation'] : null,
			localAdoptionServer: row.localAdoptionServer ? JSON.parse(row.localAdoptionServer) as DProbe['localAdoptionServer'] : null,
			settings: JSON.parse(row.settings) as DProbe['settings'],
		}));

		this.dProbes = dProbes;

		this.ipToDProbe = new Map<string, DProbe>([
			...this.dProbes.filter(adoption => !!adoption.ip).map(adoption => [ adoption.ip!, adoption ] as const),
			...this.dProbes.map(adoption => adoption.altIps.map(altIp => [ altIp, adoption ] as const)).flat(),
		]);

		this.uuidToDProbe = new Map(this.dProbes.filter(({ uuid }) => !!uuid).map(adoption => [ adoption.uuid, adoption ]));

		this.idToDProbe = new Map(this.dProbes.map(adoption => [ adoption.id, adoption ]));
	}

	/**
	 * Matches probes with dProbes. Priority order:
	 * 1. Match by UUID + adopted
	 * 2. Match by IP + adopted
	 * 3. Match by alt IP + adopted
	 * 4. Match by UUID
	 * 5. Match by IP
	 * 6. Match by alt IP
	 *
	 * This ensures that adopted probes take precedence over non-adopted ones in further logic.
	 */
	private matchDProbesAndProbes (probes: SocketProbe[]) {
		// `ipAddress` duplicates are possible (https://github.com/jsdelivr/globalping/issues/502), so we are filtering them out. Sorting by client to prefer the probe that will stay after `syncProbeLimits` run.
		probes = _.uniqBy(_.sortBy(probes, [ 'client' ]), probe => probe.ipAddress);
		const uuidToProbe = new Map(probes.map(probe => [ probe.uuid, probe ]));
		const ipToProbe = new Map(probes.map(probe => [ probe.ipAddress, probe ]));
		const altIpToProbe = new Map(probes.map(probe => probe.altIpAddresses.map(altIp => [ altIp, probe ] as const)).flat());
		const dProbesWithProbe: { dProbe: DProbe; probe: SocketProbe }[] = [];

		// Searching probe for the dProbe by: adopted UUID.
		let dProbesWithoutProbe: DProbe[] = [];

		this.dProbes.forEach((dProbe) => {
			const probe = dProbe.uuid && uuidToProbe.get(dProbe.uuid);

			if (probe && dProbe.accountId) {
				dProbesWithProbe.push({ dProbe, probe });
				uuidToProbe.delete(probe.uuid);
				ipToProbe.delete(probe.ipAddress);
				probe.altIpAddresses.forEach(altIp => altIpToProbe.delete(altIp));
			} else {
				dProbesWithoutProbe.push(dProbe);
			}
		});

		// Searching probe for the dProbe by: adopted dProbe IP -> probe IP.
		let dProbesToCheck = [ ...dProbesWithoutProbe ];
		dProbesWithoutProbe = [];

		dProbesToCheck.forEach((dProbe) => {
			const probe = dProbe.ip && ipToProbe.get(dProbe.ip);

			if (probe && dProbe.accountId) {
				dProbesWithProbe.push({ dProbe, probe });
				uuidToProbe.delete(probe.uuid);
				ipToProbe.delete(probe.ipAddress);
				probe.altIpAddresses.forEach(altIp => altIpToProbe.delete(altIp));
			} else {
				dProbesWithoutProbe.push(dProbe);
			}
		});

		// Searching probe for the dProbe by: adopted dProbe IP -> probe alt IP.
		dProbesToCheck = [ ...dProbesWithoutProbe ];
		dProbesWithoutProbe = [];

		dProbesToCheck.forEach((dProbe) => {
			const probe = dProbe.ip && altIpToProbe.get(dProbe.ip);

			if (probe && dProbe.accountId) {
				dProbesWithProbe.push({ dProbe, probe });
				uuidToProbe.delete(probe.uuid);
				ipToProbe.delete(probe.ipAddress);
				probe.altIpAddresses.forEach(altIp => altIpToProbe.delete(altIp));
			} else {
				dProbesWithoutProbe.push(dProbe);
			}
		});

		// Searching probe for the dProbe by: adopted dProbe alt IP -> probe IP or alt IP.
		dProbesToCheck = [ ...dProbesWithoutProbe ];
		dProbesWithoutProbe = [];

		dProbesToCheck.forEach((dProbe) => {
			for (const altIp of dProbe.altIps) {
				const probe = ipToProbe.get(altIp) || altIpToProbe.get(altIp);

				if (probe && dProbe.accountId) {
					dProbesWithProbe.push({ dProbe, probe });
					uuidToProbe.delete(probe.uuid);
					ipToProbe.delete(probe.ipAddress);
					probe.altIpAddresses.forEach(altIp => altIpToProbe.delete(altIp));
					return;
				}
			}

			dProbesWithoutProbe.push(dProbe);
		});

		// Searching probe for the dProbe by: UUID.
		dProbesToCheck = [ ...dProbesWithoutProbe ];
		dProbesWithoutProbe = [];

		dProbesToCheck.forEach((dProbe) => {
			const probe = dProbe.uuid && uuidToProbe.get(dProbe.uuid);

			if (probe) {
				dProbesWithProbe.push({ dProbe, probe });
				uuidToProbe.delete(probe.uuid);
				ipToProbe.delete(probe.ipAddress);
				probe.altIpAddresses.forEach(altIp => altIpToProbe.delete(altIp));
			} else {
				dProbesWithoutProbe.push(dProbe);
			}
		});

		// Searching probe for the dProbe by: dProbe IP -> probe IP.
		dProbesToCheck = [ ...dProbesWithoutProbe ];
		dProbesWithoutProbe = [];

		dProbesToCheck.forEach((dProbe) => {
			const probe = dProbe.ip && ipToProbe.get(dProbe.ip);

			if (probe) {
				dProbesWithProbe.push({ dProbe, probe });
				uuidToProbe.delete(probe.uuid);
				ipToProbe.delete(probe.ipAddress);
				probe.altIpAddresses.forEach(altIp => altIpToProbe.delete(altIp));
			} else {
				dProbesWithoutProbe.push(dProbe);
			}
		});

		// Searching probe for the dProbe by: dProbe IP -> probe alt IP.
		dProbesToCheck = [ ...dProbesWithoutProbe ];
		dProbesWithoutProbe = [];

		dProbesToCheck.forEach((dProbe) => {
			const probe = dProbe.ip && altIpToProbe.get(dProbe.ip);

			if (probe) {
				dProbesWithProbe.push({ dProbe, probe });
				uuidToProbe.delete(probe.uuid);
				ipToProbe.delete(probe.ipAddress);
				probe.altIpAddresses.forEach(altIp => altIpToProbe.delete(altIp));
			} else {
				dProbesWithoutProbe.push(dProbe);
			}
		});

		// Searching probe for the dProbe by: dProbe alt IP -> probe IP or alt IP.
		dProbesToCheck = [ ...dProbesWithoutProbe ];
		dProbesWithoutProbe = [];

		dProbesToCheck.forEach((dProbe) => {
			for (const altIp of dProbe.altIps) {
				const probe = ipToProbe.get(altIp) || altIpToProbe.get(altIp);

				if (probe) {
					dProbesWithProbe.push({ dProbe, probe });
					uuidToProbe.delete(probe.uuid);
					ipToProbe.delete(probe.ipAddress);
					probe.altIpAddresses.forEach(altIp => altIpToProbe.delete(altIp));
					return;
				}
			}

			dProbesWithoutProbe.push(dProbe);
		});

		// Searching probe for the dProbe by: offline dProbe token+asn+city -> probe token+asn+city.
		dProbesToCheck = [ ...dProbesWithoutProbe ];
		dProbesWithoutProbe = [];
		const adoptionTokenToProbes = _.groupBy(([ ...uuidToProbe.values() ]).filter(probe => !!probe.adoptionToken), probe => `${probe.adoptionToken}-${probe.location.asn}-${probe.location.city}`);

		dProbesToCheck.forEach((dProbe) => {
			const group = dProbe.status === 'offline'
				? [ dProbe.adoptionToken, ...dProbe.extraAdoptionTokens ]
					.filter((token): token is string => !!token)
					.map(token => adoptionTokenToProbes[`${token}-${dProbe.asn}-${dProbe.originalLocation?.city ?? dProbe.city}`])
					.find(probes => probes?.length)
				: undefined;
			const probe = group?.shift();

			if (probe) {
				dProbesWithProbe.push({ dProbe, probe });
				uuidToProbe.delete(probe.uuid);
				ipToProbe.delete(probe.ipAddress);
				probe.altIpAddresses.forEach(altIp => altIpToProbe.delete(altIp));
			} else {
				dProbesWithoutProbe.push(dProbe);
			}
		});

		const probesWithoutDProbe = [ ...uuidToProbe.values() ];
		return { dProbesWithProbe, dProbesWithoutProbe, probesWithoutDProbe };
	}

	private syncProbeSettings (dProbesWithProbe: { dProbe: DProbe; probe: SocketProbe }[]) {
		for (const { dProbe, probe } of dProbesWithProbe) {
			if (!_.isEqual(probe.settings, dProbe.settings)) {
				this.emitToProbe(probe.client, 'api:settings:update', dProbe.settings);
			}
		}
	}

	private generateUpdatedDProbes (dProbesWithProbe: { dProbe: DProbe; probe: SocketProbe }[], dProbesWithoutProbe: DProbe[]) {
		const dProbeDataUpdates: { dProbe: DProbe; update: Partial<DProbe> }[] = [];
		const updatedDProbes: DProbe[] = [];

		dProbesWithProbe.forEach(({ dProbe, probe }) => {
			const updateObject: Record<string, unknown> = {};

			const entries: [string, DProbeFieldDescription][] = Object.entries(AdoptedProbes.dProbeFieldToProbeField);
			entries.forEach(([ dProbeField, { probeField, getCustomValue, format }]) => {
				const dProbeValue = _.get(dProbe, dProbeField) as unknown;
				let probeValue = _.get(probe, probeField) as unknown;

				if (format) {
					probeValue = format(probeValue, probe, dProbe);
				}

				let targetValue = probeValue;

				if (getCustomValue && dProbe.customLocation && probe.location.allowedCountries.includes(dProbe.customLocation.country)) {
					targetValue = getCustomValue(dProbe as AdoptionWithCustomLocation);
				}

				if (!_.isEqual(dProbeValue, targetValue)) {
					updateObject[dProbeField] = targetValue;
				}
			});

			if (!this.isToday(dProbe.lastSyncDate)) {
				updateObject['lastSyncDate'] = new Date();
			}

			if (!_.isEmpty(updateObject)) {
				dProbeDataUpdates.push({ dProbe, update: updateObject });
			}

			updatedDProbes.push({ ...dProbe, ...updateObject });
		});

		dProbesWithoutProbe.forEach((dProbe) => {
			const updateObject = {
				...(dProbe.status !== 'offline' && { status: 'offline' }),
			};

			if (!_.isEmpty(updateObject)) {
				dProbeDataUpdates.push({ dProbe, update: updateObject });
			}

			updatedDProbes.push({ ...dProbe, ...updateObject });
		});

		return { dProbeDataUpdates, updatedDProbes };
	}

	private findDProbeDuplicates (updatedDProbes: DProbe[]) {
		const dProbesToDelete: DProbe[] = [];
		const nullifyIpUpdates: { dProbe: DProbe; update: { ip: null; status: 'offline' } }[] = [];
		const dProbeAltIpUpdates: { dProbe: DProbe; update: { altIps: string[] } }[] = [];
		const uniqUuids = new Map<string, DProbe>();
		const uniqIps = new Map<string, DProbe>();

		updatedDProbes.forEach((dProbe) => {
			const existingDProbe = uniqUuids.get(dProbe.uuid) || (dProbe.ip && uniqIps.get(dProbe.ip));

			if (existingDProbe && (existingDProbe.accountId === dProbe.accountId || dProbe.accountId === null)) {
				logger.warn('Removable duplication found.', {
					stay: _.pick(existingDProbe, [ 'id', 'uuid', 'ip', 'altIps', 'accountId' ]),
					delete: _.pick(dProbe, [ 'id', 'uuid', 'ip', 'altIps', 'accountId' ]),
				});

				dProbesToDelete.push(dProbe);
				return;
			} else if (existingDProbe && dProbe.ip && uniqIps.has(dProbe.ip) && dProbe.status === 'offline') {
				logger.warn('Offline IP duplication found.', {
					ready: _.pick(existingDProbe, [ 'id', 'uuid', 'ip', 'altIps', 'accountId' ]),
					offline: _.pick(dProbe, [ 'id', 'uuid', 'ip', 'altIps', 'accountId' ]),
				});

				nullifyIpUpdates.push({ dProbe, update: { ip: null, status: 'offline' } });
			} else if (existingDProbe) {
				logger.error('Unremovable duplication found.', {
					stay: _.pick(existingDProbe, [ 'id', 'uuid', 'ip', 'altIps', 'accountId' ]),
					duplicate: _.pick(dProbe, [ 'id', 'uuid', 'ip', 'altIps', 'accountId' ]),
				});
			}

			const duplicatedAltIps: string[] = [];
			const newAltIps: string[] = [];

			for (const altIp of dProbe.altIps) {
				if (uniqIps.has(altIp)) {
					duplicatedAltIps.push(altIp);
				} else {
					newAltIps.push(altIp);
				}
			}

			if (duplicatedAltIps.length) {
				dProbeAltIpUpdates.push({ dProbe, update: { altIps: newAltIps } });
			}

			uniqUuids.set(dProbe.uuid, dProbe);
			dProbe.ip && uniqIps.set(dProbe.ip, dProbe);
			newAltIps.forEach(altIp => uniqIps.set(altIp, dProbe));
		});

		return { dProbesToDelete, nullifyIpUpdates, dProbeAltIpUpdates };
	}

	private mergeUpdates (
		dProbeDataUpdates: { dProbe: DProbe; update: Partial<DProbe> }[],
		dProbeAltIpUpdates: { dProbe: DProbe; update: { altIps: string[] } }[],
		dProbesToDelete: DProbe[],
	): { dProbe: DProbe; update: Partial<DProbe> }[] {
		const altIpUpdatesById = new Map(dProbeAltIpUpdates.map(altIpUpdate => [ altIpUpdate.dProbe.id, altIpUpdate ]));

		const dProbeUpdates = dProbeDataUpdates.map((dProbeDataUpdate) => {
			const { dProbe, update } = dProbeDataUpdate;
			const altIpUpdate = altIpUpdatesById.get(dProbe.id);

			if (altIpUpdate) {
				altIpUpdatesById.delete(dProbe.id);
				return { dProbe, update: { ...update, ...altIpUpdate.update } };
			}

			return dProbeDataUpdate;
		});

		// Some of the altIpUpdatesById are merged with dProbeUpdates, others are included here.
		const allUpdates = [ ...dProbeUpdates, ...altIpUpdatesById.values() ];

		// Removing updates of probes that will be deleted.
		const deleteIds = dProbesToDelete.map(({ id }) => id);
		const filteredUpdates = allUpdates.filter(({ dProbe }) => !deleteIds.includes(dProbe.id));
		return filteredUpdates;
	}

	private async updateDProbe (dProbe: DProbe, update: Partial<DProbe>) {
		const formattedUpdate = Object.fromEntries(Object.entries(update).map(([ key, value ]) => [
			key, (_.isObject(value) && !_.isDate(value)) ? JSON.stringify(value) : value,
		]));

		await this.sql(PROBES_TABLE).where({ id: dProbe.id }).update(formattedUpdate);

		// If there is a custom city in a country that is no longer in the allowedCountries list, send notification to user.
		if (update.country && dProbe.accountId) {
			const adoption = dProbe as Adoption;

			if (dProbe.customLocation && dProbe.country === dProbe.customLocation.country) {
				await this.sendNotificationCityNotApplied(adoption, update.country);
			} else if (dProbe.customLocation && update.country === dProbe.customLocation.country) {
				await this.sendNotificationCityAppliedAgain(adoption, update.country);
			}
		}
	}

	private async deleteDProbes (dProbesToDelete: DProbe[]) {
		if (dProbesToDelete.length) {
			logger.warn('Deleting ids:', dProbesToDelete.map(({ id }) => id));
			await this.sql(PROBES_TABLE).whereIn('id', dProbesToDelete.map(({ id }) => id)).delete();
		}
	}

	private async createDProbe (probe: SocketProbe) {
		const dProbe: Record<string, unknown> = {
			id: randomUUID(),
			date_created: new Date(),
			lastSyncDate: new Date(),
		};

		const entries: [string, DProbeFieldDescription][] = Object.entries(AdoptedProbes.dProbeFieldToProbeField);
		entries.forEach(([ dProbeField, { probeField, format }]) => {
			let probeValue = _.get(probe, probeField) as unknown;

			if (format) {
				probeValue = format(probeValue, probe);
			}

			if (_.isObject(probeValue) && !_.isDate(probeValue)) {
				probeValue = JSON.stringify(probeValue);
			}

			dProbe[dProbeField] = probeValue;
		});

		logger.info('inserting dProbe:', { probe: dProbe });
		await this.sql(PROBES_TABLE).insert(dProbe);
	}

	// Directus resolves the account into recipients: the user for a personal account, the admins for an org one.
	private async sendNotification (accountId: string, type: string, subject: string, message: string) {
		const recipients = this.sql(ACCOUNTS_TABLE)
			.leftJoin(MEMBERS_TABLE, function () {
				this.on(`${MEMBERS_TABLE}.org`, `${ACCOUNTS_TABLE}.org`)
					.andOnVal(`${MEMBERS_TABLE}.role`, '=', 'admin');
			})
			.where(`${ACCOUNTS_TABLE}.id`, accountId)
			.select(this.sql.raw(`COALESCE(${ACCOUNTS_TABLE}.user, ${MEMBERS_TABLE}.user)`));

		const existing = await this.sql(NOTIFICATIONS_TABLE)
			.where({ message })
			.whereIn('recipient', recipients)
			.whereRaw('DATE(timestamp) = CURRENT_DATE')
			.first<{ recipient: string }>('recipient');

		if (existing) {
			return;
		}

		await got.post(`${directusUrl}/notifications`, {
			json: { account_id: accountId, type, subject, message },
			headers: {
				Authorization: `Bearer ${systemKey}`,
			},
			timeout: {
				request: 5000,
			},
			retry: {
				limit: 2,
			},
		});
	}

	private async sendNotificationCityNotApplied (adoption: Adoption, probeCountry: string) {
		const newCountry = countries[probeCountry as keyof typeof countries]?.name || probeCountry;
		const oldCountry = countries[adoption.country as keyof typeof countries]?.name || adoption.country;

		return this.sendNotification(
			adoption.accountId,
			'probe_location_changed',
			adoption.name ? `Your probe ${adoption.name} changed location` : `Your probe's location has changed`,
			`Globalping detected that your ${adoption.name ? `probe [${escapeMdSymbols(adoption.name)}](/probes/${adoption.id}) with IP address **${adoption.ip}**` : `[probe with IP address ${adoption.ip}](/probes/${adoption.id})`} has changed its location from ${oldCountry} to ${newCountry}. The custom city value "${adoption.customLocation!.city}" is not applied anymore.\n\nIf this change is not right, please follow the steps in [this issue](https://github.com/jsdelivr/globalping/issues/660).`,
		);
	}

	private async sendNotificationCityAppliedAgain (adoption: Adoption, probeCountry: string) {
		const newCountry = countries[probeCountry as keyof typeof countries]?.name || probeCountry;
		const oldCountry = countries[adoption.country as keyof typeof countries]?.name || adoption.country;

		return this.sendNotification(
			adoption.accountId,
			'probe_location_changed_back',
			adoption.name ? `Your probe ${adoption.name} returned to its previous location` : `Your probe's location has changed back`,
			`Globalping detected that your ${adoption.name ? `probe [${escapeMdSymbols(adoption.name)}](/probes/${adoption.id}) with IP address **${adoption.ip}**` : `[probe with IP address ${adoption.ip}](/probes/${adoption.id})`} has changed its location back from ${oldCountry} to ${newCountry}. The custom city value "${adoption.customLocation!.city}" is now applied again.`,
		);
	}

	private isToday (date: Date) {
		const currentDate = new Date();
		return date.toDateString() === currentDate.toDateString();
	}

	static getGlobalUserTag (defaultPrefix: string) {
		return `u-${defaultPrefix}`;
	}

	static formatProbeAsDProbe (probe: SocketProbe): Omit<DProbe, 'id' | 'lastSyncDate' | 'defaultPrefix' | 'deprecatedPrefix' | 'publicProbes' | 'adoptionToken' | 'extraAdoptionTokens' | 'settings' | 'imageNodeVersion' | 'debianVersion' | 'arch'> {
		return {
			accountId: null,
			ip: probe.ipAddress,
			name: null,
			altIps: probe.altIpAddresses,
			uuid: probe.uuid,
			tags: [],
			systemTags: AdoptedProbes.dProbeFieldToProbeField.systemTags.format(probe.tags),
			status: probe.status,
			isIPv4Supported: probe.isIPv4Supported,
			isIPv6Supported: probe.isIPv6Supported,
			version: probe.version,
			nodeVersion: probe.nodeVersion,
			hardwareDevice: probe.hardwareDevice,
			hardwareDeviceFirmware: probe.hardwareDeviceFirmware,
			city: probe.location.city,
			state: probe.location.state,
			stateName: probe.location.state ? AdoptedProbes.dProbeFieldToProbeField.stateName.format(probe.location.state) : null,
			country: probe.location.country,
			countryName: AdoptedProbes.dProbeFieldToProbeField.countryName.format(probe.location.country),
			continent: probe.location.continent,
			continentName: AdoptedProbes.dProbeFieldToProbeField.continentName.format(probe.location.continent),
			region: probe.location.region,
			latitude: probe.location.latitude,
			longitude: probe.location.longitude,
			asn: probe.location.asn,
			network: probe.location.network,
			allowedCountries: probe.location.allowedCountries,
			originalLocation: null,
			customLocation: null,
			localAdoptionServer: probe.localAdoptionServer || null,
		};
	}
}
