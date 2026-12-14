import _ from 'lodash';
import type { Knex } from 'knex';
import { timeSeriesClient } from '../lib/sql/client.js';
import type { RequestType } from '../measurement/types.js';

export const PROBE_TEST_OUTCOMES = [ 'finished', 'failedTarget', 'failedResolver', 'failedInternal', 'timedOut' ] as const;

export type ProbeTestOutcome = typeof PROBE_TEST_OUTCOMES[number];

export type ProbeTestRun = {
	probeUuid: string;
	timestamp: Date;
	measurementId: string;
	testId: number;
	testType: RequestType;
	outcome: ProbeTestOutcome;
};

const TABLE = 'probe_test_run';

export class ProbeTestRunsStorage {
	constructor (private readonly sql: Knex) {}

	async writeRuns (runs: ProbeTestRun[]): Promise<void> {
		for (const chunk of _.chunk(runs, 1000)) {
			await this.sql(TABLE).insert(chunk).onConflict([ 'probeUuid', 'timestamp', 'measurementId' ]).ignore();
		}
	}
}

let probeTestRunsStorage: ProbeTestRunsStorage;

export const getProbeTestRunsStorage = () => {
	if (!probeTestRunsStorage) {
		probeTestRunsStorage = new ProbeTestRunsStorage(timeSeriesClient);
	}

	return probeTestRunsStorage;
};
