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

export type ProbeTestRunsCursor = Pick<ProbeTestRun, 'timestamp' | 'measurementId'>;

export type ProbeTestRunsFilters = {
	before?: ProbeTestRunsCursor | undefined;
	outcomes?: ProbeTestOutcome[] | undefined;
	types?: RequestType[] | undefined;
};

type ProbeTestRunsReadResult = {
	runs: Omit<ProbeTestRun, 'probeUuid'>[];
	hasOlder: boolean;
};

const TABLE = 'probe_test_run';
const READ_LIMIT = 100;

export class ProbeTestRunsStorage {
	constructor (private readonly sql: Knex) {}

	async writeRuns (runs: ProbeTestRun[]): Promise<void> {
		for (const chunk of _.chunk(runs, 1000)) {
			await this.sql(TABLE).insert(chunk).onConflict([ 'probeUuid', 'timestamp', 'measurementId' ]).ignore();
		}
	}

	async readRuns (probeUuid: string, { before, outcomes, types }: ProbeTestRunsFilters): Promise<ProbeTestRunsReadResult> {
		const query = this.sql<ProbeTestRun>(TABLE)
			.where('probeUuid', probeUuid)
			.whereRaw(`"timestamp" >= now() - interval '3 days'`);

		if (outcomes) {
			void query.whereIn('outcome', outcomes);
		}

		if (types) {
			void query.whereIn('testType', types);
		}

		// Several runs of a probe can share a millisecond, but a probe runs at most one test of a measurement, so the measurement id completes the order.
		if (before) {
			void query.whereRaw('("timestamp", "measurementId") < (?, ?)', [ before.timestamp, before.measurementId ]);
		}

		// fetch one extra run to detect older history
		const runs = await query
			.select('timestamp', 'measurementId', 'testId', 'testType', 'outcome')
			.orderBy([{ column: 'timestamp', order: 'desc' }, { column: 'measurementId', order: 'desc' }])
			.limit(READ_LIMIT + 1);

		return {
			runs: runs.slice(0, READ_LIMIT),
			hasOlder: runs.length > READ_LIMIT,
		};
	}
}

let probeTestRunsStorage: ProbeTestRunsStorage;

export const getProbeTestRunsStorage = () => {
	if (!probeTestRunsStorage) {
		probeTestRunsStorage = new ProbeTestRunsStorage(timeSeriesClient);
	}

	return probeTestRunsStorage;
};
