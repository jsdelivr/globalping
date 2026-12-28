import _ from 'lodash';
import { scopedLogger } from '../lib/logger.js';
import { metricsAgent } from '../lib/metrics.js';
import { getProbeTestRunsStorage, type ProbeTestRun, type ProbeTestRunsStorage } from './test-runs-storage.js';

const logger = scopedLogger('probe-test-runs');

const FLUSH_INTERVAL = 2000;
const MAX_BUFFERED_RUNS = 10_000;
const ERROR_LOG_INTERVAL = 60 * 1000;

export class ProbeTestRuns {
	private buffer: ProbeTestRun[] = [];
	private readonly logError = _.throttle((error: unknown) => logger.error('Failed to persist probe test runs.', error), ERROR_LOG_INTERVAL, { trailing: false });

	constructor (private readonly storage: ProbeTestRunsStorage) {}

	record (runs: ProbeTestRun[]): void {
		for (const run of runs) {
			this.buffer.push(run);
		}

		this.dropOldestRuns();
	}

	// A failed write returns its runs to the buffer for the next flush.
	async flush (): Promise<void> {
		const runs = this.buffer.splice(0);

		try {
			await this.storage.writeRuns(runs);
		} catch (error) {
			this.buffer = runs.concat(this.buffer);
			this.dropOldestRuns();
			throw error;
		}
	}

	scheduleFlush () {
		setTimeout(() => {
			this.flush()
				.finally(() => this.scheduleFlush())
				.catch((error) => {
					metricsAgent.recordProbeTestRunsError();
					this.logError(error);
				});
		}, FLUSH_INTERVAL).unref();
	}

	private dropOldestRuns () {
		if (this.buffer.length > MAX_BUFFERED_RUNS) {
			this.buffer.splice(0, this.buffer.length - MAX_BUFFERED_RUNS);
		}
	}
}

let probeTestRuns: ProbeTestRuns;

export const getProbeTestRuns = () => {
	if (!probeTestRuns) {
		probeTestRuns = new ProbeTestRuns(getProbeTestRunsStorage());
	}

	return probeTestRuns;
};
