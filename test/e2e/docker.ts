import Docker from 'dockerode';
import config from 'config';

import { scopedLogger } from '../../src/lib/logger.js';

const logger = scopedLogger('docker-manager');

class DockerManager {
	docker: Docker;

	private lastLogTimestamp: number = 0;

	constructor () {
		this.docker = new Docker();
	}

	public async createApiContainer () {
		const dashboardDbConnectionHost = config.get<string>('dashboardDb.connection.host').replace('localhost', 'host.docker.internal');
		const measurementStoreDbConnectionHost = config.get<string>('measurementStoreDb.connection.host').replace('localhost', 'host.docker.internal');
		const timeSeriesDbConnectionHost = config.get<string>('timeSeriesDb.connection.host').replace('localhost', 'host.docker.internal');
		const processes = config.get<string>('server.processes');

		const redisUrls = [
			'redis.standalonePersistent.url',
			'redis.standalonePersistentNoEviction.url',
			'redis.standaloneNonPersistent.url',
			'redis.clusterMeasurements.nodes.0',
			'redis.clusterMeasurements.nodes.1',
			'redis.clusterMeasurements.nodes.2',
		].map(key => config.get<string>(key).replace('localhost', 'host.docker.internal'));

		// docker run -e [...] --name globalping-api-e2e globalping-api-e2e
		const container = await this.docker.createContainer({
			Image: 'globalping-api-e2e',
			name: 'globalping-api-e2e',
			Env: [
				'NODE_ENV=test',
				'TEST_MODE=e2e',
				'NEW_RELIC_ENABLED=false',
				`REDIS_STANDALONE_PERSISTENT_URL=${redisUrls[0]}`,
				`REDIS_STANDALONE_PERSISTENT_NO_EVICTION_URL=${redisUrls[1]}`,
				`REDIS_STANDALONE_NON_PERSISTENT_URL=${redisUrls[2]}`,
				`REDIS_CLUSTER_MEASUREMENTS_NODES_0=${redisUrls[3]}`,
				`REDIS_CLUSTER_MEASUREMENTS_NODES_1=${redisUrls[4]}`,
				`REDIS_CLUSTER_MEASUREMENTS_NODES_2=${redisUrls[5]}`,
				`REDIS_SHARED_OPTIONS_PASSWORD=${config.get<string>('redis.sharedOptions.password')}`,
				'DATA_DOMAIN_BLACKLIST_PATH=data/DOMAIN_BLACKLIST_E2E.json',
				'DATA_IP_BLACKLIST_PATH=data/IP_BLACKLIST_E2E.json',
				`DASHBOARD_DB_CONNECTION_HOST=${dashboardDbConnectionHost}`,
				`MEASUREMENT_STORE_DB_CONNECTION_HOST=${measurementStoreDbConnectionHost}`,
				`TIME_SERIES_DB_CONNECTION_HOST=${timeSeriesDbConnectionHost}`,
				`SERVER_PROCESSES=${processes}`,
				`MEASUREMENT_TIMEOUT=5`,
				`ADOPTED_PROBES_SYNC_INTERVAL=2000`,
				`ADMIN_DATA_SYNC_INTERVAL=2000`,
				`RECONNECT_PROBES_DELAY=0`,
			],
			HostConfig: {
				PortBindings: {
					'80/tcp': [{ HostPort: '80' }],
				},
				ExtraHosts: [ 'host.docker.internal:host-gateway' ],
			},
		});

		await container.start({});
		await this.attachLogs(container);
	}

	public async createProbeContainer () {
		const hostIp = await this.getHostIp();

		// docker run -e API_HOST=ws://172.17.0.1:80 -e API_HTTP_HOST=http://172.17.0.1:80/v1 --name globalping-probe-e2e globalping-probe-e2e
		const container = await this.docker.createContainer({
			Image: 'globalping-probe-e2e',
			name: 'globalping-probe-e2e',
			Env: [
				`API_HOST=ws://${hostIp}:80`,
				`API_HTTP_HOST=http://${hostIp}:80/v1`,
				'GP_ADOPTION_TOKEN=telimyn6kx7kppcp5uuk3xfwsgsjqoxb',
			],
			HostConfig: {
				ExtraHosts: [ 'host.docker.internal:host-gateway' ],
				Dns: [ '1.1.1.1' ],
			},
		});

		await container.start({});
		await this.attachLogs(container);
	}

	public async removeProbeContainer () {
		const { container } = await this.getContainer('globalping-probe-e2e');

		if (!container) {
			return;
		}

		await container.remove({ force: true });
	}

	public async removeApiContainer () {
		const { container } = await this.getContainer('globalping-api-e2e');

		if (!container) {
			return;
		}

		await container.remove({ force: true });
	}

	public async stopProbeContainer ({ kill }: { kill: boolean } = { kill: true }) {
		const { container, state } = await this.getContainer('globalping-probe-e2e');

		if (!container || state === 'exited') {
			return;
		}

		try {
			if (kill) {
				await container.kill();
			} else {
				await container.stop();
			}
		} catch (error) {
			const statusCode = Number((error as { statusCode?: number })?.statusCode ?? 0);

			if (statusCode === 304 || statusCode === 404 || statusCode === 409) {
				return;
			}

			throw error;
		}
	}

	public async startProbeContainer () {
		const { container, state } = await this.getContainer('globalping-probe-e2e');

		if (!container || state === 'running') {
			return;
		}

		await container.start({});
		await this.attachLogs(container);
	}

	private async attachLogs (container: Docker.Container) {
		const stream = await container.logs({
			follow: true,
			stdout: true,
			stderr: true,
			since: this.lastLogTimestamp,
		});
		stream.on('close', () => this.lastLogTimestamp = Math.floor(Date.now() / 1000));

		container.modem.demuxStream(stream, process.stdout, process.stderr);
	}

	// The probe resolver does not read the hosts file, so the API hosts are IPs.
	private async getHostIp () {
		const { IPAM } = await this.docker.getNetwork('bridge').inspect() as { IPAM: { Config: { Gateway: string }[] } };
		return IPAM.Config[0]!.Gateway;
	}

	private async getContainer (name: string): Promise<{ container: Docker.Container | null; state: string | null }> {
		const containers = await this.docker.listContainers({ all: true });
		const containerInfo = containers.find(c => c.Names.includes(`/${name}`));

		if (!containerInfo) {
			logger.warn('Container not found:');
			return { container: null, state: null };
		}

		return { container: this.docker.getContainer(containerInfo.Id), state: containerInfo.State };
	}
}

export const docker = new DockerManager();
