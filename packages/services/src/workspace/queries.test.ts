import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

const isolated = vi.hoisted(() => ({
  client: undefined as import('@electric-sql/pglite').PGlite | undefined,
}));

vi.mock('@testdog/database', async () => {
  const result = await (
    await import('@testdog/services/testing/testDatabase')
  ).createTestDatabase();

  isolated.client = result.client;

  return { db: result.db };
});
import { LOCAL_WORKSPACE_ID } from '@testdog/services/shared/ownership';
import { listRunPage, listTestPage, workspaceStats } from '@testdog/services/workspace/queries';
import { createRun } from '@testdog/services/runs/submission';
import { getRun } from '@testdog/services/runs/repository';
import { saveTest } from '@testdog/services/test-cases/repository';
import { readPage } from '@testdog/services/shared/pagination';
import { listBrowserLogs } from '@testdog/services/runs/logs';
import { db } from '@testdog/database';
import { runBrowserLogs, testRuns } from '@testdog/database/schema';
import { eq } from 'drizzle-orm';

const page = (query = '') => readPage(new Request(`http://localhost/api/runs?${query}`));

beforeEach(async () => {
  await isolated.client!.exec('TRUNCATE test_runs, test_cases CASCADE');
});
afterAll(() => isolated.client!.close());
const input = { name: 'Login', url: 'https://example.com', goal: 'Click login', tags: ['SMOKE'] };

it('uses target URLs consistently in historical detail, summaries and search', async () => {
  const native = await createRun(
    {
      case: 'Native snapshot',
      target: {
        platform: 'ios',
        appId: 'com.example.app',
        deviceProfileId: 'phone',
      },
    },
    undefined,
    LOCAL_WORKSPACE_ID,
  );
  const web = await createRun(
    { case: 'Web snapshot', url: 'https://example.com/current' },
    undefined,
    LOCAL_WORKSPACE_ID,
  );

  expect((await getRun(native.id, { userId: LOCAL_WORKSPACE_ID })).url).toBe('');
  expect((await getRun(web.id, { userId: LOCAL_WORKSPACE_ID })).url).toBe(
    'https://example.com/current',
  );
  const summaries = (await listRunPage(page(), LOCAL_WORKSPACE_ID)).runs;

  expect(summaries.find((run) => run.id === native.id)?.url).toBe('');
  expect(summaries.find((run) => run.id === web.id)?.url).toBe('https://example.com/current');
  expect((await listRunPage(page('q=stale'), LOCAL_WORKSPACE_ID)).runs).toHaveLength(0);
  expect(
    (await listRunPage(page('q=current'), LOCAL_WORKSPACE_ID)).runs.map((run) => run.id),
  ).toEqual([web.id]);
});

it('preserves microsecond cursor precision and does not duplicate or skip tied timestamps', async () => {
  const runs = await Promise.all(
    Array.from({ length: 4 }, (_, i) =>
      createRun({ case: `Run ${i}`, url: input.url }, undefined, LOCAL_WORKSPACE_ID),
    ),
  );

  for (const [i, run] of runs.entries())
    await isolated.client!.query('UPDATE test_runs SET "startedAt" = $1 WHERE id = $2', [
      `2026-10-10T00:00:00.00000${i > 1 ? 2 : 1}Z`,
      run.id,
    ]);
  const first = await listRunPage(page('limit=1'), LOCAL_WORKSPACE_ID);
  const second = await listRunPage(page(`limit=1&cursor=${first.nextCursor}`), LOCAL_WORKSPACE_ID);
  const third = await listRunPage(page(`limit=1&cursor=${second.nextCursor}`), LOCAL_WORKSPACE_ID);
  const fourth = await listRunPage(page(`limit=1&cursor=${third.nextCursor}`), LOCAL_WORKSPACE_ID);

  expect(
    new Set([...first.runs, ...second.runs, ...third.runs, ...fourth.runs].map((run) => run.id))
      .size,
  ).toBe(4);
  expect(fourth.nextCursor).toBeNull();
});
it('filters by latest case status, independently returns latest runs and keeps global statistics', async () => {
  const test = await saveTest(input, undefined, LOCAL_WORKSPACE_ID);
  const untouched = await saveTest({ ...input, name: 'Unrun' }, undefined, LOCAL_WORKSPACE_ID);
  const old = await createRun({ testId: test.id }, undefined, LOCAL_WORKSPACE_ID);

  await db
    .update(testRuns)
    .set({ status: 'failed', startedAt: '2026-10-09T00:00:00Z' })
    .where(eq(testRuns.id, old.id));
  const latest = await createRun({ testId: test.id }, undefined, LOCAL_WORKSPACE_ID);

  await db.update(testRuns).set({ status: 'passed' }).where(eq(testRuns.id, latest.id));
  const cases = await listTestPage(page('limit=1&q=smoke&status=passed'), LOCAL_WORKSPACE_ID);

  expect(cases.tests.map((test) => test.id)).toEqual([test.id]);
  expect(cases.latestRuns.map((run) => run.id)).toEqual([latest.id]);
  expect((await listTestPage(page('status=failed'), LOCAL_WORKSPACE_ID)).tests).toEqual([]);
  expect(
    (await listTestPage(page('status=none'), LOCAL_WORKSPACE_ID)).tests.map((test) => test.id),
  ).toEqual([untouched.id]);
  expect(
    (await listRunPage(page('status=failed'), LOCAL_WORKSPACE_ID)).runs.map((run) => run.id),
  ).toEqual([old.id]);
  expect(await workspaceStats(LOCAL_WORKSPACE_ID)).toMatchObject({
    testCount: 2,
    runCount: 2,
    counts: { passed: 1, failed: 1 },
  });
});
it('searches literal wildcard characters and rejects malformed page inputs', async () => {
  const match = await createRun(
    { case: '100%_done', url: input.url },
    undefined,
    LOCAL_WORKSPACE_ID,
  );
  const other = await createRun(
    { case: '100xyzdone', url: input.url },
    undefined,
    LOCAL_WORKSPACE_ID,
  );

  await db.update(testRuns).set({ name: '100%_done' }).where(eq(testRuns.id, match.id));
  await db.update(testRuns).set({ name: '100xyzdone' }).where(eq(testRuns.id, other.id));
  expect((await listRunPage(page('q=%25_'), LOCAL_WORKSPACE_ID)).runs.map((run) => run.id)).toEqual(
    [match.id],
  );
  expect(() => page('cursor=bad')).toThrow('游标');
  expect(() => page('limit=1000000')).toThrow('分页');
  await expect(listTestPage(page('status=wrong'), LOCAL_WORKSPACE_ID)).rejects.toThrow('状态');
});
it('returns all logs with server filters and leaves normal details light', async () => {
  const run = await createRun({ case: 'Logs', url: input.url }, undefined, LOCAL_WORKSPACE_ID);
  const base = {
    at: '2026-10-10T00:00:00Z',
    elapsedMs: 10,
    pageId: 'page-1',
    pageUrl: input.url,
    kind: 'console' as const,
    level: 'error' as const,
    message: 'broken',
  };
  const firstLog = { ...base, id: randomUUID() };
  const durable = { ...base, id: randomUUID(), elapsedMs: 20 };

  await db.insert(runBrowserLogs).values([
    { id: firstLog.id, runId: run.id, data: firstLog },
    { id: durable.id, runId: run.id, data: durable },
    {
      id: randomUUID(),
      runId: run.id,
      data: { ...base, id: randomUUID(), kind: 'network', status: 200 },
    },
  ]);
  const additional = Array.from({ length: 60 }, (_, index) => ({
    ...base,
    id: randomUUID(),
    elapsedMs: 100 + index,
    level: 'log',
    message: `entry ${index}`,
  }));

  await db
    .insert(runBrowserLogs)
    .values(additional.map((data) => ({ id: data.id, runId: run.id, data })));
  const request = (query: string) =>
    new Request(`http://localhost/api/runs/${run.id}/logs?kind=console&${query}`);
  const first = await listBrowserLogs(run.id, request('errors=true'), LOCAL_WORKSPACE_ID);

  expect(first).toEqual({ logs: [firstLog, durable] });
  expect((await listBrowserLogs(run.id, request('untilMs=15'), LOCAL_WORKSPACE_ID)).logs).toEqual([
    firstLog,
  ]);
  expect((await listBrowserLogs(run.id, request('q=absent'), LOCAL_WORKSPACE_ID)).logs).toEqual([]);
  expect(await getRun(run.id, { userId: LOCAL_WORKSPACE_ID })).not.toHaveProperty('browserLogs');
  expect(
    (
      await listBrowserLogs(
        run.id,
        new Request(`http://localhost/api/runs/${run.id}/logs?kind=all`),
        LOCAL_WORKSPACE_ID,
      )
    ).logs.map((log) => log.kind),
  ).toEqual(['console', 'console', 'network', ...additional.map(() => 'console')]);
});
it('list and detail reads never reclaim an expired execution', async () => {
  const run = await createRun({ case: 'Read only', url: input.url }, undefined, LOCAL_WORKSPACE_ID);

  await db
    .update(testRuns)
    .set({ status: 'running', leaseUntil: '2020-01-01T00:00:00Z' })
    .where(eq(testRuns.id, run.id));
  expect((await getRun(run.id, { userId: LOCAL_WORKSPACE_ID })).status).toBe('running');
  expect((await listRunPage(page(), LOCAL_WORKSPACE_ID)).runs[0].status).toBe('running');
});
