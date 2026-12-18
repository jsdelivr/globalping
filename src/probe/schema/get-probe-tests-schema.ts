import Joi from 'joi';
import { PROBE_TEST_OUTCOMES, type ProbeTestRunsCursor, type ProbeTestRunsFilters } from '../test-runs-storage.js';
import { PROBE_TEST_TYPES } from '../test-stats-storage.js';

// <epochMs>_<measurementId> or <epochMs>, only as formatCursor writes it
const CURSOR_PATTERN = /^[1-9]\d{12}(?:_[0-9A-Za-z]{1,32})?$/;

export const formatCursor = ({ timestamp, measurementId }: ProbeTestRunsCursor) => measurementId ? `${timestamp.getTime()}_${measurementId}` : `${timestamp.getTime()}`;

const cursorSchema = Joi.string().pattern(CURSOR_PATTERN).custom((value: string): ProbeTestRunsCursor => {
	const [ timestamp, measurementId = '' ] = value.split('_') as [ string, string? ];

	return { timestamp: new Date(Number(timestamp)), measurementId };
});

const listSchema = (allowedValues: readonly string[]) => Joi.string().max(allowedValues.join(',').length).custom((value: string, helpers) => {
	const values = value.split(',');

	if (new Set(values).size !== values.length || values.some(item => !allowedValues.includes(item))) {
		return helpers.error('any.invalid');
	}

	return values;
}).messages({
	'any.invalid': `{{#label}} must be a comma-separated list of unique values from [${allowedValues.join(', ')}]`,
});

export const schema = Joi.object<ProbeTestRunsFilters>({
	after: cursorSchema.optional(),
	before: cursorSchema.optional(),
	outcomes: listSchema(PROBE_TEST_OUTCOMES).optional(),
	types: listSchema(PROBE_TEST_TYPES).optional(),
	search: Joi.string().empty('').max(32).optional(),
}).unknown(false);
