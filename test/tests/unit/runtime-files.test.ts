import { EventEmitter } from 'node:events';
import process from 'node:process';
import { setImmediate } from 'node:timers/promises';
import { expect } from 'chai';
import * as sinon from 'sinon';
import * as td from 'testdouble';

describe('runtime file refresh', () => {
	const sandbox = sinon.createSandbox();
	const send = sandbox.stub();
	const worker = { isConnected: () => true, send };
	const cluster = Object.assign(new EventEmitter(), { workers: { 1: worker } });
	const unref = sandbox.stub();
	const schedule = sandbox.stub().returns({ unref });
	const otherUpdate = sandbox.stub().resolves(false);
	const otherLoad = sandbox.stub().resolves();
	const updateDomain = sandbox.stub();
	const loadDomain = sandbox.stub();
	const queryCloudflareRanges = sandbox.stub().resolves();
	let refresh: typeof import('../../../src/lib/runtime-files.js');

	before(async () => {
		await td.replaceEsm('node:cluster', null, cluster);
		await td.replaceEsm('node:timers', { setTimeout: schedule });

		await td.replaceEsm('../../../src/lib/malware/ip.ts', {
			populateMemList: otherLoad,
			populateNightwatchList: otherLoad,
			queryCloudflareRanges,
			updateList: otherUpdate,
			updateNightwatchList: otherUpdate,
		});

		await td.replaceEsm('../../../src/lib/malware/domain.ts', { populateMemList: loadDomain, updateList: updateDomain });
		await td.replaceEsm('../../../src/lib/cloud-ip-ranges.ts', { populateMemList: otherLoad, updateIpRangeFiles: otherUpdate });
		await td.replaceEsm('../../../src/lib/blocked-ip-ranges.ts', { populateMemList: otherLoad, updateBlockedIpRangesFiles: otherUpdate });
		refresh = await import('../../../src/lib/runtime-files.js');
	});

	after(() => {
		td.reset();
		sandbox.restore();
	});

	it('should wait an hour and publish only successful refreshes', async () => {
		const hour = 60 * 60 * 1000;
		updateDomain.onFirstCall().rejects(new Error('Unavailable'));
		updateDomain.onSecondCall().resolves(true);
		updateDomain.onThirdCall().rejects(new Error('Unavailable'));

		refresh.startRuntimeFileRefresh();
		expect(queryCloudflareRanges.called).to.be.false;
		expect(updateDomain.called || otherUpdate.called).to.be.false;
		expect(schedule.firstCall.args[1]).to.equal(hour);
		expect(unref.calledOnce).to.be.true;

		schedule.lastCall.args[0]();
		await setImmediate();
		expect(send.called).to.be.false;
		expect(schedule.secondCall.args[1]).to.equal(hour);
		expect(unref.calledTwice).to.be.true;

		schedule.lastCall.args[0]();
		await setImmediate();
		expect(send.firstCall.args[0]).to.deep.equal({ type: 'runtime-file', dataset: 'domain', version: 1 });

		schedule.lastCall.args[0]();
		await setImmediate();
		expect(send.secondCall.args[0]).to.deep.equal({ type: 'runtime-file', dataset: 'domain', version: 1 });

		const sendToNewWorker = sandbox.stub();
		cluster.emit('listening', { isConnected: () => true, send: sendToNewWorker });
		expect(sendToNewWorker.firstCall.args[0]).to.deep.equal({ type: 'runtime-file', dataset: 'domain', version: 1 });
	});

	it('should retry a failed reload, deduplicate a successful one, and stop watching', async () => {
		loadDomain.onFirstCall().rejects(new Error('Missing snapshot'));
		loadDomain.resolves();
		const message = { type: 'runtime-file', dataset: 'domain', version: 1 };
		const stopWatching = refresh.watchRuntimeFileRefresh();

		try {
			process.emit('message', message, undefined);
			process.emit('message', message, undefined);
			process.emit('message', message, undefined);
			await setImmediate();
			expect(loadDomain.callCount).to.equal(2);
		} finally {
			stopWatching();
		}

		process.emit('message', { ...message, version: 2 }, undefined);
		await setImmediate();
		expect(loadDomain.callCount).to.equal(2);
	});
});
