export const up = async (db) => {
	await db.schema.createTable('probe_test_run', (table) => {
		table.uuid('probeUuid').notNullable();
		table.timestamp('timestamp', { useTz: true, precision: 3 }).notNullable();
		table.specificType('measurementId', 'text COLLATE "C"').notNullable();
		table.integer('testId').notNullable();
		table.text('testType').notNullable();
		table.text('outcome').notNullable();

		table.check(`"testId" >= 0`);
		table.check(`"testType" IN ('ping', 'traceroute', 'dns', 'http', 'mtr')`);
		table.check(`"outcome" IN ('finished', 'failedTarget', 'failedResolver', 'failedInternal', 'timedOut')`);
	});

	await db.raw(`SELECT create_hypertable('probe_test_run', by_range('timestamp', INTERVAL '1 day'), create_default_indexes => false)`);
	await db.raw(`SELECT add_retention_policy('probe_test_run', INTERVAL '3 days')`);
	await db.raw(`CREATE UNIQUE INDEX probe_test_run_probe_timestamp_measurement_idx ON probe_test_run ("probeUuid", "timestamp" DESC, "measurementId" DESC) INCLUDE ("testId", "testType", "outcome")`);
};

export const down = () => {};
