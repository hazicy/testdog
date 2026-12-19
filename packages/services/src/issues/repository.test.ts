import { defaultWebTarget, targetUrl } from '@testdog/contracts/execution/target';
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
vi.mock('@api/shared/auth', async () => {
  const { WorkspaceError } = await import('@testdog/services/shared/errors');

  return {
    requireUserId: async (request: Request) => {
      const user = request.headers.get('test-user');

      if (!user) throw new WorkspaceError('请先登录', 401);

      return user;
    },
  };
});
import { db } from '@testdog/database';
import {
  authUsers,
  issues,
  issueOccurrences,
  issueVerifications,
  testCases,
  testRuns,
  runSteps,
  runArtifacts,
  realtimeOutbox,
  workspaces,
} from '@testdog/database/schema';
import { LOCAL_WORKSPACE_ID } from '@testdog/services/shared/ownership';
import { eq } from 'drizzle-orm';
import {
  createIssue,
  deleteIssue,
  getIssue,
  linkOccurrence,
  listIssues,
  startVerification,
  updateIssue,
} from '@testdog/services/issues/repository';
import { issueInput } from '@testdog/contracts/issues/schemas';
import { POST as createEndpoint } from '../../../../apps/server/src/app/api/issues/route';
import { POST as verifyEndpoint } from '../../../../apps/server/src/app/api/issues/[id]/verifications/route';
import {
  GET as detailEndpoint,
  PATCH as updateEndpoint,
  DELETE as deleteEndpoint,
} from '../../../../apps/server/src/app/api/issues/[id]/route';

const aliceWorkspace = '00000000-0000-4000-8000-00000000000a';
const bobWorkspace = '00000000-0000-4000-8000-00000000000b';

beforeEach(async () => {
  await isolated.client!.exec(
    'TRUNCATE auth_users, test_cases, test_runs, issues, submission_requests CASCADE',
  );
  await db.insert(authUsers).values([
    { id: aliceWorkspace, name: 'Alice', email: 'alice@example.com' },
    { id: bobWorkspace, name: 'Bob', email: 'bob@example.com' },
  ]);
  await db
    .insert(workspaces)
    .values([
      { id: aliceWorkspace, name: 'Alice', kind: 'personal', ownerUserId: aliceWorkspace },
      { id: bobWorkspace, name: 'Bob', kind: 'personal', ownerUserId: bobWorkspace },
    ])
    .onConflictDoNothing();
});
afterAll(() => isolated.client!.close());

async function fixture(workspaceId = aliceWorkspace) {
  const [test] = await db
    .insert(testCases)
    .values({
      workspaceId,
      name: '订单',
      goal: '确认金额',
      target: defaultWebTarget('https://example.com'),
      plan: {
        rootId: 'amount',
        nodes: {
          amount: {
            id: 'amount',
            kind: 'task',
            actionType: 'assert',
            goal: '金额为100',
            dependsOn: [],
            requirementIds: [],
            assertions: [{ description: '金额为100' }],
          },
        },
      },
    })
    .returning();
  const [run] = await db
    .insert(testRuns)
    .values({
      workspaceId,
      testId: test.id,
      name: test.name,
      goal: test.goal,
      targetSnapshot: test.target,
      plan: test.plan,
      status: 'failed',
    })
    .returning();
  const [step] = await db
    .insert(runSteps)
    .values({
      id: randomUUID(),
      runId: run.id,
      sequence: 1,
      kind: 'assertion',
      title: '金额为100',
      assertion: { description: '金额为100' },
      planNodeId: 'amount',
      status: 'failed',
      startedAt: run.startedAt,
      pageId: 'page',
      pageUrl: targetUrl(run.targetSnapshot),
      error: '实际为120',
    })
    .returning();

  await db.insert(runArtifacts).values({
    id: randomUUID(),
    runId: run.id,
    stepId: step.id,
    kind: 'screenshot',
    stage: 'after',
    pageId: 'page',
    pageUrl: targetUrl(run.targetSnapshot),
    capturedAt: run.startedAt,
    elapsedMs: 1000,
    path: '/private/evidence.png',
    contentType: 'image/png',
    size: 20,
  });

  return { run, step, test };
}

async function fromFixture(source: Awaited<ReturnType<typeof fixture>>) {
  return db.transaction((tx) =>
    createIssue(
      issueInput.parse({
        title: '金额错误',
        source: { runId: source.run.id, stepId: source.step.id },
      }),
      aliceWorkspace,
      tx,
    ),
  );
}

it('creates immutable evidence snapshots and rejects foreign executions or mismatched steps atomically', async () => {
  const source = await fixture();
  const issue = await fromFixture(source);
  const foreign = await fixture(bobWorkspace);
  const detail = await getIssue(issue.id, aliceWorkspace);

  expect(detail.occurrences[0].snapshot).toMatchObject({
    name: '订单',
    step: { error: '实际为120' },
    artifacts: [{ kind: 'screenshot' }],
  });
  expect(JSON.stringify(detail)).not.toContain('/private/evidence.png');
  await db.update(testCases).set({ name: '新名称' }).where(eq(testCases.id, source.test.id));
  expect((await getIssue(issue.id, aliceWorkspace)).occurrences[0].snapshot.name).toBe('订单');
  await expect(getIssue(issue.id, bobWorkspace)).rejects.toMatchObject({ status: 404 });
  await expect(fromFixture(foreign)).rejects.toMatchObject({ status: 404 });
  await expect(
    linkOccurrence(issue.id, { runId: source.run.id, stepId: foreign.step.id }, aliceWorkspace),
  ).rejects.toMatchObject({ status: 404 });
  expect(await db.select().from(issues)).toHaveLength(1);
  expect(await db.select().from(issueOccurrences)).toHaveLength(1);
});

it.each(['web', 'ios'] as const)(
  'uses the %s target URL in historical issue snapshots',
  async (platform) => {
    const source = await fixture();
    const target =
      platform === 'web'
        ? {
            schemaVersion: 1 as const,
            platform,
            url: 'https://actual.example.com',
            browser: 'chromium' as const,
            deviceProfile: 'Pixel 7' as const,
          }
        : {
            schemaVersion: 1 as const,
            platform,
            appId: 'com.example.app',
            deviceProfileId: 'fixture',
            resetPolicy: 'preserve' as const,
          };

    await db.update(testRuns).set({ targetSnapshot: target }).where(eq(testRuns.id, source.run.id));
    const issue = await fromFixture(source);

    expect((await getIssue(issue.id, aliceWorkspace)).occurrences[0].snapshot.url).toBe(
      platform === 'web' ? target.url : '',
    );
  },
);

it('deduplicates links, validates closure and rejects stale updates', async () => {
  const source = await fixture();
  const issue = await fromFixture(source);

  await linkOccurrence(issue.id, { runId: source.run.id, stepId: source.step.id }, aliceWorkspace);
  await linkOccurrence(issue.id, { runId: source.run.id }, aliceWorkspace);
  await linkOccurrence(issue.id, { runId: source.run.id }, aliceWorkspace);
  expect(await db.select().from(issueOccurrences)).toHaveLength(2);
  const current = (await getIssue(issue.id, aliceWorkspace)).issue;

  await expect(
    updateIssue(issue.id, { version: current.version, status: 'closed' }, aliceWorkspace),
  ).rejects.toThrow('关闭原因');
  const closed = await updateIssue(
    issue.id,
    { version: current.version, status: 'closed', closeReason: 'fixed' },
    aliceWorkspace,
  );

  await expect(
    updateIssue(issue.id, { version: current.version, title: '旧页面操作' }, aliceWorkspace),
  ).rejects.toMatchObject({ status: 409 });
  expect((await getIssue(issue.id, aliceWorkspace)).issue.title).toBe(issue.title);
  const reopened = await updateIssue(
    issue.id,
    { version: closed.version, status: 'open' },
    aliceWorkspace,
  );

  expect(reopened.closeReason).toBeNull();
});

it('isolates searchable paginated lists and rejects invalid filters', async () => {
  const source = await fixture();
  const issue = await fromFixture(source);

  await db.transaction((tx) =>
    createIssue(issueInput.parse({ title: 'Bob issue' }), bobWorkspace, tx),
  );
  await db.transaction((tx) =>
    createIssue(issueInput.parse({ title: 'Second issue' }), aliceWorkspace, tx),
  );
  const page = { limit: 1, q: '', status: 'all', cursor: undefined };
  const first = await listIssues(page, aliceWorkspace);

  expect(first.issues).toHaveLength(1);
  expect(first.nextCursor).toBeTruthy();
  const cursor = JSON.parse(Buffer.from(first.nextCursor!, 'base64url').toString());
  const second = await listIssues({ ...page, cursor }, aliceWorkspace);

  expect(second.issues[0].id).toBe(issue.id);
  expect(second.nextCursor).toBeNull();
  expect((await listIssues({ ...page, q: '金额' }, aliceWorkspace)).issues[0].id).toBe(issue.id);
  expect((await listIssues({ ...page, q: 'Bob' }, aliceWorkspace)).issues).toEqual([]);
  await expect(listIssues({ ...page, status: '__proto__' }, aliceWorkspace)).rejects.toThrow(
    '状态无效',
  );
});

it('creates verification and queue entry together and reports unexecuted targets as inconclusive', async () => {
  const source = await fixture();
  const issue = await fromFixture(source);
  const occurrence = (await getIssue(issue.id, aliceWorkspace)).occurrences[0];
  const run = await db.transaction((tx) =>
    startVerification(issue.id, { occurrenceId: occurrence.id }, aliceWorkspace, tx),
  );

  expect(run.status).toBe('queued');
  expect((await getIssue(issue.id, aliceWorkspace)).issue.status).toBe('pending_verification');
  await expect(
    db.transaction((tx) =>
      startVerification(issue.id, { occurrenceId: occurrence.id }, aliceWorkspace, tx),
    ),
  ).rejects.toMatchObject({ status: 409 });
  await db.update(testRuns).set({ status: 'passed' }).where(eq(testRuns.id, run.id));
  expect((await getIssue(issue.id, aliceWorkspace)).verifications[0].outcome).toBe('inconclusive');
  await db
    .insert(runSteps)
    .values({ ...source.step, id: randomUUID(), runId: run.id, status: 'passed', error: null });
  const verified = await getIssue(issue.id, aliceWorkspace);

  expect(verified.verifications[0].outcome).toBe('passed');
  expect(verified.issue.status).toBe('pending_verification');
  await db.delete(testCases).where(eq(testCases.id, source.test.id));
  const count = (await db.select().from(testRuns)).length;

  await expect(
    db.transaction((tx) =>
      startVerification(issue.id, { occurrenceId: occurrence.id }, aliceWorkspace, tx),
    ),
  ).rejects.toThrow('用例不存在');
  expect(await db.select().from(testRuns)).toHaveLength(count);
  expect(await db.select().from(issueVerifications)).toHaveLength(1);
});

it('enforces authentication, ownership, input validation and idempotency through HTTP routes', async () => {
  const source = await fixture();
  const key = randomUUID();
  const body = { title: 'API issue', source: { runId: source.run.id, stepId: source.step.id } };
  const request = (user = aliceWorkspace, payload = body) =>
    new Request('http://localhost/api/issues', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
        ...(user ? { 'test-user': user } : {}),
      },
      body: JSON.stringify(payload),
    });

  expect((await createEndpoint(request(''))).status).toBe(401);
  expect((await createEndpoint(request(bobWorkspace))).status).toBe(404);
  const response = await createEndpoint(request());
  const { issue } = await response.json();

  expect(response.status).toBe(201);
  expect(issue).not.toHaveProperty('category');
  expect((await (await createEndpoint(request())).json()).issue.id).toBe(issue.id);
  expect(
    (await createEndpoint(request(aliceWorkspace, { ...body, title: 'changed' }))).status,
  ).toBe(409);
  const context = { params: Promise.resolve({ id: issue.id }) };

  expect(
    (
      await detailEndpoint(
        new Request('http://localhost', { headers: { 'test-user': bobWorkspace } }),
        context,
      )
    ).status,
  ).toBe(404);
  const beforeUpdate = await getIssue(issue.id, aliceWorkspace);

  expect(beforeUpdate).not.toHaveProperty('events');
  expect(beforeUpdate.issue).not.toHaveProperty('description');
  for (const field of ['comment', 'description']) {
    const response = await updateEndpoint(
      new Request(`http://localhost/api/issues/${issue.id}`, {
        method: 'PATCH',
        headers: { 'test-user': aliceWorkspace, 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: beforeUpdate.issue.version, [field]: '已移除的字段' }),
      }),
      context,
    );

    expect(response.status).toBe(400);
  }

  expect((await getIssue(issue.id, aliceWorkspace)).issue.version).toBe(beforeUpdate.issue.version);
  const occurrence = beforeUpdate.occurrences[0];
  const verifyKey = randomUUID();
  const verifyRequest = () =>
    new Request(`http://localhost/api/issues/${issue.id}/verifications`, {
      method: 'POST',
      headers: {
        'test-user': aliceWorkspace,
        'Content-Type': 'application/json',
        'Idempotency-Key': verifyKey,
      },
      body: JSON.stringify({ occurrenceId: occurrence.id }),
    });
  const one = await (await verifyEndpoint(verifyRequest(), context)).json();
  const two = await (await verifyEndpoint(verifyRequest(), context)).json();

  expect(two.run.id).toBe(one.run.id);
  expect(await db.select().from(issueVerifications)).toHaveLength(1);
});

it('automatically creates an issue with evidence, deduplicates repeated calls and shares repeat failures', async () => {
  const { createIssuesForFailedRun } = await import('@testdog/services/issues/repository');
  const source = await fixture();

  await db.transaction((tx) => createIssuesForFailedRun(source.run.id, tx));
  await db.transaction((tx) => createIssuesForFailedRun(source.run.id, tx));
  const [created] = await db.select().from(issues);

  expect(created).toMatchObject({ workspaceId: aliceWorkspace, status: 'open' });
  expect(await db.select().from(issues)).toHaveLength(1);
  const detail = await getIssue(created.id, aliceWorkspace);

  expect(detail.occurrences).toHaveLength(1);
  expect(detail.occurrences[0].snapshot).toMatchObject({
    error: '实际为120',
    reproduction: ['金额为100'],
    runStatus: 'failed',
  });
  expect(detail.occurrences[0].snapshot.artifacts[0]).not.toHaveProperty('path');
  const [repeat] = await db
    .insert(testRuns)
    .values({
      workspaceId: aliceWorkspace,
      testId: source.test.id,
      name: source.run.name,
      goal: source.run.goal,
      targetSnapshot: source.run.targetSnapshot,
      status: 'failed',
    })
    .returning();

  await db.insert(runSteps).values({ ...source.step, id: randomUUID(), runId: repeat.id });
  await db.transaction((tx) => createIssuesForFailedRun(repeat.id, tx));
  expect(await db.select().from(issues)).toHaveLength(1);
  expect((await getIssue(created.id, aliceWorkspace)).occurrences).toHaveLength(2);
  const page = await listIssues(
    { limit: 50, q: '', status: 'all', cursor: undefined },
    aliceWorkspace,
    {
      sort: 'last_seen',
      platform: 'web',
      days: 1,
    },
  );

  expect(page.issues[0]).toMatchObject({ runCount: 2, latestOccurrence: { runId: repeat.id } });
  const originalRunPage = await listIssues(
    { limit: 50, q: '', status: 'all', cursor: undefined },
    aliceWorkspace,
    { runId: source.run.id },
  );

  expect(originalRunPage.issues[0].latestOccurrence?.runId).toBe(repeat.id);
  expect(originalRunPage.issues[0].runOccurrences).toHaveLength(1);
  expect(originalRunPage.issues[0].runOccurrences?.[0].runId).toBe(source.run.id);
  expect(
    (
      await listIssues({ limit: 50, q: '', status: 'all', cursor: undefined }, aliceWorkspace, {
        platform: 'android',
      })
    ).issues,
  ).toHaveLength(0);
});

it('keeps different failed step kinds separate when their titles and plan nodes match', async () => {
  const { createIssuesForFailedRun } = await import('@testdog/services/issues/repository');
  const source = await fixture();

  await db.transaction((tx) => createIssuesForFailedRun(source.run.id, tx));
  const [repeat] = await db
    .insert(testRuns)
    .values({ ...source.run, id: randomUUID() })
    .returning();

  await db.insert(runSteps).values({
    ...source.step,
    id: randomUUID(),
    runId: repeat.id,
    kind: 'action',
  });
  await db.transaction((tx) => createIssuesForFailedRun(repeat.id, tx));
  expect(await db.select().from(issues)).toHaveLength(2);
});

it('ignores successful and cancelled runs, creates execution failures, and respects ownership and closed issues', async () => {
  const { createIssuesForFailedRun } = await import('@testdog/services/issues/repository');
  const source = await fixture();

  for (const status of ['passed', 'cancelled'] as const) {
    await db.update(testRuns).set({ status }).where(eq(testRuns.id, source.run.id));
    await db.transaction((tx) => createIssuesForFailedRun(source.run.id, tx));
  }

  expect(await db.select().from(issues)).toHaveLength(0);
  await db.update(testRuns).set({ status: 'failed' }).where(eq(testRuns.id, source.run.id));
  await db.transaction((tx) => createIssuesForFailedRun(source.run.id, tx));
  const [created] = await db.select().from(issues);

  await updateIssue(
    created.id,
    { version: 1, status: 'closed', closeReason: 'fixed' },
    aliceWorkspace,
  );
  const [repeat] = await db
    .insert(testRuns)
    .values({
      workspaceId: aliceWorkspace,
      testId: source.test.id,
      name: source.run.name,
      goal: source.run.goal,
      targetSnapshot: source.run.targetSnapshot,
      status: 'failed',
    })
    .returning();

  await db.insert(runSteps).values({ ...source.step, id: randomUUID(), runId: repeat.id });
  await db.transaction((tx) => createIssuesForFailedRun(repeat.id, tx));
  expect(await db.select().from(issues)).toHaveLength(2);
  const foreign = await fixture(bobWorkspace);

  await db.transaction((tx) => createIssuesForFailedRun(foreign.run.id, tx));
  expect(
    (await listIssues({ limit: 50, q: '', status: 'all', cursor: undefined }, bobWorkspace)).issues,
  ).toHaveLength(1);
  const [infra] = await db
    .insert(testRuns)
    .values({
      workspaceId: aliceWorkspace,
      name: '设备启动',
      goal: '启动应用',
      targetSnapshot: {
        schemaVersion: 1,
        platform: 'ios',
        appId: 'com.example.app',
        deviceProfileId: 'phone',
        resetPolicy: 'preserve',
      },
      status: 'failed',
      error: '设备不可用',
    })
    .returning();

  await db.transaction((tx) => createIssuesForFailedRun(infra.id, tx));
  const [infraIssue] = (await db.select().from(issues)).filter((item) => item.title === '设备启动');

  expect(infraIssue).toMatchObject({ status: 'open', severity: 'medium' });
  expect((await getIssue(infraIssue.id, aliceWorkspace)).occurrences[0].stepId).toBeNull();
});

it('deletes only the owned issue and its links while preserving runs, evidence and other issues', async () => {
  const source = await fixture();
  const issue = await fromFixture(source);
  const other = await fromFixture(source);
  const detail = await getIssue(issue.id, aliceWorkspace);
  const verificationRun = await db.transaction((tx) =>
    startVerification(issue.id, { occurrenceId: detail.occurrences[0].id }, aliceWorkspace, tx),
  );
  const evidence = await db.select().from(runArtifacts);
  const steps = await db.select().from(runSteps);
  const runs = await db.select().from(testRuns);
  const context = { params: Promise.resolve({ id: issue.id }) };
  const request = (user?: string) =>
    new Request(`http://localhost/api/issues/${issue.id}`, {
      method: 'DELETE',
      headers: user ? { 'test-user': user } : {},
    });

  expect((await deleteEndpoint(request(), context)).status).toBe(401);
  expect((await deleteEndpoint(request(bobWorkspace), context)).status).toBe(404);
  expect(
    (await deleteEndpoint(request(aliceWorkspace), { params: Promise.resolve({ id: 'invalid' }) }))
      .status,
  ).toBe(404);
  await expect(deleteIssue(issue.id, LOCAL_WORKSPACE_ID)).rejects.toMatchObject({ status: 404 });
  expect((await getIssue(issue.id, aliceWorkspace)).verifications).toHaveLength(1);
  await db.delete(realtimeOutbox);
  const response = await deleteEndpoint(request(aliceWorkspace), context);

  expect(response.status).toBe(200);
  await expect(getIssue(issue.id, aliceWorkspace)).rejects.toMatchObject({ status: 404 });
  expect((await getIssue(other.id, aliceWorkspace)).occurrences).toHaveLength(1);
  expect(await db.select().from(issueOccurrences)).toHaveLength(1);
  expect(await db.select().from(issueVerifications)).toHaveLength(0);
  expect(await db.select().from(runArtifacts)).toEqual(evidence);
  expect(await db.select().from(runSteps)).toEqual(steps);
  expect(await db.select().from(testRuns)).toEqual(runs);
  const notifications = await db
    .select()
    .from(realtimeOutbox)
    .where(eq(realtimeOutbox.kind, 'issues'));

  expect(new Set(notifications.map((item) => item.runId))).toEqual(
    new Set([null, source.run.id, verificationRun.id]),
  );
  expect(notifications.every((item) => item.workspaceId === aliceWorkspace)).toBe(true);
  expect((await deleteEndpoint(request(aliceWorkspace), context)).status).toBe(404);
});
