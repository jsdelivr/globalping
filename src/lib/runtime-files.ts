import cluster, { type Worker } from 'node:cluster';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import { populateMemList as loadIpList, populateNightwatchList, queryCloudflareRanges, updateList as updateIpList, updateNightwatchList } from './malware/ip.js';
import { populateMemList as loadDomainList, updateList as updateDomainList } from './malware/domain.js';
import { populateMemList as loadCloudRanges, updateIpRangeFiles } from './cloud-ip-ranges.js';
import { populateMemList as loadBlockedRanges, updateBlockedIpRangesFiles } from './blocked-ip-ranges.js';
import { scopedLogger } from './logger.js';

const logger = scopedLogger('runtime-files');
const refreshInterval = 60 * 60 * 1000;

const loaders = {
	ip: loadIpList,
	nightwatch: populateNightwatchList,
	domain: loadDomainList,
	cloud: loadCloudRanges,
	relay: loadBlockedRanges,
};

type Dataset = keyof typeof loaders;
type FileUpdate = { type: 'runtime-file'; dataset: Dataset; version: number };

const notifyWorker = (worker: Worker, dataset: Dataset, version: number) => {
	if (!worker.isConnected()) {
		return;
	}

	const message: FileUpdate = { type: 'runtime-file', dataset, version };
	worker.send(message, (error) => {
		if (error) {
			logger.error(`Failed to notify worker about refreshed ${dataset} data`, error);
		}
	});
};

export const startRuntimeFileRefresh = () => {
	const published = new Map<Dataset, number>();

	// The worker registers its listener before it starts listening.
	cluster.on('listening', (worker) => {
		for (const [ dataset, version ] of published) {
			notifyWorker(worker, dataset, version);
		}
	});

	const update = async (dataset: Dataset, download: Promise<boolean>) => {
		try {
			if (await download) {
				published.set(dataset, (published.get(dataset) ?? 0) + 1);
			}
		} catch (error) {
			logger.error(`Failed to refresh ${dataset} data`, error);
		}

		const version = published.get(dataset);

		if (!version) {
			return;
		}

		// Workers that could not read this version get another chance on the next cycle.
		for (const worker of Object.values(cluster.workers ?? {})) {
			if (worker) {
				notifyWorker(worker, dataset, version);
			}
		}
	};

	const refresh = () => {
		const cloudflare = queryCloudflareRanges();

		Promise.all([
			update('ip', updateIpList(cloudflare)),
			update('nightwatch', updateNightwatchList(cloudflare)),
			update('domain', updateDomainList()),
			update('cloud', updateIpRangeFiles()),
			update('relay', updateBlockedIpRangesFiles()),
		]).finally(scheduleRefresh).catch(error => logger.error('Failed to finish runtime file refresh', error));
	};

	const scheduleRefresh = () => {
		setTimeout(refresh, refreshInterval).unref();
	};

	scheduleRefresh();
};

export const watchRuntimeFileRefresh = () => {
	const loaded = new Map<Dataset, number>();
	let reload = Promise.resolve();
	const handle = (message: FileUpdate) => {
		if (!message || message.type !== 'runtime-file' || !Object.hasOwn(loaders, message.dataset)) {
			return;
		}

		const { dataset, version } = message;
		reload = reload.then(async () => {
			if (loaded.get(dataset) !== version) {
				await loaders[dataset]();
				loaded.set(dataset, version);
			}
		}).catch((error) => {
			logger.error(`Failed to reload ${dataset} data`, error);
		});
	};

	process.on('message', handle);
	return () => process.off('message', handle);
};
