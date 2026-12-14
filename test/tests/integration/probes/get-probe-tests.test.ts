import { expect } from 'chai';
import config from 'config';
import type { JWTPayload } from 'jose';
import _ from 'lodash';
import request, { type Agent } from 'supertest';
import * as sinon from 'sinon';
import type { AuthenticateOptions } from '../../../../src/lib/http/middleware/authenticate.js';
import type { Adoption } from '../../../../src/lib/override/adopted-probes.js';
import { dashboardClient, timeSeriesClient } from '../../../../src/lib/sql/client.js';
import { createOrg, createUser } from '../../../utils/fixtures.js';
import { getIoContext, getTestServer } from '../../../utils/server.js';
import { getSignedJwt } from '../../../utils/session.js';

const sessionConfig = config.get<AuthenticateOptions['session']>('server.session');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Run = { timestamp: number; measurementId: string; testId: number; testType: string; outcome: string };

describe('Get Probe Tests', () => {
	let requestAgent: Agent;
	let sandbox: sinon.SinonSandbox;
	let getByIdStub: sinon.SinonStub;
	let now: number;
	let user: { id: string; accountId: string };
	let viewerOrg: { id: string; accountId: string };
	let mockAdoption: Adoption;

	const PROBE_ID = 'mock-probe-id';
	const PROBE_UUID = '6a1c3b0e-58d2-4f7a-9c4e-0b2d7e1f3a55';
	const OTHER_PROBE_UUID = 'c3f0a9d4-2b6e-4d18-8a71-5e9b0c4d2f66';

	const getCookie = async (payload: JWTPayload) => `${sessionConfig.cookieName}=${await getSignedJwt(payload)}`;
	const getOwnerCookie = () => getCookie({ id: user.id, user_account_id: user.accountId, app_access: true });

	const insertRuns = (runs: Run[], probeUuid = PROBE_UUID) => timeSeriesClient('probe_test_run').insert(runs.map(run => ({ ...run, probeUuid, timestamp: new Date(run.timestamp) })));
	const toTest = (run: Run) => ({ ...run, timestamp: new Date(run.timestamp).toISOString() });
	const toCursor = (run: Run) => `${run.timestamp}_${run.measurementId}`;

	before(async () => {
		user = await createUser(dashboardClient);
		viewerOrg = await createOrg(dashboardClient, { members: [{ userId: user.id, role: 'viewer' }] });
		mockAdoption = { id: PROBE_ID, uuid: PROBE_UUID, accountId: user.accountId } as Adoption;
		requestAgent = request(await getTestServer());
	});

	beforeEach(async () => {
		await timeSeriesClient('probe_test_run').delete();
		sandbox = sinon.createSandbox();
		getByIdStub = sandbox.stub(getIoContext().adoptedProbes, 'getById').returns(mockAdoption);

		// The three day window is evaluated by the database, so the times of the runs are derived from its clock.
		const { rows } = await timeSeriesClient.raw<{ rows: [{ now: Date }] }>('SELECT now() AS "now"');
		now = rows[0].now.getTime();
	});

	afterEach(() => {
		sandbox.restore();
	});

	it('returns tests only to the probe owner, a viewer of its org or a directus admin', async () => {
		await insertRuns([{ timestamp: now - MINUTE, measurementId: 'measurement1', testId: 0, testType: 'ping', outcome: 'finished' }]);

		const ownerCookie = await getOwnerCookie();
		const adminCookie = await getCookie({ id: 'admin-user', admin_access: true, app_access: true });
		const otherCookie = await getCookie({ id: 'other-user', app_access: true });
		const noAccessCookie = await getCookie({ id: user.id, app_access: false });

		for (const cookie of [ ownerCookie, adminCookie ]) {
			const response = await requestAgent.get(`/v1/probes/${PROBE_ID}/tests`).set('Cookie', cookie).send().expect(200);
			expect(response.body.tests).to.have.length(1);
		}

		for (const cookie of [ otherCookie, noAccessCookie ]) {
			await requestAgent.get(`/v1/probes/${PROBE_ID}/tests`).set('Cookie', cookie).send().expect(404);
		}

		await requestAgent.get(`/v1/probes/${PROBE_ID}/tests`).send().expect(404);

		getByIdStub.returns({ ...mockAdoption, accountId: viewerOrg.accountId });
		const viewerCookie = await getCookie({ id: user.id, app_access: true, active_account_id: viewerOrg.accountId, active_account_role: 'viewer' });
		const viewerResponse = await requestAgent.get(`/v1/probes/${PROBE_ID}/tests`).set('Cookie', viewerCookie).send().expect(200);
		expect(viewerResponse.body.tests).to.have.length(1);

		getByIdStub.returns(null);
		await requestAgent.get('/v1/probes/nonexistent/tests').set('Cookie', adminCookie).send().expect(404);
	});

	it('returns the tests of the probe from the last three days newest first', async () => {
		const runs: Run[] = [
			{ timestamp: now - MINUTE, measurementId: 'measurement3', testId: 0, testType: 'ping', outcome: 'finished' },
			{ timestamp: now - 2 * HOUR - 123, measurementId: 'measurement2', testId: 3, testType: 'http', outcome: 'failedTarget' },
			{ timestamp: now - 3 * DAY + HOUR, measurementId: 'measurement1', testId: 1, testType: 'dns', outcome: 'timedOut' },
		];

		await insertRuns([ runs[1]!, runs[2]!, runs[0]! ]);
		await insertRuns([{ timestamp: now - 3 * DAY - MINUTE, measurementId: 'measurement0', testId: 0, testType: 'ping', outcome: 'finished' }]);
		await insertRuns([{ timestamp: now - MINUTE, measurementId: 'measurement4', testId: 0, testType: 'ping', outcome: 'finished' }], OTHER_PROBE_UUID);

		await requestAgent.get(`/v1/probes/${PROBE_ID}/tests`).set('Cookie', await getOwnerCookie()).send().expect(200).expect({
			tests: runs.map(toTest),
			cursor: toCursor(runs[2]!),
			hasOlder: false,
		});
	});

	it('filters the tests by outcomes and types', async () => {
		const runs: Run[] = [
			{ timestamp: now - MINUTE, measurementId: 'measurement6', testId: 0, testType: 'ping', outcome: 'finished' },
			{ timestamp: now - 2 * MINUTE, measurementId: 'measurement5', testId: 0, testType: 'ping', outcome: 'failedTarget' },
			{ timestamp: now - 3 * MINUTE, measurementId: 'measurement4', testId: 0, testType: 'dns', outcome: 'failedResolver' },
			{ timestamp: now - 4 * MINUTE, measurementId: 'measurement3', testId: 0, testType: 'http', outcome: 'failedInternal' },
			{ timestamp: now - 5 * MINUTE, measurementId: 'measurement2', testId: 0, testType: 'mtr', outcome: 'timedOut' },
			{ timestamp: now - 6 * MINUTE, measurementId: 'measurement1', testId: 0, testType: 'traceroute', outcome: 'finished' },
		];

		await insertRuns(runs);
		const cookie = await getOwnerCookie();

		const expectTests = async (query: string, expectedRuns: Run[]) => {
			await requestAgent.get(`/v1/probes/${PROBE_ID}/tests?${query}`).set('Cookie', cookie).send().expect(200).expect({
				tests: expectedRuns.map(toTest),
				cursor: expectedRuns.length ? toCursor(expectedRuns.at(-1)!) : null,
				hasOlder: false,
			});
		};

		await expectTests('outcomes=finished', [ runs[0]!, runs[5]! ]);
		await expectTests('outcomes=failedTarget,failedResolver,failedInternal,timedOut', runs.slice(1, 5));
		await expectTests('types=dns', [ runs[2]! ]);
		await expectTests('types=ping,traceroute,http,mtr', [ runs[0]!, runs[1]!, runs[3]!, runs[4]!, runs[5]! ]);
		await expectTests('outcomes=finished,failedTarget&types=ping', [ runs[0]!, runs[1]! ]);
		await expectTests('outcomes=finished&types=traceroute,dns', [ runs[5]! ]);
		await expectTests('outcomes=timedOut&types=ping', []);
	});

	it('pages through tests that share a timestamp', async () => {
		// Seven runs share each timestamp, so both page boundaries split a timestamp.
		const runs: Run[] = _.range(250).map(index => ({
			timestamp: now - MINUTE - Math.floor(index / 7) * 1000,
			measurementId: `measurement${index.toString().padStart(3, '0')}`,
			testId: index % 4,
			testType: 'ping',
			outcome: index < 200 ? 'finished' : 'timedOut',
		}));

		await insertRuns(runs);
		const cookie = await getOwnerCookie();

		const readPages = async (filter: string) => {
			const pages: Array<{ tests: unknown[]; cursor: string | null; hasOlder: boolean }> = [];

			do {
				const before = pages.length ? `&before=${pages.at(-1)!.cursor}` : '';
				const response = await requestAgent.get(`/v1/probes/${PROBE_ID}/tests?${filter}${before}`).set('Cookie', cookie).send().expect(200);
				pages.push(response.body);
			} while (pages.at(-1)!.hasOlder);

			return pages;
		};

		const sortedRuns = _.orderBy(runs, [ 'timestamp', 'measurementId' ], [ 'desc', 'desc' ]);
		expect(sortedRuns[99]!.timestamp).to.equal(sortedRuns[100]!.timestamp);
		expect(sortedRuns[199]!.timestamp).to.equal(sortedRuns[200]!.timestamp);

		const pages = await readPages('types=ping');
		expect(pages.map(page => page.tests.length)).to.deep.equal([ 100, 100, 50 ]);
		expect(pages.map(page => page.cursor)).to.deep.equal([ sortedRuns[99]!, sortedRuns[199]!, sortedRuns[249]! ].map(toCursor));
		expect(pages.flatMap(page => page.tests)).to.deep.equal(sortedRuns.map(toTest));

		const finishedPages = await readPages('outcomes=finished');
		expect(finishedPages.map(page => page.tests.length)).to.deep.equal([ 100, 100 ]);
		expect(finishedPages.flatMap(page => page.tests)).to.deep.equal(sortedRuns.filter(run => run.outcome === 'finished').map(toTest));
	});

	it('accepts the lowest and the highest cursor', async () => {
		await insertRuns([{ timestamp: now - MINUTE, measurementId: 'measurement1', testId: 0, testType: 'ping', outcome: 'finished' }]);
		const cookie = await getOwnerCookie();

		const lowest = await requestAgent.get(`/v1/probes/${PROBE_ID}/tests?before=1000000000000_0`).set('Cookie', cookie).send().expect(200);
		expect(lowest.body).to.deep.equal({ tests: [], cursor: null, hasOlder: false });

		const highest = await requestAgent.get(`/v1/probes/${PROBE_ID}/tests?before=9999999999999_${'z'.repeat(32)}`).set('Cookie', cookie).send().expect(200);
		expect(highest.body.tests).to.have.length(1);
	});

	it('rejects unsupported parameters, list values and cursors', async () => {
		const cookie = await getOwnerCookie();

		const queries = [
			'limit=10',
			'after=1797242400123_measurement1',
			'outcomes=',
			'outcomes=failed',
			'outcomes=assigned',
			'outcomes=finished,',
			'outcomes=,finished',
			'outcomes=finished,finished',
			'outcomes=finished,%20timedOut',
			'outcomes=Finished',
			'outcomes=finished&outcomes=timedOut',
			'types=',
			'types=icmp',
			'types=ping,',
			'types=ping,ping',
			'types=ping&types=dns',
			'before=',
			'before=measurement1',
			'before=179724240012_measurement1',
			'before=17972424001234_measurement1',
			'before=0797242400123_measurement1',
			'before=0000000000000_measurement1',
			'before=1797242400123_',
			'before=1797242400123_measurement-1',
			`before=1797242400123_${'a'.repeat(33)}`,
			'before=1797242400123_measurement1_0',
			'before=2026-12-14T10:00:00.123Z_measurement1',
		];

		for (const query of queries) {
			const response = await requestAgent.get(`/v1/probes/${PROBE_ID}/tests?${query}`).set('Cookie', cookie).send();
			expect(response.status, query).to.equal(400);
			expect(response.body.error.type, query).to.equal('validation_error');
		}
	});
});
