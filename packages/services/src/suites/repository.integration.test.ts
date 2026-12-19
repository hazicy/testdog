import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';

const fixture = vi.hoisted(() => ({
  queries: [] as string[],
  database: undefined as
    | Awaited<
        ReturnType<typeof import('@testdog/services/testing/testDatabase').createTestDatabase>
      >
    | undefined,
}));

vi.mock('@testdog/database', async () => {
  fixture.database = await (
    await import('@testdog/services/testing/testDatabase')
  ).createTestDatabase();

  const { drizzle } = await import('drizzle-orm/pglite');

  fixture.database.db = drizzle({
    client: fixture.database.client,
    logger: {
      logQuery(sql) {
        fixture.queries.push(sql);
      },
    },
  });

  return { db: fixture.database.db };
});
import { db } from '@testdog/database';
import {
  authUsers,
  testRuns,
  testCases,
  testSuites,
  suiteRuns,
  realtimeOutbox,
  workspaces,
} from '@testdog/database/schema';
import { saveTest, deleteTest, renameTest, getTest } from '@testdog/services/test-cases/repository';
import { moveTest } from './folders';
import { LOCAL_WORKSPACE_ID, ownedBy } from '@testdog/services/shared/ownership';
import { executeTeamCommand } from '@testdog/services/teams/repository';
import { listTestPage } from '@testdog/services/workspace/queries';
import { getSuiteTree, getSuite, saveSuite, listSuites, deleteSuite } from './repository';
import { startSuite, getSuiteRun, listSuiteRuns, cancelSuiteRun } from './runs';

const page = { limit: 50, q: '', status: 'all', cursor: undefined };
const alice = { id: 'alice', name: 'Alice', email: 'alice@example.com' };
const bob = { id: 'bob', name: 'Bob', email: 'bob@example.com' };
const input = (name: string) => ({
  name,
  goal: `Check ${name}`,
  url: 'https://example.com',
  tags: [],
});

function request(id: string, key = randomUUID()) {
  return new Request(`http://localhost:3000/api/suites/${id}/runs`, {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
  });
}

const aliceWorkspace = '00000000-0000-4000-8000-00000000000a';
const bobWorkspace = '00000000-0000-4000-8000-00000000000b';

beforeAll(async () => {
  await db.insert(authUsers).values([alice, bob]);
  await db
    .insert(workspaces)
    .values([
      { id: aliceWorkspace, name: 'Alice', kind: 'personal', ownerUserId: alice.id },
      { id: bobWorkspace, name: 'Bob', kind: 'personal', ownerUserId: bob.id },
    ])
    .onConflictDoNothing();
});
afterAll(async () => {
  await fixture.database?.client.close();
});

test('moves cases into one folder, validates ownership and prevents lost edits', async () => {
  const a = await saveTest(input('Login'), undefined, aliceWorkspace);
  const b = await saveTest(input('Checkout'), undefined, aliceWorkspace);
  const privateCase = await saveTest(input('Private'), undefined, bobWorkspace);
  const smoke = await saveSuite(undefined, { name: 'Smoke', testIds: [a.id] }, aliceWorkspace);
  const regression = await saveSuite(
    undefined,
    { name: 'Regression', testIds: [a.id, b.id] },
    aliceWorkspace,
  );

  expect((await getSuite(regression.id, aliceWorkspace)).tests.map((item) => item.id)).toEqual([
    a.id,
    b.id,
  ]);
  expect((await listSuites({ ...page, q: 'Smoke' }, aliceWorkspace)).suites).toMatchObject([
    { id: smoke.id, testCount: 0 },
  ]);
  await expect(getSuite(smoke.id, bobWorkspace)).rejects.toMatchObject({ status: 404 });
  await expect(
    saveSuite(undefined, { name: 'Bad', testIds: [a.id, privateCase.id] }, aliceWorkspace),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    saveSuite(smoke.id, { name: 'Bad', testIds: [privateCase.id], version: 1 }, aliceWorkspace),
  ).rejects.toMatchObject({ status: 409 });
  expect((await getSuite(smoke.id, aliceWorkspace)).name).toBe('Smoke');
  await saveSuite(smoke.id, { name: 'Smoke updated', testIds: [b.id], version: 1 }, aliceWorkspace);
  await expect(
    saveSuite(smoke.id, { name: 'Stale', testIds: [a.id], version: 1 }, aliceWorkspace),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    saveSuite(undefined, { name: 'Duplicates', testIds: [a.id, a.id] }, aliceWorkspace),
  ).rejects.toMatchObject({ status: 400 });
  expect(await db.select().from(testSuites).where(eq(testSuites.name, 'Bad'))).toHaveLength(0);
});

test('submits an atomic idempotent batch and preserves snapshots after edits and deletions', async () => {
  const a = await saveTest(input('Original A'), undefined, aliceWorkspace);
  const b = await saveTest(input('Original B'), undefined, aliceWorkspace);
  const suite = await saveSuite(
    undefined,
    { name: 'Snapshot suite', testIds: [a.id, b.id] },
    aliceWorkspace,
  );
  const key = randomUUID();
  const first = await startSuite(request(suite.id, key), suite.id, aliceWorkspace);

  expect(await startSuite(request(suite.id, key), suite.id, aliceWorkspace)).toEqual(first);
  const batch = await getSuiteRun(first.batchId, aliceWorkspace);

  expect(batch.total).toBe(2);
  expect(batch.status).toBe('queued');
  expect(batch.counts.queued).toBe(2);
  expect(new Set(batch.runs.map((run) => run.name))).toEqual(new Set(['Original A', 'Original B']));
  await expect(getSuiteRun(first.batchId, bobWorkspace)).rejects.toMatchObject({ status: 404 });
  await expect(cancelSuiteRun(first.batchId, bobWorkspace)).rejects.toMatchObject({ status: 404 });
  await saveTest(input('Changed'), a.id, aliceWorkspace);
  await saveSuite(suite.id, { name: 'Changed suite', testIds: [b.id], version: 1 }, aliceWorkspace);
  await deleteTest(a.id, aliceWorkspace);
  await deleteSuite(suite.id, aliceWorkspace);
  const history = await getSuiteRun(first.batchId, aliceWorkspace);

  expect(history.suiteId).toBeNull();
  expect(history.name).toBe('Snapshot suite');
  expect(history.runs.find((run) => run.name === 'Original A')).toMatchObject({
    testId: undefined,
  });
  expect(history.runs).toHaveLength(2);
});

test('rolls back the entire batch if creating any individual run fails', async () => {
  const a = await saveTest(input('Valid run'), undefined, aliceWorkspace);
  const b = await saveTest(input('Broken run'), undefined, aliceWorkspace);
  const suite = await saveSuite(
    undefined,
    { name: 'Rollback suite', testIds: [a.id, b.id] },
    aliceWorkspace,
  );

  await fixture.database!.client
    .exec(`CREATE FUNCTION reject_suite_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.name = 'Broken run' THEN RAISE EXCEPTION 'Simulated failure'; END IF; RETURN NEW; END; $$;
    CREATE TRIGGER reject_suite_test BEFORE INSERT ON test_runs FOR EACH ROW EXECUTE FUNCTION reject_suite_test();`);
  try {
    await expect(startSuite(request(suite.id), suite.id, aliceWorkspace)).rejects.toThrow();
    expect(await db.select().from(suiteRuns).where(eq(suiteRuns.suiteId, suite.id))).toHaveLength(
      0,
    );
    expect(await db.select().from(testRuns).where(eq(testRuns.testId, a.id))).toHaveLength(0);
  } finally {
    await fixture.database!.client.exec(
      'DROP TRIGGER reject_suite_test ON test_runs; DROP FUNCTION reject_suite_test();',
    );
  }
});

test('aggregates results and stops queued and active runs without modifying completed results', async () => {
  const cases = await Promise.all(
    ['Done', 'Failed', 'Active', 'Queued'].map((name) =>
      saveTest(input(name), undefined, aliceWorkspace),
    ),
  );
  const suite = await saveSuite(
    undefined,
    { name: 'Stop suite', testIds: cases.map((item) => item.id) },
    aliceWorkspace,
  );
  const { batchId } = await startSuite(request(suite.id), suite.id, aliceWorkspace);

  for (const [name, status] of [
    ['Done', 'passed'],
    ['Failed', 'failed'],
    ['Active', 'running'],
  ] as const)
    await db
      .update(testRuns)
      .set({ status })
      .where(and(eq(testRuns.batchId, batchId), eq(testRuns.name, name)));
  expect((await getSuiteRun(batchId, aliceWorkspace)).status).toBe('running');
  await cancelSuiteRun(batchId, aliceWorkspace);
  const batch = await getSuiteRun(batchId, aliceWorkspace);

  expect(batch.cancelRequested).toBe(true);
  expect(batch.counts).toMatchObject({ passed: 1, failed: 1, running: 1, cancelled: 1, queued: 0 });
  expect(batch.runs.find((run) => run.name === 'Active')).toMatchObject({ cancelRequested: true });
  expect(batch.runs.find((run) => run.name === 'Done')).toMatchObject({
    status: 'passed',
    cancelRequested: false,
  });
  await db
    .update(testRuns)
    .set({ status: 'cancelled' })
    .where(and(eq(testRuns.batchId, batchId), eq(testRuns.name, 'Active')));
  expect((await getSuiteRun(batchId, aliceWorkspace)).status).toBe('failed');
});

test('shares suites and batches within a team, including latest-result filters and realtime events', async () => {
  const { activeTeamId } = await executeTeamCommand(alice, { action: 'create', name: 'Suite QA' });
  const scope = activeTeamId!;
  const a = await saveTest(input('Team login'), undefined, scope);
  const suite = await saveSuite(undefined, { name: 'Team smoke', testIds: [a.id] }, scope);
  const { batchId } = await startSuite(request(suite.id), suite.id, scope);

  expect((await getSuiteRun(batchId, scope)).counts.queued).toBe(1);
  await expect(getSuite(suite.id, aliceWorkspace)).rejects.toMatchObject({ status: 404 });
  await expect(getSuite(suite.id, LOCAL_WORKSPACE_ID)).rejects.toMatchObject({ status: 404 });
  await expect(
    saveSuite(undefined, { name: 'Cross workspace', testIds: [a.id] }, aliceWorkspace),
  ).rejects.toMatchObject({ status: 409 });
  await db.update(testRuns).set({ status: 'passed' }).where(eq(testRuns.batchId, batchId));
  expect(
    (await listTestPage({ ...page, status: 'passed' }, scope)).tests.map((item) => item.id),
  ).toContain(a.id);
  expect(
    (await listTestPage({ ...page, status: 'none' }, scope)).tests.map((item) => item.id),
  ).not.toContain(a.id);
  const events = await db
    .select()
    .from(realtimeOutbox)
    .where(and(ownedBy(realtimeOutbox, scope), eq(realtimeOutbox.kind, 'suites')));

  expect(events).toHaveLength(1);
  expect(events[0].workspaceId).toBe(activeTeamId);
  const second = await startSuite(request(suite.id), suite.id, scope);
  const firstPage = await listSuiteRuns({ ...page, limit: 1 }, scope, suite.id);

  expect(firstPage.nextCursor).toBeTruthy();
  const cursor = JSON.parse(Buffer.from(firstPage.nextCursor!, 'base64url').toString());
  const secondPage = await listSuiteRuns({ ...page, limit: 1, cursor }, scope, suite.id);

  expect(new Set([firstPage.batches[0].id, secondPage.batches[0].id])).toEqual(
    new Set([batchId, second.batchId]),
  );
  expect((await listSuiteRuns(page, bobWorkspace, suite.id)).batches).toHaveLength(0);
});

test('removes deleted cases from suite membership and rejects empty-suite execution', async () => {
  const a = await saveTest(input('Removed'), undefined, aliceWorkspace);
  const suite = await saveSuite(
    undefined,
    { name: 'Empty suite', testIds: [a.id] },
    aliceWorkspace,
  );

  await deleteTest(a.id, aliceWorkspace);
  expect((await getSuite(suite.id, aliceWorkspace)).tests).toHaveLength(0);
  await expect(startSuite(request(suite.id), suite.id, aliceWorkspace)).rejects.toMatchObject({
    status: 409,
  });
});

test('runs nested folders with unique cases, validates moves and preserves history after recursive deletion', async () => {
  const a = await saveTest(input('Nested A'), undefined, aliceWorkspace);
  const b = await saveTest(input('Nested B'), undefined, aliceWorkspace);
  const root = await saveSuite(
    undefined,
    { name: 'Regression folder', testIds: [] },
    aliceWorkspace,
  );
  const one = await saveSuite(
    undefined,
    { name: 'Smoke folder', parentId: root.id, testIds: [a.id] },
    aliceWorkspace,
  );
  const two = await saveSuite(
    undefined,
    { name: 'Checkout folder', parentId: one.id, testIds: [a.id, b.id] },
    aliceWorkspace,
  );
  const parent = await getSuite(root.id, aliceWorkspace);

  expect(parent.testCount).toBe(0);
  expect(parent.totalTestCount).toBe(2);
  expect(parent.folders.map((folder) => folder.id)).toEqual([one.id]);
  await expect(
    saveSuite(
      root.id,
      { name: 'Cycle', parentId: two.id, testIds: [], version: 1 },
      aliceWorkspace,
    ),
  ).rejects.toMatchObject({ status: 409 });
  const outsider = await saveSuite(
    undefined,
    { name: 'Private parent', testIds: [] },
    bobWorkspace,
  );

  await expect(
    saveSuite(
      one.id,
      { name: 'Invalid move', parentId: outsider.id, testIds: [a.id], version: 1 },
      aliceWorkspace,
    ),
  ).rejects.toMatchObject({ status: 404 });
  const first = await startSuite(request(root.id), root.id, aliceWorkspace);

  expect((await getSuiteRun(first.batchId, aliceWorkspace)).total).toBe(2);
  const childRun = await startSuite(request(two.id), two.id, aliceWorkspace);

  await saveSuite(
    two.id,
    { name: 'Moved', parentId: null, testIds: [a.id, b.id], version: 1 },
    aliceWorkspace,
  );
  expect((await getSuite(root.id, aliceWorkspace)).totalTestCount).toBe(0);
  expect((await getSuite(two.id, aliceWorkspace)).parentId).toBeNull();
  await deleteSuite(root.id, aliceWorkspace);
  await expect(getSuite(one.id, aliceWorkspace)).rejects.toMatchObject({ status: 404 });
  expect((await getSuite(two.id, aliceWorkspace)).name).toBe('Moved');
  expect((await getSuiteRun(first.batchId, aliceWorkspace)).suiteId).toBeNull();
  expect((await getSuiteRun(childRun.batchId, aliceWorkspace)).runs).toHaveLength(2);
  expect(await db.select().from(testRuns).where(eq(testRuns.testId, a.id))).not.toHaveLength(0);
});

test('creates cases in a folder atomically, moves them and returns them to root on folder deletion', async () => {
  const first = await saveSuite(undefined, { name: 'First', testIds: [] }, aliceWorkspace);
  const second = await saveSuite(undefined, { name: 'Second', testIds: [] }, aliceWorkspace);
  const foreign = await saveSuite(undefined, { name: 'Private', testIds: [] }, bobWorkspace);
  const item = await saveTest(
    { ...input('Owned location'), folderId: first.id },
    undefined,
    aliceWorkspace,
  );

  expect((await listTestPage(page, aliceWorkspace, first.id)).tests.map((row) => row.id)).toContain(
    item.id,
  );
  expect((await listTestPage(page, aliceWorkspace, null)).tests.map((row) => row.id)).not.toContain(
    item.id,
  );
  await expect(moveTest(item.id, foreign.id, aliceWorkspace)).rejects.toMatchObject({
    status: 404,
  });
  await expect(moveTest(item.id, null, bobWorkspace)).rejects.toMatchObject({ status: 404 });
  await moveTest(item.id, second.id, aliceWorkspace);
  expect((await getSuite(first.id, aliceWorkspace)).testCount).toBe(0);
  expect((await getSuite(second.id, aliceWorkspace)).tests.map((row) => row.id)).toEqual([item.id]);
  const before = await getSuite(second.id, aliceWorkspace);

  await saveSuite(
    second.id,
    { name: 'Renamed only', parentId: null, version: before.version },
    aliceWorkspace,
  );
  expect((await getSuite(second.id, aliceWorkspace)).testCount).toBe(1);
  await deleteSuite(second.id, aliceWorkspace);
  expect((await getSuiteTree(aliceWorkspace)).rootTests.map((row) => row.id)).toContain(item.id);
  const name = 'Must roll back';

  await expect(
    saveTest({ ...input(name), folderId: foreign.id }, undefined, aliceWorkspace),
  ).rejects.toMatchObject({ status: 404 });
  expect((await listTestPage({ ...page, q: name }, aliceWorkspace)).tests).toHaveLength(0);
});

test('renaming changes only the name and respects workspace ownership', async () => {
  const item = await saveTest(input('Rename target'), undefined, aliceWorkspace);

  await saveTest(
    { ...input('Rename target'), goal: 'Newer goal from another editor' },
    item.id,
    aliceWorkspace,
  );
  await renameTest(item.id, '  Renamed  ', aliceWorkspace);
  expect(await getTest(item.id, aliceWorkspace)).toMatchObject({
    name: 'Renamed',
    goal: 'Newer goal from another editor',
  });
  await expect(renameTest(item.id, 'Intruder', bobWorkspace)).rejects.toMatchObject({
    status: 404,
  });
  await expect(renameTest(item.id, ' ', aliceWorkspace)).rejects.toMatchObject({ status: 400 });
  expect((await getTest(item.id, aliceWorkspace)).name).toBe('Renamed');
});

test('starts selected cases as one atomic, scoped and idempotent batch', async () => {
  const { startCaseBatch } = await import('@testdog/services/test-cases/batchRuns');
  const first = await saveTest(input('Batch selected first'), undefined, aliceWorkspace);
  const second = await saveTest(input('Batch selected second'), undefined, aliceWorkspace);
  const foreign = await saveTest(input('Batch private'), undefined, bobWorkspace);
  const payload = { mode: 'selected', testIds: [first.id, second.id, first.id] };
  const key = randomUUID();
  const submission = () =>
    new Request('http://localhost/api/tests/runs', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
    });
  const batch = await startCaseBatch(submission(), payload, aliceWorkspace);

  expect(await startCaseBatch(submission(), payload, aliceWorkspace)).toEqual(batch);
  const detail = await getSuiteRun(batch.batchId, aliceWorkspace);

  expect(detail.total).toBe(2);
  expect(detail.runs.map((run) => run.testId).sort()).toEqual([first.id, second.id].sort());
  await expect(getSuiteRun(batch.batchId, bobWorkspace)).rejects.toThrow();
  const before = await db.select().from(suiteRuns);

  await expect(
    startCaseBatch(
      new Request('http://localhost/api/tests/runs', { method: 'POST' }),
      { mode: 'selected', testIds: [first.id, foreign.id] },
      aliceWorkspace,
    ),
  ).rejects.toThrow('部分用例不存在');
  expect(await db.select().from(suiteRuns)).toHaveLength(before.length);
});

test('runs every filtered case beyond the first page and honors latest status and folder', async () => {
  const { startCaseBatch } = await import('@testdog/services/test-cases/batchRuns');
  const token = randomUUID();
  const ids: string[] = [];

  for (let index = 0; index < 52; index++) {
    const item = await saveTest(input(`${token} ${index}`), undefined, aliceWorkspace);

    ids.push(item.id);
  }

  await saveTest(input(token), undefined, bobWorkspace);
  const submission = () => new Request('http://localhost/api/tests/runs', { method: 'POST' });
  const filtered = { mode: 'filtered', q: token, status: 'none' };
  const firstPage = await listTestPage({ ...page, q: token, status: 'none' }, aliceWorkspace);

  expect(firstPage.tests).toHaveLength(50);
  expect(firstPage.nextCursor).toBeTruthy();
  const batch = await startCaseBatch(submission(), filtered, aliceWorkspace);
  const detail = await getSuiteRun(batch.batchId, aliceWorkspace);

  expect(detail.total).toBe(52);
  expect(detail.runs.map((run) => run.testId).sort()).toEqual(ids.sort());
  await expect(startCaseBatch(submission(), filtered, aliceWorkspace)).rejects.toThrow(
    '没有符合条件',
  );
  const folder = await saveSuite(undefined, { name: token, testIds: [ids[0]] }, aliceWorkspace);
  const failed = detail.runs.find((run) => run.testId === ids[0])!;

  await db.update(testRuns).set({ status: 'failed' }).where(eq(testRuns.id, failed.id));
  const scoped = await startCaseBatch(
    submission(),
    { mode: 'filtered', q: token, status: 'failed', folderId: folder.id },
    aliceWorkspace,
  );

  expect((await getSuiteRun(scoped.batchId, aliceWorkspace)).total).toBe(1);
  await expect(
    startCaseBatch(submission(), { mode: 'selected', testIds: [] }, aliceWorkspace),
  ).rejects.toThrow('参数无效');
  await expect(
    startCaseBatch(submission(), { mode: 'filtered', status: 'invalid' }, aliceWorkspace),
  ).rejects.toThrow('参数无效');
}, 30000);

test('moves selected cases atomically, preserves other members and returns cases to ungrouped', async () => {
  const { moveTests } = await import('./folders');
  const a = await saveTest(input('Collection A'), undefined, aliceWorkspace);
  const b = await saveTest(input('Collection B'), undefined, aliceWorkspace);
  const existing = await saveTest(input('Collection existing'), undefined, aliceWorkspace);
  const foreign = await saveTest(input('Collection foreign'), undefined, bobWorkspace);
  const source = await saveSuite(
    undefined,
    { name: 'Source collection', testIds: [a.id, b.id] },
    aliceWorkspace,
  );
  const target = await saveSuite(
    undefined,
    { name: 'Target collection', testIds: [existing.id] },
    aliceWorkspace,
  );

  await expect(moveTests([a.id, foreign.id], target.id, aliceWorkspace)).rejects.toMatchObject({
    status: 404,
  });
  expect((await getSuite(source.id, aliceWorkspace)).tests.map((test) => test.id)).toEqual([
    a.id,
    b.id,
  ]);
  await expect(moveTests([a.id, b.id], target.id, bobWorkspace)).rejects.toMatchObject({
    status: 404,
  });
  await moveTests([a.id, b.id, a.id], target.id, aliceWorkspace);
  expect((await getSuite(target.id, aliceWorkspace)).tests.map((test) => test.id)).toEqual([
    existing.id,
    ...[a.id, b.id].sort(),
  ]);
  expect((await getSuite(source.id, aliceWorkspace)).testCount).toBe(0);
  await moveTests([a.id, b.id], null, aliceWorkspace);
  expect((await getSuiteTree(aliceWorkspace)).rootTests.map((test) => test.id)).toEqual(
    expect.arrayContaining([a.id, b.id]),
  );
  expect((await getSuite(target.id, aliceWorkspace)).tests.map((test) => test.id)).toEqual([
    existing.id,
  ]);
  await expect(moveTests([], target.id, aliceWorkspace)).rejects.toMatchObject({ status: 400 });
});

test('creates a collection with selected tests in one operation and preserves members when deleted', async () => {
  const a = await saveTest(input('Create and move A'), undefined, aliceWorkspace);
  const b = await saveTest(input('Create and move B'), undefined, aliceWorkspace);
  const original = await saveSuite(
    undefined,
    { name: 'Original collection', testIds: [a.id] },
    aliceWorkspace,
  );
  const created = await saveSuite(
    undefined,
    { name: 'Created collection', parentId: null, testIds: [a.id, b.id] },
    aliceWorkspace,
  );

  expect((await getSuite(created.id, aliceWorkspace)).tests.map((test) => test.id)).toEqual([
    a.id,
    b.id,
  ]);
  expect((await getSuite(original.id, aliceWorkspace)).testCount).toBe(0);
  await deleteSuite(created.id, aliceWorkspace);
  expect((await getSuiteTree(aliceWorkspace)).rootTests.map((test) => test.id)).toEqual(
    expect.arrayContaining([a.id, b.id]),
  );
});

test('collection tree reports each case latest execution across the complete collection', async () => {
  const a = await saveTest(input('Rate A'), undefined, aliceWorkspace);
  const b = await saveTest(input('Rate B'), undefined, aliceWorkspace);
  const unrun = await saveTest(input('Rate unrun'), undefined, aliceWorkspace);
  const foreign = await saveTest(input('Rate private'), undefined, bobWorkspace);
  const collection = await saveSuite(
    undefined,
    { name: 'Rate collection', testIds: [a.id, b.id] },
    aliceWorkspace,
  );
  const first = await startSuite(request(collection.id), collection.id, aliceWorkspace);
  const initial = await getSuiteRun(first.batchId, aliceWorkspace);

  for (const run of initial.runs)
    await db
      .update(testRuns)
      .set({ status: 'passed', startedAt: '2020-01-01T00:00:00Z' })
      .where(eq(testRuns.id, run.id));
  const second = await startSuite(request(collection.id), collection.id, aliceWorkspace);
  const latest = await getSuiteRun(second.batchId, aliceWorkspace);

  for (const run of latest.runs)
    await db
      .update(testRuns)
      .set({ status: run.testId === a.id ? 'failed' : 'passed' })
      .where(eq(testRuns.id, run.id));
  const tree = await getSuiteTree(aliceWorkspace);
  const folder = tree.folders.find((item) => item.id === collection.id)!;

  expect(folder.testCount).toBe(2);
  expect(folder.tests).toEqual(
    expect.arrayContaining([
      { id: a.id, name: 'Rate A', latestStatus: 'failed' },
      { id: b.id, name: 'Rate B', latestStatus: 'passed' },
    ]),
  );
  expect(tree.rootTests.find((item) => item.id === unrun.id)?.latestStatus).toBeUndefined();
  expect(tree.rootTests.some((item) => item.id === foreign.id)).toBe(false);
});

test('enqueues a large suite with one case read and chunked inserts', async () => {
  const suite = await saveSuite(undefined, { name: 'Large batch', testIds: [] }, aliceWorkspace);
  const target = {
    schemaVersion: 1 as const,
    platform: 'web' as const,
    url: 'https://example.com',
    browser: 'chromium' as const,
    deviceProfile: 'desktop' as const,
  };

  await db.insert(testCases).values(
    Array.from({ length: 205 }, (_, index) => ({
      workspaceId: aliceWorkspace,
      folderId: suite.id,
      name: `Case ${index}`,
      goal: 'Check',
      target,
      tags: [],
    })),
  );
  fixture.queries.length = 0;
  let result;

  try {
    result = await startSuite(request(suite.id), suite.id, aliceWorkspace);
    const statements = fixture.queries;

    expect(statements.filter((sql) => /^insert into "test_runs"/i.test(sql))).toHaveLength(2);
    expect(statements.filter((sql) => /^select .*from "test_cases"/i.test(sql))).toHaveLength(1);
  } finally {
    fixture.queries.length = 0;
  }

  expect((await getSuiteRun(result.batchId, aliceWorkspace)).counts.queued).toBe(205);
});
