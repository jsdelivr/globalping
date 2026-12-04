import { readFile } from 'node:fs/promises';
import _ from 'lodash';
import ipaddr from 'ipaddr.js';
import { mergeCidr } from 'cidr-tools';
import { fromProjectRoot } from './paths.js';
import { downloadDataFile, writeDataFile } from './data-file.js';
import * as scheduler from './scheduler.js';

type ParsedIpRange = [ipaddr.IPv4 | ipaddr.IPv6, number];

type Source = {
	url: string;
	file: string;
};

// Cluster ranges by the first octet (IPv4) and the first hextet/segment (IPv6)
// IPv4 buckets: 0-255; IPv6 buckets: 0-65535 (created on demand)
// Assumes all IPv4 ranges are at least /8 and all IPv6 ranges are at least /16
const emptyRanges = () => ({
	ipV4: new Map<number, Map<ParsedIpRange, string[]>>(),
	ipV6: new Map<number, Map<ParsedIpRange, string[]>>(),
});

type CloudRanges = ReturnType<typeof emptyRanges>;
type Provider = 'gcp' | 'aws' | 'azure' | 'oci';
type CloudFiles = Record<Provider, string>;

const cloudRangesPath = fromProjectRoot('data', 'CLOUD_IP_RANGES.json');
let ranges = emptyRanges();

export const sources: Record<Provider, Source> = {
	gcp: {
		url: 'https://download.jsdelivr.com/GCP_IP_RANGES.json',
		file: 'data/GCP_IP_RANGES.json',
	},
	aws: {
		url: 'https://download.jsdelivr.com/AWS_IP_RANGES.json',
		file: 'data/AWS_IP_RANGES.json',
	},
	azure: {
		url: 'https://download.jsdelivr.com/AZURE_IP_RANGES.json',
		file: 'data/AZURE_IP_RANGES.json',
	},
	oci: {
		url: 'https://download.jsdelivr.com/OCI_IP_RANGES.json',
		file: 'data/OCI_IP_RANGES.json',
	},
};

const addIpv4Range = (ipV4Ranges: CloudRanges['ipV4'], cidr: string, tags: string[]) => {
	const parsed = ipaddr.parseCIDR(cidr);
	const firstOctet = (parsed[0] as ipaddr.IPv4).octets[0]!;

	if (!ipV4Ranges.has(firstOctet)) {
		ipV4Ranges.set(firstOctet, new Map());
	}

	ipV4Ranges.get(firstOctet)!.set(parsed, tags);
};

const addIpv6Range = (ipV6Ranges: CloudRanges['ipV6'], cidr: string, tags: string[]) => {
	const parsed = ipaddr.parseCIDR(cidr);
	const firstSeg = (parsed[0] as ipaddr.IPv6).parts[0]!;

	if (!ipV6Ranges.has(firstSeg)) {
		ipV6Ranges.set(firstSeg, new Map());
	}

	ipV6Ranges.get(firstSeg)!.set(parsed, tags);
};

const populateGcpList = async (next: CloudRanges, json: string) => {
	const data = JSON.parse(json) as {
		prefixes: Array<{
			ipv4Prefix: string;
			ipv6Prefix: string;
			scope: string;
		}>;
	};

	if (!data.prefixes.length || data.prefixes.some(prefix => typeof prefix.scope !== 'string' || !prefix.scope || !(prefix.ipv4Prefix || prefix.ipv6Prefix))) {
		throw new Error('Invalid GCP IP ranges');
	}

	const byRegionV4 = _.groupBy(data.prefixes.filter(prefix => prefix.ipv4Prefix), 'scope');
	const byRegionV6 = _.groupBy(data.prefixes.filter(prefix => prefix.ipv6Prefix), 'scope');

	for (const [ region, entries ] of Object.entries(byRegionV4)) {
		await scheduler.run(() => {
			for (const cidr of mergeCidr(entries.map(entry => entry.ipv4Prefix))) {
				addIpv4Range(next.ipV4, cidr, [ `gcp-${region}`, `gcp` ]);
			}
		});
	}

	for (const [ region, entries ] of Object.entries(byRegionV6)) {
		await scheduler.run(() => {
			for (const cidr of mergeCidr(entries.map(entry => entry.ipv6Prefix))) {
				addIpv6Range(next.ipV6, cidr, [ `gcp-${region}`, `gcp` ]);
			}
		});
	}
};

const populateAwsList = async (next: CloudRanges, json: string) => {
	const data = JSON.parse(json) as {
		prefixes: Array<{
			ip_prefix: string;
			region: string;
		}>;
		ipv6_prefixes: Array<{
			ipv6_prefix: string;
			region: string;
		}>;
	};

	if (!data.prefixes.length || !data.ipv6_prefixes.length
		|| data.prefixes.some(prefix => typeof prefix.region !== 'string' || !prefix.region || !prefix.ip_prefix)
		|| data.ipv6_prefixes.some(prefix => typeof prefix.region !== 'string' || !prefix.region || !prefix.ipv6_prefix)) {
		throw new Error('Invalid AWS IP ranges');
	}

	const byRegionV4 = _.groupBy(data.prefixes, 'region');
	const byRegionV6 = _.groupBy(data.ipv6_prefixes, 'region');

	for (const [ region, entries ] of Object.entries(byRegionV4)) {
		await scheduler.run(() => {
			for (const cidr of mergeCidr(entries.map(entry => entry.ip_prefix))) {
				addIpv4Range(next.ipV4, cidr, [ `aws-${region}`, `aws` ]);
			}
		});
	}

	for (const [ region, entries ] of Object.entries(byRegionV6)) {
		await scheduler.run(() => {
			for (const cidr of mergeCidr(entries.map(entry => entry.ipv6_prefix))) {
				addIpv6Range(next.ipV6, cidr, [ `aws-${region}`, `aws` ]);
			}
		});
	}
};

const populateAzureList = async (next: CloudRanges, json: string) => {
	const data = JSON.parse(json) as {
		values: Array<{
			properties: {
				region: string;
				addressPrefixes: string[];
			};
		}>;
	};

	if (data.values.some(({ properties }) => typeof properties?.region !== 'string' || !Array.isArray(properties.addressPrefixes))
		|| !data.values.some(({ properties }) => properties.region && properties.addressPrefixes.length)) {
		throw new Error('Invalid Azure IP ranges');
	}

	const byRegion = _.groupBy(data.values.filter(entry => entry.properties.region), 'properties.region');

	for (const [ region, entries ] of Object.entries(byRegion)) {
		await scheduler.run(() => {
			const v4: string[] = [];
			const v6: string[] = [];

			for (const entry of entries) {
				for (const addressPrefix of entry.properties.addressPrefixes) {
					if (ipaddr.parseCIDR(addressPrefix)[0].kind() === 'ipv4') {
						v4.push(addressPrefix);
					} else {
						v6.push(addressPrefix);
					}
				}
			}

			for (const prefix of mergeCidr(v4)) {
				addIpv4Range(next.ipV4, prefix, [ `azure-${region}`, `azure` ]);
			}

			for (const prefix of mergeCidr(v6)) {
				addIpv6Range(next.ipV6, prefix, [ `azure-${region}`, `azure` ]);
			}
		});
	}
};

const populateOracleList = async (next: CloudRanges, json: string) => {
	const data = JSON.parse(json) as {
		regions: Array<{
			region: string;
			cidrs: Array<{
				cidr: string;
			}>;
		}>;
	};

	if (data.regions.some(region => typeof region.region !== 'string' || !region.region || !Array.isArray(region.cidrs))
		|| !data.regions.some(region => region.cidrs.length)) {
		throw new Error('Invalid OCI IP ranges');
	}

	for (const { region, cidrs } of data.regions) {
		await scheduler.run(() => {
			const v4: string[] = [];
			const v6: string[] = [];

			for (const { cidr } of cidrs) {
				if (ipaddr.parseCIDR(cidr)[0].kind() === 'ipv4') {
					v4.push(cidr);
				} else {
					v6.push(cidr);
				}
			}

			for (const prefix of mergeCidr(v4)) {
				addIpv4Range(next.ipV4, prefix, [ `oci-${region}`, `oci` ]);
			}

			for (const prefix of mergeCidr(v6)) {
				addIpv6Range(next.ipV6, prefix, [ `oci-${region}`, `oci` ]);
			}
		});
	}
};

const parseCloudRanges = async (files: CloudFiles) => {
	const next = emptyRanges();
	await populateGcpList(next, files.gcp);
	await populateAwsList(next, files.aws);
	await populateAzureList(next, files.azure);
	await populateOracleList(next, files.oci);
	return next;
};

export const populateMemList = async (): Promise<void> => {
	const files = await readFile(cloudRangesPath, 'utf8').then(
		snapshot => JSON.parse(snapshot) as CloudFiles,
		async (error: NodeJS.ErrnoException) => {
			if (error.code !== 'ENOENT') {
				throw error;
			}

			const entries = await Promise.all(Object.entries(sources).map(async ([ provider, source ]) => [ provider, await readFile(fromProjectRoot(source.file), 'utf8') ] as const));
			return Object.fromEntries(entries) as CloudFiles;
		},
	);

	ranges = await parseCloudRanges(files);
};

export const updateIpRangeFiles = async (): Promise<boolean> => {
	const entries = await Promise.all(Object.entries(sources).map(async ([ provider, source ]) => [ provider, (await downloadDataFile(source.url)).toString() ] as const));
	const files = Object.fromEntries(entries) as CloudFiles;

	await parseCloudRanges(files);
	return writeDataFile(cloudRangesPath, JSON.stringify(files));
};

export const getCloudTags = (ip: string) => {
	const parsedIp = ipaddr.process(ip);

	if (parsedIp.kind() === 'ipv4') {
		const firstOctet = (parsedIp as ipaddr.IPv4).octets[0]!;
		const bucket = ranges.ipV4.get(firstOctet);

		if (bucket) {
			for (const [ ipRange, tags ] of bucket) {
				if (parsedIp.match(ipRange)) {
					return tags;
				}
			}
		}
	} else if (parsedIp.kind() === 'ipv6') {
		const firstSeg = (parsedIp as ipaddr.IPv6).parts[0]!;
		const bucket = ranges.ipV6.get(firstSeg);

		if (bucket) {
			for (const [ ipRange, tags ] of bucket) {
				if (parsedIp.match(ipRange)) {
					return tags;
				}
			}
		}
	}

	return [];
};
