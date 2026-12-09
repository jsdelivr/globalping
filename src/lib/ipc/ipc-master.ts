import cluster, { type Worker } from 'node:cluster';
import { scopedLogger } from '../logger.js';
import type { RequestInfo } from '@coraza/core';
import { creditsMaster } from '../credits-master.js';
import { checkRequestInWaf } from '../../measurement/schema/http-request-waf.js';

export type IpcRequest = { id: number; type: 'req'; target: string; method: string; args: unknown[] };
export type IpcResponse = { id: number; type: 'res'; target: string; result?: unknown; error?: string };

const logger = scopedLogger('ipc');

export const getHandler = (target: string, method: string): (...args: unknown[]) => Promise<unknown> => {
	if (target === 'credits' && method === 'consume') {
		return (accountId, credits) => creditsMaster!.consume(accountId as string, credits as number);
	}

	if (target === 'credits' && method === 'getRemainingCredits') {
		return accountId => creditsMaster!.getRemainingCredits(accountId as string);
	}

	if (target === 'waf' && method === 'check') {
		return request => checkRequestInWaf(request as RequestInfo);
	}

	throw new Error(`Unknown method "${method}" for target "${target}".`);
};

const handleMessage = async (worker: Worker, message: IpcRequest): Promise<void> => {
	if (!message || message.type !== 'req') {
		return;
	}

	const { target, id, method, args } = message;

	const onError = (error: Error | null) => {
		if (error) {
			logger.error(`Failed to send the IPC response for "${target}.${method}".`, error);
		}
	};

	try {
		const handler = getHandler(target, method);
		const result = await handler(...args);

		if (!worker.isConnected()) { return; }

		worker.send({ type: 'res', target, id, result }, onError);
	} catch (error) {
		logger.error(`IPC request "${target}.${method}" failed.`, error);
		worker.send({ type: 'res', target, id, error: (error as Error).message }, onError);
	}
};

export const initIPC = (): void => {
	if (!cluster.isPrimary) {
		throw new Error('`initIPC` called on non-primary process.');
	}

	cluster.on('message', (worker: Worker, message: IpcRequest) => {
		void handleMessage(worker, message);
	});
};
