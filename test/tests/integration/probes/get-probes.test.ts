import { randomUUID } from 'node:crypto';
import nock from 'nock';
import { expect } from 'chai';
import request, { type Agent } from 'supertest';
import { getTestServer, addFakeProbe, deleteFakeProbes, waitForProbesUpdate, getIoContext } from '../../../utils/server.js';
import nockGeoIpProviders from '../../../utils/nock-geo-ip.js';
import { PROBES_TABLE } from '../../../../src/lib/override/adopted-probes.js';
import { dashboardClient } from '../../../../src/lib/sql/client.js';
import { PROBES_NAMESPACE } from '../../../../src/lib/ws/server.js';
import { createOrg, createUser } from '../../../utils/fixtures.js';

describe('Get Probes', () => {
	const expectedHost = process.env['HOSTNAME'] ?? '';
	let requestAgent: Agent;

	before(async () => {
		const app = await getTestServer();
		requestAgent = request(app);
	});

	afterEach(async () => {
		nock.cleanAll();
		await deleteFakeProbes();
	});

	describe('probes not connected', () => {
		it('should respond with an empty array', async () => {
			await requestAgent.get('/v1/probes')
				.send()
				.expect(200)
				.expect((response) => {
					expect(response.headers['cache-control']).to.equal('public, max-age=1, stale-while-revalidate=1, stale-if-error=60');
					expect(response.body).to.deep.equal([]);
					expect(response).to.matchApiSchema();
				});
		});
	});

	describe('probes connected', () => {
		it('should not detect probes if they are not ready', async () => {
			nockGeoIpProviders();

			await addFakeProbe();

			await requestAgent.get('/v1/probes')
				.send()
				.expect(200)
				.expect((response) => {
					expect(response.body).to.deep.equal([]);
					expect(response).to.matchApiSchema();
				});
		});

		it('should detect 4 probes in "ready: true" status', async () => {
			nockGeoIpProviders({ ip2location: 'argentina', ipmap: 'argentina', maxmind: 'argentina', ipinfo: 'argentina', fastly: 'argentina' });
			nockGeoIpProviders();
			nockGeoIpProviders({ ip2location: 'newYork', ipmap: 'argentina', maxmind: 'newYork', ipinfo: 'newYork', fastly: 'newYork' });
			nockGeoIpProviders({ ip2location: 'washington', ipmap: 'argentina', maxmind: 'default', ipinfo: 'washington', fastly: 'newYork' });

			const probe1 = await addFakeProbe();
			const probe2 = await addFakeProbe();
			const probe3 = await addFakeProbe();
			const probe4 = await addFakeProbe();
			probe1.emit('probe:status:update', 'ready');
			probe2.emit('probe:status:update', 'ready');
			probe3.emit('probe:status:update', 'ready');
			probe4.emit('probe:status:update', 'ready');

			await waitForProbesUpdate();

			await requestAgent.get('/v1/probes')
				.send()
				.expect(200)
				.expect((response) => {
					expect(response.body).to.deep.equal([
						{
							version: '0.52.0',
							location: {
								continent: 'SA',
								region: 'South America',
								country: 'AR',
								state: null,
								city: 'Buenos Aires',
								asn: 61004,
								latitude: -34.61,
								longitude: -58.38,
								network: 'InterBS S.R.L. (BAEHOST)',
							},
							tags: [],
							resolvers: [],
						},
						{
							version: '0.52.0',
							location: {
								continent: 'NA',
								region: 'Northern America',
								country: 'US',
								state: 'TX',
								city: 'Dallas',
								asn: 20004,
								latitude: 32.78,
								longitude: -96.81,
								network: 'The Constant Company',
							},
							tags: [ 'datacenter-network' ],
							resolvers: [],
						},
						{
							version: '0.52.0',
							location: {
								continent: 'NA',
								region: 'Northern America',
								country: 'US',
								state: 'NY',
								city: 'New York',
								asn: 80004,
								latitude: 40.71,
								longitude: -74.01,
								network: 'The Constant Company',
							},
							tags: [ 'datacenter-network' ],
							resolvers: [],
						},
						{
							version: '0.52.0',
							location: {
								asn: 701,
								city: 'Washington',
								continent: 'NA',
								country: 'US',
								latitude: 38.90,
								longitude: -77.04,
								network: 'Verizon',
								region: 'Northern America',
								state: 'DC',
							},
							tags: [ 'eyeball-network' ],
							resolvers: [],
						},
					]);

					expect(response).to.matchApiSchema();
				});
		});

		it('should detect only "ready" probes and filter out other', async () => {
			nockGeoIpProviders({ ip2location: 'argentina', ipmap: 'argentina', maxmind: 'argentina', ipinfo: 'argentina', fastly: 'argentina' });
			nockGeoIpProviders();

			const probe1 = await addFakeProbe();
			await addFakeProbe();
			probe1.emit('probe:status:update', 'ready');
			await waitForProbesUpdate();

			await requestAgent.get('/v1/probes')
				.send()
				.expect(200)
				.expect((response) => {
					expect(response.body).to.deep.equal([{
						version: '0.52.0',
						location: {
							continent: 'SA',
							region: 'South America',
							country: 'AR',
							state: null,
							city: 'Buenos Aires',
							asn: 61004,
							latitude: -34.61,
							longitude: -58.38,
							network: 'InterBS S.R.L. (BAEHOST)',
						},
						tags: [],
						resolvers: [],
					}]);

					expect(response).to.matchApiSchema();
				});
		});

		it('should add extra info if admin key is provided', async () => {
			nockGeoIpProviders({ ip2location: 'argentina', ipmap: 'argentina', maxmind: 'argentina', ipinfo: 'argentina', fastly: 'argentina' });

			const probe = await addFakeProbe();
			probe.emit('probe:status:update', 'ready');
			await waitForProbesUpdate();

			await requestAgent.get('/v1/probes?adminkey=admin')
				.send()
				.expect(200)
				.expect((response) => {
					expect(response.body[0]).to.deep.equal({
						version: '0.52.0',
						isIPv4Supported: false,
						isIPv6Supported: false,
						host: expectedHost,
						ipAddress: '1.2.3.4',
						altIpAddresses: [],
						isHardware: false,
						hardwareDevice: null,
						hardwareDeviceFirmware: null,
						uuid: '11111111-1111-4111-8111-111111111111',
						nodeVersion: 'v18.17.0',
						isProxy: false,
						location: {
							continent: 'SA',
							region: 'South America',
							country: 'AR',
							state: null,
							city: 'Buenos Aires',
							asn: 61004,
							latitude: -34.61,
							longitude: -58.38,
							network: 'InterBS S.R.L. (BAEHOST)',
						},
						stats: { cpu: { load: [] }, jobs: { count: 0 } },
						hostInfo: {
							totalMemory: 1e9,
							totalDiskSize: 2e3,
							availableDiskSpace: 1e3,
							imageNodeVersion: 'v22.23.4',
							debianVersion: '12.15',
							arch: 'x64',
						},
						status: 'ready',
						tags: [],
						resolvers: [],
					});

					expect(response.body[0].ipAddress).to.be.a('string');
					expect(response).to.matchApiSchema();
				});
		});

		it('should add hardware info if admin key is provided and there is hardware info', async () => {
			nockGeoIpProviders({ ip2location: 'argentina', ipmap: 'argentina', maxmind: 'argentina', ipinfo: 'argentina', fastly: 'argentina' });

			const probe = await addFakeProbe({}, { query: { isHardware: 'true', hardwareDevice: 'v1' } });
			probe.emit('probe:status:update', 'ready');
			await waitForProbesUpdate();

			await requestAgent.get('/v1/probes?adminkey=admin')
				.send()
				.expect(200)
				.expect((response) => {
					expect(response.body[0]).to.deep.include({
						isHardware: true,
						hardwareDevice: 'v1',
					});

					expect(response.body[0].ipAddress).to.be.a('string');
					expect(response).to.matchApiSchema();
				});
		});

		describe('adopted probes', () => {
			before(async () => {
				const user = await createUser(dashboardClient, { status: 'active', github_username: 'jimaek' });

				await dashboardClient(PROBES_TABLE).insert({
					id: randomUUID(),
					account_id: user.accountId,
					lastSyncDate: new Date(),
					ip: '1.2.3.4',
					uuid: '11111111-1111-4111-8111-111111111111',
					tags: '[{"prefix":"jimaek","value":"dashboardtag1"}]',
					status: 'ready',
					isIPv4Supported: false,
					isIPv6Supported: false,
					version: '0.26.0',
					nodeVersion: 'v18.14.2',
					country: 'AR',
					countryName: 'Argentina',
					continent: 'SA',
					continentName: 'South America',
					region: 'South America',
					city: 'Cordoba',
					latitude: -31.41,
					longitude: -64.18,
					network: 'InterBS S.R.L. (BAEHOST)',
					asn: 61004,
					allowedCountries: '["AR"]',
					settings: JSON.stringify({ meteredConnection: false }),
					customLocation: JSON.stringify({
						country: 'AR',
						city: 'Cordoba',
						latitude: -31.41,
						longitude: -64.18,
						state: null,
					}),
				});

				await getIoContext().probeOverride.fetchDashboardData();
			});

			after(async () => {
				await dashboardClient(PROBES_TABLE).where({ city: 'Cordoba' }).delete();
				await dashboardClient('directus_users').delete();
			});

			it('should update probes data', async () => {
				nockGeoIpProviders({ ip2location: 'argentina', ipmap: 'argentina', maxmind: 'argentina', ipinfo: 'argentina', fastly: 'argentina' });
				const probe = await addFakeProbe();
				probe.emit('probe:status:update', 'ready');
				await waitForProbesUpdate();

				await requestAgent.get('/v1/probes')
					.send()
					.expect(200)
					.expect((response) => {
						expect(response.body[0]).to.deep.equal({
							version: '0.52.0',
							location: {
								continent: 'SA',
								region: 'South America',
								country: 'AR',
								state: null,
								city: 'Cordoba',
								latitude: -31.41,
								longitude: -64.18,
								asn: 61004,
								network: 'InterBS S.R.L. (BAEHOST)',
							},
							tags: [ 'u-jimaek:dashboardtag1' ],
							resolvers: [],
						});

						expect(response).to.matchApiSchema();
					});
			});

			it('should send updated settings to the probe', async () => {
				nockGeoIpProviders({ ip2location: 'argentina', ipmap: 'argentina', maxmind: 'argentina', ipinfo: 'argentina', fastly: 'argentina' });

				await dashboardClient(PROBES_TABLE)
					.where({ uuid: '11111111-1111-4111-8111-111111111111' })
					.update({ settings: JSON.stringify({ meteredConnection: true }) });

				await getIoContext().adoptedProbes.fetchDProbes();

				let resolveInitialSettings!: (settings: unknown) => void;
				const initialSettings = new Promise((resolve) => { resolveInitialSettings = resolve; });
				const probe = await addFakeProbe({ 'api:settings:update': resolveInitialSettings });
				const settings = await initialSettings;

				expect(settings).to.deep.equal({ meteredConnection: true });

				const serverSocket = getIoContext().io.of(PROBES_NAMESPACE).sockets.get(probe.id!);
				const settingsUpdate = new Promise<void>(resolve => serverSocket!.once('probe:settings:update', resolve));
				probe.emit('probe:settings:update', settings);
				await settingsUpdate;

				const [ updatedProbe ] = await getIoContext().syncedProbeList.fetchProbes();
				expect(updatedProbe?.settings).to.deep.equal({ meteredConnection: true });
			});
		});

		describe('probes adopted by an org', () => {
			const orgId = randomUUID();
			const uuid = '22222222-2222-4222-8222-222222222222';

			before(async () => {
				const org = await createOrg(dashboardClient, { id: orgId, name: 'acme', deprecated_prefix: 'old-acme', public_probes: true });

				await dashboardClient(PROBES_TABLE).insert({
					id: randomUUID(),
					account_id: org.accountId,
					lastSyncDate: new Date(),
					uuid,
					status: 'ready',
					version: '0.26.0',
					nodeVersion: 'v18.14.2',
					country: 'AR',
					countryName: 'Argentina',
					continent: 'SA',
					continentName: 'South America',
					region: 'South America',
					city: 'Cordoba',
					latitude: -31.41,
					longitude: -64.18,
					network: 'InterBS S.R.L. (BAEHOST)',
					asn: 61004,
					allowedCountries: '["AR"]',
				});

				await getIoContext().adoptedProbes.fetchDProbes();
			});

			after(async () => {
				await dashboardClient(PROBES_TABLE).where({ uuid }).delete();
				await dashboardClient('gp_accounts').where({ org: orgId }).delete();
				await dashboardClient('gp_orgs').where({ id: orgId }).delete();
			});

			it('should use the org name and the deprecated prefix of the org', () => {
				const dProbe = getIoContext().adoptedProbes.getByUuid(uuid);

				expect(dProbe?.defaultPrefix).to.equal('acme');
				expect(dProbe?.deprecatedPrefix).to.equal('old-acme');
			});
		});

		describe('probes adopted by a suspended user', () => {
			before(async () => {
				const user = await createUser(dashboardClient, { status: 'suspended', github_username: 'jimaek' });

				await dashboardClient(PROBES_TABLE).insert({
					id: randomUUID(),
					account_id: user.accountId,
					lastSyncDate: new Date(),
					ip: '1.2.3.4',
					uuid: '11111111-1111-4111-8111-111111111111',
					tags: '[{"prefix":"jimaek","value":"dashboardtag1"}]',
					status: 'ready',
					isIPv4Supported: false,
					isIPv6Supported: false,
					version: '0.26.0',
					nodeVersion: 'v18.14.2',
					country: 'AR',
					countryName: 'Argentina',
					continent: 'SA',
					continentName: 'South America',
					region: 'South America',
					city: 'Cordoba',
					latitude: -31.41,
					longitude: -64.18,
					network: 'InterBS S.R.L. (BAEHOST)',
					asn: 61004,
					allowedCountries: '["AR"]',
					customLocation: JSON.stringify({
						country: 'AR',
						city: 'Cordoba',
						latitude: -31.41,
						longitude: -64.18,
						state: null,
					}),
				});

				await getIoContext().probeOverride.fetchDashboardData();
			});

			after(async () => {
				await dashboardClient(PROBES_TABLE).where({ city: 'Cordoba' }).delete();
				await dashboardClient('directus_users').delete();
			});

			it('should ignore the custom location and tags', async () => {
				nockGeoIpProviders({ ip2location: 'argentina', ipmap: 'argentina', maxmind: 'argentina', ipinfo: 'argentina', fastly: 'argentina' });
				const probe = await addFakeProbe();
				probe.emit('probe:status:update', 'ready');
				await waitForProbesUpdate();

				await requestAgent.get('/v1/probes')
					.send()
					.expect(200)
					.expect((response) => {
						expect(response.body[0]).to.deep.equal({
							version: '0.52.0',
							location: {
								continent: 'SA',
								region: 'South America',
								country: 'AR',
								state: null,
								city: 'Buenos Aires',
								latitude: -34.61,
								longitude: -58.38,
								asn: 61004,
								network: 'InterBS S.R.L. (BAEHOST)',
							},
							tags: [],
							resolvers: [],
						});

						expect(response).to.matchApiSchema();
					});
			});
		});
	});
});
