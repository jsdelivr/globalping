import { readFile } from 'node:fs/promises';
import { IPRangeList } from 'ip-range-list';
import { fromProjectRoot } from './paths.js';
import { downloadDataFile, writeDataFile } from './data-file.js';
import * as scheduler from './scheduler.js';

type Source = {
	url: string;
	file: string;
};

let blockedIpRanges = new IPRangeList();

export const sources: Record<'appleRelay', Source> = {
	appleRelay: {
		url: 'https://download.jsdelivr.com/APPLE_RELAY_IP_RANGES.csv',
		file: 'data/APPLE_RELAY_IP_RANGES.csv',
	},
};

const parseAppleRelayList = async (csv: string) => {
	const next = new IPRangeList();
	// Split on a string: with --experimental-loader, V8 runs regex splits on a slow path that leaves hundreds of MB in the native heap.
	const rows = csv.trim().split('\n');

	await scheduler.forEach(rows, (line) => {
		const [ cidr ] = line.split(',', 1);

		if (!cidr || /\/0+$/.test(cidr) || !/^(?:[^,]*,){4}[^,]*$/.test(line)) {
			throw new Error('Invalid Apple Private Relay IP range row');
		}

		next.addSubnet(cidr);
	});

	return next;
};

export const populateMemList = async (): Promise<void> => {
	blockedIpRanges = await parseAppleRelayList(await readFile(fromProjectRoot(sources.appleRelay.file), 'utf8'));
};

export const updateBlockedIpRangesFiles = async (): Promise<boolean> => {
	const source = sources.appleRelay;
	const csv = (await downloadDataFile(source.url)).toString();
	await parseAppleRelayList(csv);
	return writeDataFile(fromProjectRoot(source.file), csv);
};

export const isIpBlocked = (ip: string) => blockedIpRanges.contains(ip);
