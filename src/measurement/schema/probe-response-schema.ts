import Joi from 'joi';
import { isIP } from 'node:net';
import { DnsRegularResult, DnsTraceResult, HttpResult, MeasurementProgressMessage, MeasurementResultMessage, MtrResult, PingResult, TestResult, TracerouteResult } from '../types.js';

const resolvedAddressSchema = Joi.string().max(1024).allow(null).custom((address: string, helpers) => {
	// Node rejects leading zeros in IPv4 octets, which Joi's IP rule accepts.
	if (!address.includes('%') && isIP(address)) {
		return address;
	}

	return helpers.message({ custom: '{{#label}} must be a valid IP address' });
});

const failureSourceSchema = Joi.when('status', {
	is: 'failed',
	then: Joi.string().valid('target', 'resolver', 'internal'),
	otherwise: Joi.forbidden(),
});

export const progressSchema = Joi.object<MeasurementProgressMessage>({
	testId: Joi.string().max(1024).required(),
	measurementId: Joi.string().max(1024).required(),
	overwrite: Joi.boolean(),
	result: Joi.object({
		rawOutput: Joi.string().max(20200).allow('', null).required(),
		rawHeaders: Joi.string().max(10100).allow('', null),
		rawBody: Joi.string().max(10100).allow('', null),
	}).required(),
}).options({ convert: false });

export const pingResultSchema = Joi.object<PingResult>({
	status: Joi.string().valid('finished', 'failed').required(),
	failureSource: failureSourceSchema,
	rawOutput: Joi.string().max(10000).allow('').required(),
	resolvedAddress: resolvedAddressSchema,
	resolvedHostname: Joi.string().max(1024).allow(null),
	timings: Joi.array().max(1024).items(Joi.object({
		rtt: Joi.number().min(0).required(),
		ttl: Joi.number().integer().min(0),
	})),
	stats: Joi.object({
		min: Joi.number().min(0).allow(null).required(),
		max: Joi.number().min(0).allow(null).required(),
		avg: Joi.number().min(0).allow(null).required(),
		total: Joi.number().integer().min(0).allow(null).required(),
		loss: Joi.number().min(0).max(100).allow(null).required(),
		rcv: Joi.number().integer().min(0).allow(null).required(),
		drop: Joi.number().integer().min(0).allow(null).required(),
	}),
}).options({ convert: false });

export const tracerouteResultSchema = Joi.object<TracerouteResult>({
	status: Joi.string().valid('finished', 'failed').required(),
	failureSource: failureSourceSchema,
	rawOutput: Joi.string().max(10000).allow('').required(),
	resolvedAddress: resolvedAddressSchema,
	resolvedHostname: Joi.string().max(1024).allow(null),
	hops: Joi.array().max(1024).items(Joi.object({
		resolvedAddress: resolvedAddressSchema.required(),
		resolvedHostname: Joi.string().max(1024).allow(null).required(),
		timings: Joi.array().max(1024).items(Joi.object({
			rtt: Joi.number().min(0).required(),
		})).required(),
	})),
}).options({ convert: false });

export const dnsResultSchema = Joi.alternatives([
	Joi.object<TestResult & DnsRegularResult>({
		status: Joi.string().valid('finished', 'failed').required(),
		failureSource: failureSourceSchema,
		rawOutput: Joi.string().max(20000).allow('').required(),
		statusCodeName: Joi.string().max(1024).allow(null),
		statusCode: Joi.number().integer().min(0).allow(null),
		resolver: Joi.string().max(1024).allow(null),
		timings: Joi.object({
			total: Joi.number().min(0).required(),
		}),
		answers: Joi.array().max(1024).items(Joi.alternatives([
			Joi.object({
				name: Joi.string().max(1024).required(),
				type: Joi.string().max(1024).required(),
				ttl: Joi.number().integer().min(0).required(),
				class: Joi.string().max(1024).required(),
				value: Joi.string().max(1024).required(),
			}),
			Joi.object({}),
		])),
	}),
	Joi.object<TestResult & DnsTraceResult>({
		status: Joi.string().valid('finished', 'failed').required(),
		failureSource: failureSourceSchema,
		rawOutput: Joi.string().max(20000).allow('').required(),
		hops: Joi.array().max(1024).items(Joi.object({
			statusCodeName: Joi.string().max(1024).allow(null),
			statusCode: Joi.number().integer().min(0).allow(null),
			resolver: Joi.string().max(1024).allow(null).required(),
			timings: Joi.object({
				total: Joi.number().min(0).required(),
			}).required(),
			answers: Joi.array().max(1024).items(Joi.alternatives([
				Joi.object({
					name: Joi.string().max(1024).required(),
					type: Joi.string().max(1024).required(),
					ttl: Joi.number().integer().min(0).required(),
					class: Joi.string().max(1024).required(),
					value: Joi.string().max(1024).required(),
				}),
				Joi.object({}),
			])).required(),
		})),
	}),
]).options({ convert: false });

export const mtrResultSchema = Joi.object<MtrResult>({
	status: Joi.string().valid('finished', 'failed').required(),
	failureSource: failureSourceSchema,
	rawOutput: Joi.string().max(10000).allow('').required(),
	resolvedAddress: resolvedAddressSchema,
	resolvedHostname: Joi.string().max(1024).allow(null),
	hops: Joi.array().max(1024).items(Joi.object({
		asn: Joi.array().max(1024).items(Joi.number().integer().min(0)).required(),
		resolvedAddress: resolvedAddressSchema.required(),
		resolvedHostname: Joi.string().max(1024).allow(null).required(),
		stats: Joi.object({
			min: Joi.number().min(0).allow(null).required(),
			max: Joi.number().min(0).allow(null).required(),
			avg: Joi.number().min(0).allow(null).required(),
			stDev: Joi.number().min(0).allow(null).required(),
			jMin: Joi.number().min(0).allow(null).required(),
			jMax: Joi.number().min(0).allow(null).required(),
			jAvg: Joi.number().min(0).allow(null).required(),
			total: Joi.number().integer().min(0).required(),
			loss: Joi.number().min(0).max(100).required(),
			rcv: Joi.number().integer().min(0).required(),
			drop: Joi.number().integer().min(0).required(),
		}).required(),
		timings: Joi.array().max(1024).items(Joi.object({
			rtt: Joi.number().min(0),
		})).required(),
	})),
}).options({ convert: false });

export const httpResultSchema = Joi.object<HttpResult>({
	status: Joi.string().valid('finished', 'failed').required(),
	failureSource: failureSourceSchema,
	rawOutput: Joi.string().max(20200).allow('').required(),
	rawHeaders: Joi.string().max(10100).allow('', null),
	rawBody: Joi.string().max(10100).allow('', null),
	resolvedAddress: resolvedAddressSchema,
	headers: Joi.object().max(1024).pattern(Joi.string().max(1024), Joi.alternatives([
		Joi.string().max(10000).allow(''),
		Joi.array().max(1024).items(Joi.string().max(10000).allow('')),
	])),
	truncated: Joi.boolean(),
	statusCode: Joi.number().integer().min(0).allow(null),
	statusCodeName: Joi.string().max(1024).allow('', null),
	timings: Joi.object().max(1024).pattern(Joi.string().max(1024), Joi.number().integer().min(0).allow(null)).when('status', {
		is: 'finished',
		then: Joi.object({ download: Joi.number().integer().min(0) }),
	}),
	tls: Joi.object({
		authorized: Joi.boolean().required(),
		protocol: Joi.string().max(1024).allow(null).required(),
		cipherName: Joi.string().max(1024).required(),
		createdAt: Joi.string().max(1024).allow(null).required(),
		expiresAt: Joi.string().max(1024).allow(null).required(),
		error: Joi.string().max(1024),
		subject: Joi.object({
			CN: Joi.string().max(20000),
			alt: Joi.string().max(20000),
		}).required(),
		issuer: Joi.object({
			C: Joi.string().max(20000),
			O: Joi.string().max(20000),
			CN: Joi.string().max(20000),
		}).required(),
		keyType: Joi.string().max(1024).valid('RSA', 'EC').allow(null).required(),
		keyBits: Joi.number().integer().min(0).allow(null).required(),
		serialNumber: Joi.string().max(1024).required(),
		fingerprint256: Joi.string().max(1024).required(),
		publicKey: Joi.string().max(10000).allow(null).required(),
	}).allow(null),
}).options({ convert: false });

export const resultSchema = Joi.object<MeasurementResultMessage>({
	testId: Joi.string().max(1024).required(),
	measurementId: Joi.string().max(1024).required(),
	result: Joi.alternatives([
		pingResultSchema,
		tracerouteResultSchema,
		dnsResultSchema,
		mtrResultSchema,
		httpResultSchema,
	]).required(),
}).required();
