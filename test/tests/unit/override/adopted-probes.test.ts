import { expect } from 'chai';
import * as sinon from 'sinon';
import relativeDayUtc from 'relative-day-utc';
import { ConsoleWriter } from 'h-logger2';
import got from 'got';
import { AdoptedProbes, Row } from '../../../../src/lib/override/adopted-probes.js';
import type { SocketProbe } from '../../../../src/probe/types.js';

describe('AdoptedProbes', () => {
	const defaultAdoption: Row = {
		id: 'p-1',
		name: 'probe-1',
		accountId: 'accountId',
		ip: '1.1.1.1',
		altIps: '[]',
		uuid: '1-1-1-1-1',
		lastSyncDate: new Date(),
		tags: '[{"prefix":"jimaek","value":"dashboardtag"}]',
		systemTags: '["datacenter-network"]',
		status: 'ready',
		isIPv4Supported: 1,
		isIPv6Supported: 1,
		version: '0.26.0',
		nodeVersion: 'v18.17.0',
		hardwareDevice: null,
		hardwareDeviceFirmware: null,
		imageNodeVersion: 'v22.23.5',
		debianVersion: '12.15',
		arch: 'x64',
		country: 'IE',
		countryName: 'Ireland',
		state: null,
		stateName: null,
		city: 'Dublin',
		latitude: 53.33,
		longitude: -6.25,
		asn: 16509,
		network: 'Amazon.com',
		defaultPrefix: 'jsdelivr',
		deprecatedPrefix: null,
		publicProbes: 0,
		adoptionToken: 'adoptionTokenValue',
		extraAdoptionTokens: null,
		allowedCountries: '["IE"]',
		customLocation: null,
		originalLocation: null,
		continent: 'EU',
		continentName: 'Europe',
		region: 'Northern Europe',
		localAdoptionServer: null,
		settings: '{"meteredConnection":false}',
	};

	const defaultConnectedProbe: SocketProbe = {
		ipAddress: '1.1.1.1',
		altIpAddresses: [],
		uuid: '1-1-1-1-1',
		status: 'ready',
		isIPv4Supported: true,
		isIPv6Supported: true,
		version: '0.26.0',
		nodeVersion: 'v18.17.0',
		location: {
			continent: 'EU',
			region: 'Northern Europe',
			country: 'IE',
			state: null,
			city: 'Dublin',
			normalizedCity: 'dublin',
			asn: 16509,
			latitude: 53.33,
			longitude: -6.25,
			network: 'Amazon.com',
			normalizedNetwork: 'amazon.com',
			allowedCountries: [ 'IE' ],
			groupingKey: 'IE-null-dublin-16509',
		},
		isHardware: false,
		hardwareDevice: null,
		hardwareDeviceFirmware: null,
		tags: [{
			type: 'system',
			value: 'datacenter-network',
		}],
		normalizedTags: [{
			type: 'system',
			value: 'datacenter-network',
		}],
		index: [ [], [], [], [], [], [], [], [], [], [], [], [], [], [], [], [] ],
		client: '',
		isProxy: false,
		host: '',
		resolvers: [],
		stats: {
			cpu: {
				load: [],
			},
			jobs: { count: 0 },
		},
		hostInfo: {
			totalMemory: 0,
			totalDiskSize: 0,
			availableDiskSpace: 0,
			imageNodeVersion: 'v22.23.5',
			debianVersion: '12.15',
			arch: 'x64',
		},
		adoptionToken: null,
		settings: { meteredConnection: false },
	};

	const sandbox = sinon.createSandbox();
	const gotPostStub = sandbox.stub(got, 'post');

	const sql = {
		select: sandbox.stub(),
		update: sandbox.stub(),
		delete: sandbox.stub(),
		raw: sandbox.stub(),
		where: sandbox.stub(),
		whereRaw: sandbox.stub(),
		orWhere: sandbox.stub(),
		whereIn: sandbox.stub(),
		whereNotNull: sandbox.stub(),
		leftJoin: sandbox.stub(),
		orderByRaw: sandbox.stub(),
		insert: sandbox.stub(),
		first: sandbox.stub(),
	} as any;
	const sqlStub = sandbox.stub() as any;
	sqlStub.raw = sql.raw;
	const getProbesWithAdminData = sandbox.stub();
	const emitToProbe = sandbox.stub();

	before(() => {
		sandbox.stub(ConsoleWriter.prototype, 'write');
	});

	beforeEach(() => {
		sandbox.reset();
		// The shared fake clock runs ahead of the time this module was loaded, so a load-time date may already be yesterday.
		defaultAdoption.lastSyncDate = new Date();
		gotPostStub.resolves({} as any);
		sql.select.returns(sql);
		sql.update.returns(sql);
		sql.delete.returns(sql);
		sql.raw.returns(sql);
		sql.where.returns(sql);
		sql.whereRaw.returns(sql);
		sql.orWhere.returns(sql);
		sql.whereIn.returns(sql);
		sql.leftJoin.returns(sql);
		sql.orderByRaw.returns(sql);
		sql.first.resolves(undefined);
		sql.select.resolves([ defaultAdoption ]);
		sqlStub.returns(sql);
		getProbesWithAdminData.returns([ defaultConnectedProbe ]);
		process.env['SHOULD_SYNC_ADOPTIONS'] = 'true';
	});

	after(() => {
		sandbox.restore();
		delete process.env['SHOULD_SYNC_ADOPTIONS'];
	});

	it('syncDashboardData method should sync the data', async () => {
		getProbesWithAdminData.returns([{
			...defaultConnectedProbe,
			settings: { meteredConnection: true },
		}]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);

		expect(sqlStub.callCount).to.equal(0);
		expect(sql.select.callCount).to.equal(0);

		await adoptedProbes.syncDashboardData();

		expect(sqlStub.callCount).to.equal(1);
		expect(sqlStub.args[0]).deep.equal([ 'gp_probes' ]);
		expect(sql.select.callCount).to.equal(1);

		expect(emitToProbe.calledOnceWithExactly(
			defaultConnectedProbe.client,
			'api:settings:update',
			{ meteredConnection: false },
		)).to.be.true;
	});

	it('syncDashboardData method should fetch adoption data even without SHOULD_SYNC_ADOPTIONS', async () => {
		delete process.env['SHOULD_SYNC_ADOPTIONS'];
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);

		expect(sqlStub.callCount).to.equal(0);
		expect(sql.select.callCount).to.equal(0);

		await adoptedProbes.syncDashboardData();

		expect(sqlStub.callCount).to.equal(1);
		expect(sqlStub.args[0]).deep.equal([ 'gp_probes' ]);
		expect(sql.select.callCount).to.equal(1);
		expect(sql.where.callCount).to.equal(0);
	});

	it('class should match dProbe to probe by: UUID', async () => {
		sql.select.resolves([
			{ ...defaultAdoption, ip: 'unsyncedIp' },
			{ ...defaultAdoption, id: 'p-2', uuid: 'unsyncedUuid' },
			{ ...defaultAdoption, id: 'p-3', ip: '2.2.2.2', uuid: '2-2-2-2-2', altIps: '[]' },
			{ ...defaultAdoption, id: 'p-4', ip: '3.3.3.3', uuid: '3-3-3-3-3', altIps: '["2.2.2.2"]' },
		]);

		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, altIpAddresses: [ '2.2.2.2' ] }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.update.callCount).to.equal(2);

		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[0]).to.deep.equal([{ ip: '1.1.1.1', altIps: '["2.2.2.2"]' }]);

		expect(sql.where.args[1]).to.deep.equal([{ id: 'p-4' }]);
		expect(sql.update.args[1]).to.deep.equal([{ status: 'offline', altIps: '[]' }]);

		expect(sql.whereIn.args[0]).to.deep.equal([ 'id', [ 'p-2', 'p-3' ] ]);
		expect(sql.delete.callCount).to.equal(1);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should match dProbe to probe by: dProbe IP -> probe IP', async () => {
		sql.select.resolves([
			{ ...defaultAdoption, uuid: 'unsyncedUuid' },
			{ ...defaultAdoption, id: 'p-2', ip: '2.2.2.2', uuid: '2-2-2-2-2', altIps: '[]' },
			{ ...defaultAdoption, id: 'p-3', ip: '3.3.3.3', uuid: '3-3-3-3-3', altIps: '["2.2.2.2"]' },
		]);

		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, altIpAddresses: [ '2.2.2.2' ] }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.update.callCount).to.equal(2);

		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[0]).to.deep.equal([{ uuid: '1-1-1-1-1', altIps: '["2.2.2.2"]' }]);

		expect(sql.where.args[1]).to.deep.equal([{ id: 'p-3' }]);
		expect(sql.update.args[1]).to.deep.equal([{ status: 'offline', altIps: '[]' }]);

		expect(sql.whereIn.args[0]).to.deep.equal([ 'id', [ 'p-2' ] ]);
		expect(sql.delete.callCount).to.equal(1);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should match dProbe to probe by: dProbe IP -> probe alt IP', async () => {
		sql.select.resolves([
			{ ...defaultAdoption, id: 'p-2', ip: '2.2.2.2', uuid: '2-2-2-2-2', altIps: '[]' },
			{ ...defaultAdoption, id: 'p-3', ip: '3.3.3.3', uuid: '3-3-3-3-3', altIps: '["2.2.2.2"]' },
		]);

		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, altIpAddresses: [ '2.2.2.2' ] }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.update.callCount).to.equal(2);

		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-2' }]);
		expect(sql.update.args[0]).to.deep.equal([{ uuid: '1-1-1-1-1', ip: '1.1.1.1', altIps: '["2.2.2.2"]' }]);

		expect(sql.where.args[1]).to.deep.equal([{ id: 'p-3' }]);
		expect(sql.update.args[1]).to.deep.equal([{ status: 'offline', altIps: '[]' }]);
		expect(sql.delete.callCount).to.equal(0);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should match dProbe to probe by: dProbe alt IP -> probe IP', async () => {
		sql.select.resolves([
			{ ...defaultAdoption, ip: '3.3.3.3', uuid: '3-3-3-3-3', altIps: '["1.1.1.1"]' },
		]);

		getProbesWithAdminData.returns([ defaultConnectedProbe ]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(1);
		expect(sql.update.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[0]).to.deep.equal([{ uuid: '1-1-1-1-1', ip: '1.1.1.1', altIps: '[]' }]);
		expect(sql.delete.callCount).to.equal(0);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should match dProbe to probe by: dProbe alt IP -> probe alt IP', async () => {
		sql.select.resolves([
			{ ...defaultAdoption, ip: '3.3.3.3', uuid: '3-3-3-3-3', altIps: '["2.2.2.2"]' },
		]);

		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, altIpAddresses: [ '2.2.2.2' ] }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(1);
		expect(sql.update.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[0]).to.deep.equal([{ uuid: '1-1-1-1-1', ip: '1.1.1.1' }]);
		expect(sql.delete.callCount).to.equal(0);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should prioritize adopted dProbe match over non-adopted', async () => {
		sql.select.resolves([
			{ ...defaultAdoption, id: 'p-1', uuid: '1-1-1-1-1', ip: '1.1.1.1', accountId: 'accountId', status: 'offline' },
			{ ...defaultAdoption, id: 'p-2', uuid: '2-2-2-2-2', ip: '2.2.2.2', accountId: null, status: 'offline' },
		]);

		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, uuid: '2-2-2-2-2', ip: '1.1.1.1' }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.delete.callCount).to.equal(1);
		expect(sql.whereIn.args[0]).to.deep.equal([ 'id', [ 'p-2' ] ]);
		expect(sql.where.callCount).to.equal(1);
		expect(sql.update.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[0]).to.deep.equal([{ uuid: '2-2-2-2-2', status: 'ready' }]);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should match dProbe to probe by: offline dProbe token+asn+city -> probe token+asn+city', async () => {
		sql.select.resolves([{ ...defaultAdoption, status: 'offline', adoptionToken: 'adoptionTokenValue' }]);

		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, ipAddress: '2.2.2.2', uuid: '2-2-2-2-2', altIpAddresses: [ '2.2.2.2' ], adoptionToken: 'adoptionTokenValue' }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(1);
		expect(sql.update.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);

		expect(sql.update.args[0]).to.deep.equal([{
			uuid: '2-2-2-2-2',
			ip: '2.2.2.2',
			altIps: '["2.2.2.2"]',
			status: 'ready',
		}]);

		expect(sql.delete.callCount).to.equal(0);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should match dProbe to probe by an extra adoption token', async () => {
		sql.select.resolves([{ ...defaultAdoption, status: 'offline', adoptionToken: 'primaryToken', extraAdoptionTokens: '[{ "token": "extraToken" }]' }]);

		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, ipAddress: '2.2.2.2', uuid: '2-2-2-2-2', altIpAddresses: [ '2.2.2.2' ], adoptionToken: 'extraToken' }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.update.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);

		expect(sql.update.args[0]).to.deep.equal([{
			uuid: '2-2-2-2-2',
			ip: '2.2.2.2',
			altIps: '["2.2.2.2"]',
			status: 'ready',
		}]);

		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should not match dProbe to probe by an unrelated adoption token', async () => {
		sql.select.resolves([{ ...defaultAdoption, status: 'offline', adoptionToken: 'primaryToken', extraAdoptionTokens: '[{ "token": "extraToken" }]' }]);

		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, ipAddress: '2.2.2.2', uuid: '2-2-2-2-2', altIpAddresses: [ '2.2.2.2' ], adoptionToken: 'unrelatedToken' }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.update.callCount).to.equal(0);
	});

	it('class should match dProbe with custom location to probe by: offline dProbe token+asn+original city -> probe token+asn+city', async () => {
		sql.select.resolves([{
			...defaultAdoption,
			status: 'offline',
			adoptionToken: 'adoptionTokenValue',
			country: 'PL',
			countryName: 'Poland',
			city: 'Lomianki Dolne',
			latitude: 52.35,
			longitude: 20.91,
			asn: 207156,
			network: 'LAITO',
			region: 'Eastern Europe',
			allowedCountries: '["PL"]',
			customLocation: JSON.stringify({ country: 'PL', city: 'Lomianki Dolne', latitude: 52.35, longitude: 20.91, state: null }),
			originalLocation: JSON.stringify({ country: 'PL', city: 'Warsaw', latitude: 52.23, longitude: 21.01, state: null }),
		}]);

		getProbesWithAdminData.returns([{
			...defaultConnectedProbe,
			ipAddress: '2.2.2.2',
			uuid: '2-2-2-2-2',
			altIpAddresses: [ '2.2.2.2' ],
			adoptionToken: 'adoptionTokenValue',
			location: {
				...defaultConnectedProbe.location,
				region: 'Eastern Europe',
				country: 'PL',
				city: 'Warsaw',
				normalizedCity: 'warsaw',
				asn: 207156,
				latitude: 52.23,
				longitude: 21.01,
				network: 'LAITO',
				normalizedNetwork: 'laito',
				allowedCountries: [ 'PL' ],
				groupingKey: 'PL-null-warsaw-207156',
			},
		}]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(1);
		expect(sql.update.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);

		expect(sql.update.args[0]).to.deep.equal([{
			uuid: '2-2-2-2-2',
			ip: '2.2.2.2',
			altIps: '["2.2.2.2"]',
			status: 'ready',
		}]);

		expect(sql.delete.callCount).to.equal(0);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should not use already matched probes in search by: offline dProbe token+asn+city -> probe token+asn+city', async () => {
		sql.select.resolves([
			defaultAdoption,
			{ ...defaultAdoption, status: 'offline', ip: '2.2.2.2', uuid: '2-2-2-2-2', adoptionToken: 'adoptionTokenValue' },
		]);

		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, adoptionToken: 'adoptionTokenValue' }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.update.callCount).to.equal(0);
		expect(sql.delete.callCount).to.equal(0);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should update status to "offline" if probe was not found', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([{ ...defaultAdoption, lastSyncDate: relativeDayUtc(-15) }]);
		getProbesWithAdminData.returns([]);

		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(1);
		expect(sql.update.callCount).to.equal(1);
		expect(sql.update.args[0]).to.deep.equal([{ status: 'offline' }]);
		expect(sql.delete.callCount).to.equal(0);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should do nothing if probe was not found but it is already "offline"', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([{ ...defaultAdoption, lastSyncDate: relativeDayUtc(-15), status: 'offline' }]);
		getProbesWithAdminData.returns([]);

		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(0);
		expect(sql.update.callCount).to.equal(0);
		expect(sql.delete.callCount).to.equal(0);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should update lastSyncDate if probe is connected', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([{ ...defaultAdoption, lastSyncDate: relativeDayUtc(-15) }]);

		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.callCount).to.equal(1);
		expect(sql.update.firstCall.args[0].lastSyncDate).to.be.greaterThanOrEqual(relativeDayUtc());
		expect(sql.delete.callCount).to.equal(0);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should not update anything if lastSyncDate is today', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);

		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(0);
		expect(sql.update.callCount).to.equal(0);
		expect(sql.delete.callCount).to.equal(0);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should update probe info if it is outdated', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);

		getProbesWithAdminData.returns([
			{
				ipAddress: '1.1.1.1',
				hostInfo: { ...defaultConnectedProbe.hostInfo, imageNodeVersion: 'v26.14.0', debianVersion: '13.1', arch: 'arm64' },
				altIpAddresses: [] as string[],
				uuid: '1-1-1-1-1',
				status: 'initializing',
				isIPv4Supported: false,
				isIPv6Supported: false,
				version: '0.39.0',
				nodeVersion: 'v18.17.1',
				isHardware: true,
				hardwareDevice: 'v1',
				hardwareDeviceFirmware: 'v2.2',
				tags: [
					{ type: 'system', value: 'eyeball-network' },
				],
				location: {
					continent: 'EU',
					region: 'Northern Europe',
					country: 'GB',
					state: null,
					city: 'London',
					asn: 20473,
					latitude: 51.51,
					longitude: -0.13,
					network: 'The Constant Company',
					allowedCountries: [ 'GB' ],
				},
			},
		]);

		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.callCount).to.equal(1);

		expect(sql.update.args[0]).to.deep.equal([{
			status: 'initializing',
			isIPv4Supported: false,
			isIPv6Supported: false,
			version: '0.39.0',
			nodeVersion: 'v18.17.1',
			hardwareDevice: 'v1',
			hardwareDeviceFirmware: 'v2.2',
			imageNodeVersion: 'v26.14.0',
			debianVersion: '13.1',
			arch: 'arm64',
			systemTags: '["eyeball-network"]',
			asn: 20473,
			network: 'The Constant Company',
			country: 'GB',
			countryName: 'United Kingdom',
			city: 'London',
			latitude: 51.51,
			longitude: -0.13,
			allowedCountries: '["GB"]',
		}]);

		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should update country and send notification if country of the probe changes', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		const defaultAdoptions = [
			{
				...defaultAdoption,
				customLocation: JSON.stringify({
					country: 'IE',
					city: 'Dublin',
					state: null,
					latitude: 53.33,
					longitude: -6.25,
				}),
				originalLocation: JSON.stringify({
					country: 'GB',
					city: 'London',
					latitude: 51.51,
					longitude: -0.13,
					state: null,
				}),
			},
			{
				...defaultAdoption,
				customLocation: JSON.stringify({
					country: 'IE',
					city: 'Dublin',
					state: null,
					latitude: 53.33,
					longitude: -6.25,
				}),
				originalLocation: JSON.stringify({
					country: 'GB',
					city: 'London',
					latitude: 51.51,
					longitude: -0.13,
					state: null,
				}),
				id: 'p-9',
				ip: '9.9.9.9',
				uuid: '9-9-9-9-9',
				name: 'probe-2',
			},
		];

		sql.select.resolves(defaultAdoptions);

		getProbesWithAdminData.returns([
			{
				ipAddress: '1.1.1.1',
				hostInfo: defaultConnectedProbe.hostInfo,
				altIpAddresses: [] as string[],
				uuid: '1-1-1-1-1',
				status: 'initializing',
				isIPv4Supported: false,
				isIPv6Supported: false,
				version: '0.39.0',
				nodeVersion: 'v18.17.0',
				isHardware: false,
				hardwareDevice: null,
				hardwareDeviceFirmware: null,
				tags: [
					{ type: 'system', value: 'datacenter-network' },
				],
				location: {
					continent: 'EU',
					region: 'Northern Europe',
					country: 'GB',
					state: null,
					city: 'London',
					asn: 20473,
					latitude: 51.51,
					longitude: -0.13,
					network: 'The Constant Company',
					allowedCountries: [ 'GB' ],
				},
			},
			{
				ipAddress: '9.9.9.9',
				hostInfo: defaultConnectedProbe.hostInfo,
				altIpAddresses: [] as string[],
				uuid: '9-9-9-9-9',
				status: 'initializing',
				isIPv4Supported: false,
				isIPv6Supported: false,
				version: '0.39.0',
				nodeVersion: 'v18.17.0',
				isHardware: false,
				hardwareDevice: null,
				hardwareDeviceFirmware: null,
				tags: [
					{ type: 'system', value: 'datacenter-network' },
				],
				location: {
					continent: 'EU',
					region: 'Northern Europe',
					country: 'GB',
					state: null,
					city: 'London',
					asn: 20473,
					latitude: 51.51,
					longitude: -0.13,
					network: 'The Constant Company',
					allowedCountries: [ 'GB' ],
				},
			},
		]);

		await adoptedProbes.syncDashboardData();

		expect(gotPostStub.callCount).to.equal(2);
		expect(gotPostStub.args[0]![0]).to.equal('https://dash-directus.globalping.io/notifications');

		expect((gotPostStub.args[0]![1] as any).json).to.deep.equal({
			account_id: 'accountId',
			type: 'probe_location_changed',
			subject: 'Your probe probe-1 changed location',
			message: 'Globalping detected that your probe [probe-1](/probes/p-1) with IP address **1.1.1.1** has changed its location from Ireland to United Kingdom. The custom city value "Dublin" is not applied anymore.\n\nIf this change is not right, please follow the steps in [this issue](https://github.com/jsdelivr/globalping/issues/660).',
		});

		expect((gotPostStub.args[1]![1] as any).json).to.deep.equal({
			account_id: 'accountId',
			type: 'probe_location_changed',
			subject: 'Your probe probe-2 changed location',
			message: 'Globalping detected that your probe [probe-2](/probes/p-9) with IP address **9.9.9.9** has changed its location from Ireland to United Kingdom. The custom city value "Dublin" is not applied anymore.\n\nIf this change is not right, please follow the steps in [this issue](https://github.com/jsdelivr/globalping/issues/660).',
		});

		expect(sql.update.callCount).to.equal(2);

		expect(sql.update.args[0]).to.deep.equal([
			{
				status: 'initializing',
				isIPv4Supported: false,
				isIPv6Supported: false,
				version: '0.39.0',
				asn: 20473,
				network: 'The Constant Company',
				country: 'GB',
				countryName: 'United Kingdom',
				city: 'London',
				latitude: 51.51,
				longitude: -0.13,
				allowedCountries: '["GB"]',
			},
		]);

		expect(sql.update.args[1]).to.deep.equal([
			{
				status: 'initializing',
				isIPv4Supported: false,
				isIPv6Supported: false,
				version: '0.39.0',
				asn: 20473,
				network: 'The Constant Company',
				country: 'GB',
				countryName: 'United Kingdom',
				city: 'London',
				latitude: 51.51,
				longitude: -0.13,
				allowedCountries: '["GB"]',
			},
		]);

		sql.select.resolves(defaultAdoptions.map(probe => ({
			...probe,
			country: 'GB',
			state: null,
			city: 'London',
			asn: 20473,
			latitude: 51.51,
			longitude: -0.13,
		})));

		getProbesWithAdminData.returns([
			{
				ipAddress: '1.1.1.1',
				hostInfo: defaultConnectedProbe.hostInfo,
				altIpAddresses: [] as string[],
				uuid: '1-1-1-1-1',
				status: 'initializing',
				isIPv4Supported: false,
				isIPv6Supported: false,
				version: '0.39.0',
				nodeVersion: 'v18.17.0',
				isHardware: false,
				hardwareDevice: null,
				hardwareDeviceFirmware: null,
				tags: [
					{ type: 'system', value: 'datacenter-network' },
				],
				location: {
					continent: 'EU',
					region: 'Northern Europe',
					country: 'IE',
					city: 'Dublin',
					state: null,
					latitude: 53.33,
					longitude: -6.25,
					asn: 20473,
					network: 'The Constant Company',
					allowedCountries: [ 'IE' ],
				},
			},
			{
				ipAddress: '9.9.9.9',
				hostInfo: defaultConnectedProbe.hostInfo,
				altIpAddresses: [] as string[],
				uuid: '9-9-9-9-9',
				status: 'initializing',
				isIPv4Supported: false,
				isIPv6Supported: false,
				version: '0.39.0',
				nodeVersion: 'v18.17.0',
				isHardware: false,
				hardwareDevice: null,
				hardwareDeviceFirmware: null,
				tags: [
					{ type: 'system', value: 'datacenter-network' },
				],
				location: {
					continent: 'EU',
					region: 'Northern Europe',
					country: 'IE',
					city: 'Dublin',
					state: null,
					latitude: 53.33,
					longitude: -6.25,
					asn: 20473,
					network: 'The Constant Company',
					allowedCountries: [ 'IE' ],
				},
			},
		]);

		await adoptedProbes.syncDashboardData();

		expect(gotPostStub.callCount).to.equal(4);

		expect((gotPostStub.args[2]![1] as any).json).to.deep.equal({
			account_id: 'accountId',
			type: 'probe_location_changed_back',
			subject: 'Your probe probe-1 returned to its previous location',
			message: 'Globalping detected that your probe [probe-1](/probes/p-1) with IP address **1.1.1.1** has changed its location back from United Kingdom to Ireland. The custom city value "Dublin" is now applied again.',
		});

		expect((gotPostStub.args[3]![1] as any).json).to.deep.equal({
			account_id: 'accountId',
			type: 'probe_location_changed_back',
			subject: 'Your probe probe-2 returned to its previous location',
			message: 'Globalping detected that your probe [probe-2](/probes/p-9) with IP address **9.9.9.9** has changed its location back from United Kingdom to Ireland. The custom city value "Dublin" is now applied again.',
		});

		expect(sql.update.args[2]).to.deep.equal([
			{
				status: 'initializing',
				isIPv4Supported: false,
				isIPv6Supported: false,
				version: '0.39.0',
				network: 'The Constant Company',
				country: 'IE',
				city: 'Dublin',
				latitude: 53.33,
				longitude: -6.25,
				originalLocation: '{"country":"IE","city":"Dublin","latitude":53.33,"longitude":-6.25,"state":null}',
			},
		]);

		expect(sql.update.args[3]).to.deep.equal([
			{
				status: 'initializing',
				isIPv4Supported: false,
				isIPv6Supported: false,
				version: '0.39.0',
				network: 'The Constant Company',
				country: 'IE',
				city: 'Dublin',
				latitude: 53.33,
				longitude: -6.25,
				originalLocation: '{"country":"IE","city":"Dublin","latitude":53.33,"longitude":-6.25,"state":null}',
			},
		]);

		expect(sql.insert.callCount).to.equal(0);
	});

	it('location-change notification escapes markdown in probe name', async () => {
		const maliciousName = '][not the probe](https://another.link)[probe';
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([{
			...defaultAdoption,
			name: maliciousName,
			customLocation: JSON.stringify({
				country: 'IE',
				city: 'Dublin',
				state: null,
				latitude: 53.33,
				longitude: -6.25,
			}),
			originalLocation: JSON.stringify({
				country: 'GB',
				city: 'London',
				latitude: 51.51,
				longitude: -0.13,
				state: null,
			}),
		}]);

		getProbesWithAdminData.returns([{
			ipAddress: '1.1.1.1',
			hostInfo: defaultConnectedProbe.hostInfo,
			altIpAddresses: [] as string[],
			uuid: '1-1-1-1-1',
			status: 'initializing',
			isIPv4Supported: false,
			isIPv6Supported: false,
			version: '0.39.0',
			nodeVersion: 'v18.17.0',
			isHardware: false,
			hardwareDevice: null,
			hardwareDeviceFirmware: null,
			tags: [
				{ type: 'system', value: 'datacenter-network' },
			],
			location: {
				continent: 'EU',
				region: 'Northern Europe',
				country: 'GB',
				state: null,
				city: 'London',
				asn: 20473,
				latitude: 51.51,
				longitude: -0.13,
				network: 'The Constant Company',
				allowedCountries: [ 'GB' ],
			},
		}]);

		await adoptedProbes.syncDashboardData();

		const { message } = (gotPostStub.firstCall.args[1] as any).json;
		expect(message).to.include(`probe [\\]\\[not the probe\\](https://another.link)\\[probe](/probes/p-1) with IP address **1.1.1.1**`);
	});

	it('class should partially update probe meta info if it is outdated and there is "customLocation"', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([{
			...defaultAdoption,
			customLocation: JSON.stringify({
				country: 'PT',
				city: 'Lisbon',
				latitude: 38.73,
				longitude: -9.1526,
				state: null,
			}),
		}]);

		getProbesWithAdminData.returns([
			{
				ipAddress: '1.1.1.1',
				hostInfo: defaultConnectedProbe.hostInfo,
				altIpAddresses: [] as string[],
				uuid: '1-1-1-1-1',
				status: 'initializing',
				isIPv4Supported: false,
				isIPv6Supported: false,
				version: '0.39.0',
				nodeVersion: 'v18.17.0',
				isHardware: false,
				hardwareDevice: null,
				hardwareDeviceFirmware: null,
				tags: [
					{ type: 'system', value: 'datacenter-network' },
				],
				location: {
					continent: 'EU',
					region: 'Northern Europe',
					country: 'GB',
					state: null,
					city: 'London',
					asn: 20473,
					latitude: 51.51,
					longitude: -0.13,
					network: 'The Constant Company',
					allowedCountries: [ 'GB', 'PT' ],
				},
			},
		]);

		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(3);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.callCount).to.equal(1);

		expect(sql.update.args[0]).to.deep.equal([{
			status: 'initializing',
			isIPv4Supported: false,
			isIPv6Supported: false,
			version: '0.39.0',
			asn: 20473,
			network: 'The Constant Company',
			country: 'PT',
			countryName: 'Portugal',
			city: 'Lisbon',
			region: 'Southern Europe',
			latitude: 38.73,
			longitude: -9.15,
			allowedCountries: '["GB","PT"]',
			originalLocation: '{"country":"GB","city":"London","latitude":51.51,"longitude":-0.13,"state":null}',
		}]);

		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should not update probe meta info if it is actual', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);

		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(0);
		expect(sql.update.callCount).to.equal(0);
		expect(sql.delete.callCount).to.equal(0);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should treat null and undefined values as equal', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([{ ...defaultAdoption, state: null }]);

		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(0);
		expect(sql.update.callCount).to.equal(0);
		expect(sql.delete.callCount).to.equal(0);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should delete duplicated adopted probes', async () => {
		// There are two rows for the same probe in the db.
		sql.select.resolves([ defaultAdoption, { ...defaultAdoption, id: 'p-2', ip: '2.2.2.2', uuid: '2-2-2-2-2', country: 'anotherCountry' }]);

		// Now probe connects with the uuid of first adoption and ip of second.
		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, uuid: '1-1-1-1-1', ipAddress: '2.2.2.2' }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		// Match found by UUID.
		// Duplicated probe with ip 1.1.1.1 is deleted.
		expect(sql.delete.callCount).to.equal(1);
		expect(sql.whereIn.args[0]).to.deep.equal([ 'id', [ 'p-2' ] ]);

		expect(sql.update.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[0]).to.deep.equal([{ ip: '2.2.2.2' }]);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should delete/update adoptions correctly in case of multiple duplicates', async () => {
		sql.select.resolves([
			{ ...defaultAdoption, altIps: JSON.stringify([ '2.2.2.2' ]) },
			{ ...defaultAdoption, id: 'p-2', ip: '2.2.2.2', uuid: '2-2-2-2-2', altIps: JSON.stringify([ '1.1.1.1' ]) },
			{ ...defaultAdoption, id: 'p-3', ip: '3.3.3.3', uuid: '3-3-3-3-3', altIps: JSON.stringify([ '1.1.1.1' ]) },
		]);

		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, uuid: '1-1-1-1-1', ipAddress: '2.2.2.2', altIpAddresses: [ '1.1.1.1' ] }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.delete.callCount).to.equal(1);
		expect(sql.whereIn.args[0]).to.deep.equal([ 'id', [ 'p-2' ] ]);

		expect(sql.update.callCount).to.equal(2);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[0]).to.deep.equal([{ ip: '2.2.2.2', altIps: '["1.1.1.1"]' }]);
		expect(sql.where.args[1]).to.deep.equal([{ id: 'p-3' }]);
		expect(sql.update.args[1]).to.deep.equal([{ status: 'offline', altIps: '[]' }]);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should clear duplicate ip for offline probe of another user', async () => {
		// There are two rows for the same probe in the db.
		sql.select.resolves([ defaultAdoption, { ...defaultAdoption, id: 'p-2', ip: '2.2.2.2', uuid: '2-2-2-2-2', accountId: 'anotherAccountId' }]);

		// Now probe connects with the uuid of first adoption and ip of second.
		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, uuid: '1-1-1-1-1', ipAddress: '2.2.2.2' }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		// Duplicated probe with ip 1.1.1.1 is not deleted, as it belongs to different user.
		expect(sql.delete.callCount).to.equal(0);

		// Match found by UUID.
		expect(sql.update.callCount).to.equal(3);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-2' }]);
		expect(sql.update.args[0]).to.deep.equal([{ ip: null, status: 'offline' }]);
		expect(sql.where.args[1]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[1]).to.deep.equal([{ ip: '2.2.2.2' }]);
		expect(sql.where.args[2]).to.deep.equal([{ id: 'p-2' }]);
		expect(sql.update.args[2]).to.deep.equal([{ status: 'offline' }]);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should clear duplicate offline ip matched by existing alt ip', async () => {
		sql.select.resolves([
			{
				...defaultAdoption,
				id: 'stay',
				accountId: 'account-1',
				ip: '1.1.1.1',
				altIps: JSON.stringify([ '2.2.2.2' ]),
				uuid: '1-1-1-1-1',
			},
			{
				...defaultAdoption,
				id: 'dup-primary-ip',
				accountId: 'account-2',
				ip: '2.2.2.2',
				altIps: JSON.stringify([]),
				uuid: '2-2-2-2-2',
				status: 'offline',
			},
			{
				...defaultAdoption,
				id: 'dup-alt-ip',
				accountId: 'account-2',
				ip: '3.3.3.3',
				altIps: JSON.stringify([ '2.2.2.2' ]),
				uuid: '3-3-3-3-3',
				status: 'offline',
			},
		]);

		getProbesWithAdminData.returns([{
			...defaultConnectedProbe,
			ipAddress: '1.1.1.1',
			altIpAddresses: [ '2.2.2.2' ],
			uuid: '1-1-1-1-1',
		}]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.delete.callCount).to.equal(0);
		expect(sql.update.callCount).to.equal(2);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'dup-primary-ip' }]);
		expect(sql.update.args[0]).to.deep.equal([{ ip: null, status: 'offline' }]);
		expect(sql.where.args[1]).to.deep.equal([{ id: 'dup-alt-ip' }]);
		expect(sql.update.args[1]).to.deep.equal([{ altIps: '[]' }]);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should nullify duplicate offline ip and remove duplicated alt ips in same sync', async () => {
		// There are two rows for the same probe in the db.
		sql.select.resolves([
			defaultAdoption,
			{
				...defaultAdoption,
				id: 'p-2',
				ip: '2.2.2.2',
				uuid: '2-2-2-2-2',
				accountId: 'anotherAccountId',
				altIps: JSON.stringify([ '1.1.1.1' ]),
			},
		]);

		// Now probe connects with the uuid of first adoption and ip from second row.
		getProbesWithAdminData.returns([{
			...defaultConnectedProbe,
			uuid: '1-1-1-1-1',
			ipAddress: '2.2.2.2',
			altIpAddresses: [ '1.1.1.1' ],
		}]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		// Duplicated probe is not deleted but ip is nullified and duplicated alt ip is removed.
		expect(sql.delete.callCount).to.equal(0);
		expect(sql.update.callCount).to.equal(3);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-2' }]);
		expect(sql.update.args[0]).to.deep.equal([{ ip: null, status: 'offline' }]);
		expect(sql.where.args[1]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[1]).to.deep.equal([{ ip: '2.2.2.2', altIps: '["1.1.1.1"]' }]);
		expect(sql.where.args[2]).to.deep.equal([{ id: 'p-2' }]);
		expect(sql.update.args[2]).to.deep.equal([{ status: 'offline', altIps: '[]' }]);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should delete duplicated probe without user', async () => {
		// 'p-2' is a duplicate of 'p-1', 'p-4' is a duplicate of 'p-3'.
		sql.select.resolves([
			{ ...defaultAdoption, altIps: '["2.2.2.2"]' },
			{ ...defaultAdoption, id: 'p-3', ip: '3.3.3.3', uuid: '3-3-3-3-3' },
			{ ...defaultAdoption, id: 'p-2', ip: '2.2.2.2', uuid: '2-2-2-2-2', accountId: null },
			{ ...defaultAdoption, id: 'p-4', ip: '4.4.4.4', uuid: '4-4-4-4-4', accountId: null },
		]);

		getProbesWithAdminData.returns([
			{ ...defaultConnectedProbe, uuid: null, ipAddress: '2.2.2.2' },
			{ ...defaultConnectedProbe, uuid: '3-3-3-3-3', ipAddress: '4.4.4.4' },
		]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.delete.callCount).to.equal(1);
		// Duplicated unassigned probe 'p-2' is deleted.
		expect(sql.whereIn.args[0]).to.deep.equal([ 'id', [ 'p-2', 'p-4' ] ]);

		// Match found by UUID.
		expect(sql.update.callCount).to.equal(2);

		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-3' }]);
		expect(sql.update.args[0]).to.deep.equal([{ ip: '4.4.4.4' }]);

		expect(sql.where.args[1]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[1]).to.deep.equal([{ uuid: null, ip: '2.2.2.2', altIps: '[]' }]);

		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should not delete adotions in case of duplicated alt IP, only update the altIps list', async () => {
		sql.select.resolves([
			{ ...defaultAdoption, altIps: JSON.stringify([ '9.9.9.9' ]) },
			{ ...defaultAdoption, id: 'p-2', ip: '2.2.2.2', uuid: '2-2-2-2-2', altIps: JSON.stringify([ '9.9.9.9' ]) },
		]);

		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, altIpAddresses: [ '9.9.9.9' ] }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.update.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-2' }]);
		expect(sql.update.args[0]).to.deep.equal([{ status: 'offline', altIps: '[]' }]);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should create new dProbes if match for connected probes not found', async () => {
		// There are two rows for the same probe in the db.
		sql.select.resolves([ defaultAdoption ]);
		getProbesWithAdminData.returns([{ ...defaultConnectedProbe, uuid: '2-2-2-2-2', ipAddress: '2.2.2.2' }]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		// Match found by UUID.
		expect(sql.delete.callCount).to.equal(0);
		expect(sql.update.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[0]).to.deep.equal([{ status: 'offline' }]);
		expect(sql.insert.callCount).to.equal(1);

		expect(sql.insert.args[0][0]).to.deep.include({
			uuid: '2-2-2-2-2',
			ip: '2.2.2.2',
			altIps: '[]',
			status: 'ready',
			isIPv4Supported: true,
			isIPv6Supported: true,
			version: '0.26.0',
			nodeVersion: 'v18.17.0',
			hardwareDevice: null,
			hardwareDeviceFirmware: null,
			imageNodeVersion: 'v22.23.5',
			debianVersion: '12.15',
			arch: 'x64',
			systemTags: '["datacenter-network"]',
			asn: 16509,
			network: 'Amazon.com',
			country: 'IE',
			city: 'Dublin',
			state: null,
			latitude: 53.33,
			longitude: -6.25,
		});
	});

	it('class should dedupe probes with the same ipAddress: match survivor with existing dProbe and skip insert for the duplicate', async () => {
		sql.select.resolves([{ ...defaultAdoption, status: 'offline' }]);

		getProbesWithAdminData.returns([
			{ ...defaultConnectedProbe, uuid: '9-9-9-9-9', ipAddress: '1.1.1.1', client: 'socket-B' },
			{ ...defaultConnectedProbe, uuid: '1-1-1-1-1', ipAddress: '1.1.1.1', client: 'socket-A' },
		]);

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		expect(sql.insert.callCount).to.equal(0);
		expect(sql.update.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[0]).to.deep.equal([{ status: 'ready' }]);
	});

	it('class should proceed with syncing other probes if one probe sync fails', async () => {
		sql.select.resolves([ defaultAdoption, { ...defaultAdoption, id: 'p-2', ip: '2.2.2.2', uuid: '2-2-2-2-2' }]);

		// UUID of 2 probes changed.
		getProbesWithAdminData.returns([
			{ ...defaultConnectedProbe, ipAddress: '1.1.1.1', uuid: '1-1-1-1-2' },
			{ ...defaultConnectedProbe, ipAddress: '2.2.2.2', uuid: '2-2-2-2-3' },
		]);

		sql.update.rejects(new Error('some sql error'));

		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		await adoptedProbes.syncDashboardData();

		// Second update is still fired, even when first was rejected.
		expect(sql.update.callCount).to.equal(2);
		expect(sql.update.args[0]).to.deep.equal([{ uuid: '1-1-1-1-2' }]);
		expect(sql.update.args[1]).to.deep.equal([{ uuid: '2-2-2-2-3' }]);
		expect(sql.insert.callCount).to.equal(0);
	});

	it('class should update localAdoptionServer if probe is not adopted', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);

		const validLocalAdoptionServer = {
			token: 'valid-token',
			expiresAt: new Date(Date.now() + 1000 * 60 * 60).toISOString(),
			ips: [ '1.1.1.1' ],
		};

		sql.select.resolves([{
			...defaultAdoption,
			accountId: null,
			localAdoptionServer: null,
		}]);

		getProbesWithAdminData.returns([{
			...defaultConnectedProbe,
			localAdoptionServer: validLocalAdoptionServer,
		}]);

		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.callCount).to.equal(1);

		expect(sql.update.args[0][0]).to.deep.include({
			localAdoptionServer: JSON.stringify(validLocalAdoptionServer),
		});
	});

	it('class should clear localAdoptionServer if adoption token is expired', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);

		const expiredLocalAdoptionServer = {
			token: 'expired-token',
			expiresAt: new Date(Date.now() - 1).toISOString(),
			ips: [ '1.1.1.1' ],
		};

		sql.select.resolves([{
			...defaultAdoption,
			accountId: null,
			localAdoptionServer: JSON.stringify(expiredLocalAdoptionServer),
		}]);

		getProbesWithAdminData.returns([{
			...defaultConnectedProbe,
			localAdoptionServer: expiredLocalAdoptionServer,
		}]);

		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.callCount).to.equal(1);

		expect(sql.update.args[0][0]).to.deep.include({
			localAdoptionServer: null,
		});
	});

	it('class should clear localAdoptionServer if probe is adopted', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);

		const validLocalAdoptionServer = {
			token: 'valid-token',
			expiresAt: new Date(Date.now() + 1000 * 60).toISOString(),
			ips: [ '1.1.1.1' ],
		};

		sql.select.resolves([{
			...defaultAdoption,
			accountId: 'account-id',
			localAdoptionServer: JSON.stringify(validLocalAdoptionServer),
		}]);

		getProbesWithAdminData.returns([{
			...defaultConnectedProbe,
			localAdoptionServer: validLocalAdoptionServer,
		}]);

		await adoptedProbes.syncDashboardData();

		expect(sql.where.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.callCount).to.equal(1);

		expect(sql.update.args[0][0]).to.deep.include({
			localAdoptionServer: null,
		});
	});

	it('getByIp method should return adopted probe data', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);

		await adoptedProbes.syncDashboardData();

		const adoption = adoptedProbes.getByIp('1.1.1.1');
		expect(adoption).to.deep.equal({
			...defaultAdoption,
			altIps: [],
			extraAdoptionTokens: [],
			systemTags: [ 'datacenter-network' ],
			tags: [{ type: 'user', value: 'u-jimaek:dashboardtag' }],
			isIPv4Supported: true,
			isIPv6Supported: true,
			publicProbes: false,
			allowedCountries: [ 'IE' ],
			settings: { meteredConnection: false },
		});
	});

	it('getUpdatedLocation method should return updated location', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([{
			...defaultAdoption,
			city: 'Nuuk',
			country: 'GL',
			state: null,
			latitude: 64.18,
			longitude: -51.73,
			customLocation: JSON.stringify({
				city: 'Nuuk',
				country: 'GL',
				state: null,
				latitude: 64.18,
				longitude: -51.73,
			}),
		}]);

		await adoptedProbes.syncDashboardData();

		const updatedLocation = adoptedProbes.getUpdatedLocation({
			...defaultConnectedProbe,
			location: {
				...defaultConnectedProbe.location,
				allowedCountries: [ 'IE', 'GL' ],
			},
		});

		expect(updatedLocation).to.deep.equal({
			continent: 'NA',
			region: 'Northern America',
			country: 'GL',
			city: 'Nuuk',
			state: null,
			normalizedCity: 'nuuk',
			asn: 16509,
			latitude: 64.18,
			longitude: -51.73,
			network: 'Amazon.com',
			normalizedNetwork: 'amazon.com',
			allowedCountries: [ 'IE', 'GL' ],
			groupingKey: 'GL-null-nuuk-16509',
			hasOverridesApplied: true,
		});
	});

	it('getUpdatedLocation method should return null if !connected.allowedCountries.includes(adopted.country)', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([{
			...defaultAdoption,
			country: 'GB',
			city: 'London',
			latitude: 51.51,
			longitude: -0.13,
			customLocation: JSON.stringify({
				country: 'GB',
				city: 'London',
				state: null,
				latitude: 51.51,
				longitude: -0.13,
			}),
		}]);

		await adoptedProbes.syncDashboardData();
		const updatedLocation = adoptedProbes.getUpdatedLocation(defaultConnectedProbe);
		expect(updatedLocation).to.equal(null);
	});

	it('getUpdatedLocation method should return null if "!adopted.customLocation"', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([ defaultAdoption ]);

		await adoptedProbes.syncDashboardData();
		const updatedLocation = adoptedProbes.getUpdatedLocation(defaultConnectedProbe);
		expect(updatedLocation).to.equal(null);
	});

	it(`getUpdatedProbes method should reuse the tags and index of the probe if the adoption doesn't change them`, async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([{ ...defaultAdoption, tags: '[]' }]);

		await adoptedProbes.syncDashboardData();
		const updatedProbe = adoptedProbes.getUpdatedProbes([ defaultConnectedProbe ])[0]!;

		expect(updatedProbe.tags).to.equal(defaultConnectedProbe.tags);
		expect(updatedProbe.normalizedTags).to.equal(defaultConnectedProbe.normalizedTags);
		expect(updatedProbe.index).to.equal(defaultConnectedProbe.index);
		expect(updatedProbe.owner).to.deep.equal({ id: 'accountId' });
	});

	it('getUpdatedTags method should return null if there is nothing to update', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([{ ...defaultAdoption, tags: '[]' }]);

		await adoptedProbes.syncDashboardData();
		const updatedTags = adoptedProbes.getUpdatedTags(defaultConnectedProbe);
		expect(updatedTags).to.equal(null);
	});

	it('getUpdatedTags method should return user tags', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);

		await adoptedProbes.syncDashboardData();
		const updatedTags = adoptedProbes.getUpdatedTags(defaultConnectedProbe);
		expect(updatedTags).to.deep.equal([
			{ type: 'system', value: 'datacenter-network' },
			{ type: 'user', value: 'u-jimaek:dashboardtag' },
		]);
	});

	it('getUpdatedTags method should include user tag if public_probes: true', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([{ ...defaultAdoption, tags: '[]', publicProbes: 1 }]);

		await adoptedProbes.syncDashboardData();

		expect(sql.update.callCount).to.equal(1);
		expect(sql.where.args[0]).to.deep.equal([{ id: 'p-1' }]);
		expect(sql.update.args[0]).to.deep.equal([{ systemTags: '["u-jsdelivr","datacenter-network"]' }]);
		const updatedTags = adoptedProbes.getUpdatedTags(defaultConnectedProbe);
		expect(updatedTags).to.deep.equal([
			{ type: 'system', value: 'datacenter-network' },
			{ type: 'system', value: 'u-jsdelivr' },
		]);
	});

	it('getUpdatedTags method should include deprecated prefix tag', async () => {
		const adoptedProbes = new AdoptedProbes(sqlStub, getProbesWithAdminData, emitToProbe);
		sql.select.resolves([{ ...defaultAdoption, tags: '[]', publicProbes: 1, deprecatedPrefix: 'old-jsdelivr' }]);

		await adoptedProbes.syncDashboardData();

		// The deprecated prefix is targetable is not shown on the dashboard.
		expect(sql.update.args[0]).to.deep.equal([{ systemTags: '["u-jsdelivr","datacenter-network"]' }]);
		const updatedTags = adoptedProbes.getUpdatedTags(defaultConnectedProbe);
		expect(updatedTags).to.deep.equal([
			{ type: 'system', value: 'datacenter-network' },
			{ type: 'system', value: 'u-jsdelivr' },
			{ type: 'system', subtype: 'deprecated', value: 'u-old-jsdelivr' },
		]);
	});
});
