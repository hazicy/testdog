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
import { createRun as createQueuedRun } from '@testdog/services/runs/submission';
import { getRun, savePlan as saveClaimedPlan } from '@testdog/services/runs/repository';
import { finishRun as finishClaimedRun } from '@testdog/services/runs/lifecycle';
import { saveRecordingVersion, listRecordingVersions } from '@testdog/services/runs/recordings';

import { claimRun, registerResources, withLease } from '@testdog/services/scheduling/scheduler';
import { setRunPhase, type RunLease } from '@testdog/services/scheduling/lease';

const testLeases = new Map<string, RunLease>();

async function createRun(...args: Parameters<typeof createQueuedRun>) {
  const run = await createQueuedRun(...args);

  await registerResources([
    { id: `test:${run.id}`, hostId: 'test', platform: 'web', profileId: 'mobile' },
  ]);
  const claim = (await claimRun('repository-test', 'test', run.id))!;

  testLeases.set(run.id, claim.lease);
  await withLease(claim.lease, () => setRunPhase(run.id, 'running'));

  return getRun(run.id, { userId: LOCAL_WORKSPACE_ID });
}

async function finishRun(
  id: string,
  status: import('@testdog/contracts/runs/types').RunStatus,
  error?: string,
) {
  return withLease(testLeases.get(id)!, async () =>
    finishClaimedRun(
      id,
      status,
      (await getRun(id, { userId: LOCAL_WORKSPACE_ID })).startedAt,
      error,
    ),
  );
}

async function savePlan(...args: Parameters<typeof saveClaimedPlan>) {
  return withLease(testLeases.get(args[0])!, () => saveClaimedPlan(...args));
}

beforeEach(async () => {
  await isolated.client!.exec(
    'TRUNCATE automation_resources, automation_run_events, run_artifacts, run_steps, test_runs, test_cases CASCADE',
  );
});
afterAll(() => isolated.client!.close());
const input = { url: 'https://example.com' };

it('leaves lease recovery to maintenance when reading or editing recording versions', async () => {
  const run = await createRun(
    { case: 'Expired lease', url: input.url },
    undefined,
    LOCAL_WORKSPACE_ID,
  );

  await isolated.client!.query(
    'UPDATE test_runs SET "leaseUntil" = now() - interval \'1 minute\' WHERE id = $1',
    [run.id],
  );
  expect(await listRecordingVersions(run.id, LOCAL_WORKSPACE_ID)).toEqual([]);
  await expect(
    saveRecordingVersion(run.id, 'await page1.goto("https://example.com");', LOCAL_WORKSPACE_ID),
  ).rejects.toThrow('结束');
  expect((await getRun(run.id, { userId: LOCAL_WORKSPACE_ID })).status).toBe('running');
});

it.each(['constructor', 'toString', '__proto__'])(
  'rejects inherited object properties as plan node links: %s',
  async (nodeId) => {
    const run = await createRun(
      { case: 'Node links', url: input.url },
      undefined,
      LOCAL_WORKSPACE_ID,
    );

    await savePlan(run.id, {
      rootId: 'task',
      nodes: {
        task: {
          id: 'task',
          kind: 'task',
          goal: 'Open',
          dependsOn: [],
          requirementIds: [],
          assertions: [],
        },
      },
    });
    await finishRun(run.id, 'passed');
    await expect(
      saveRecordingVersion(
        run.id,
        `// @node ${nodeId}\nawait page1.goto("https://example.com");`,
        LOCAL_WORKSPACE_ID,
      ),
    ).rejects.toThrow(`计划节点 ${nodeId} 不存在`);
    expect(await listRecordingVersions(run.id, LOCAL_WORKSPACE_ID)).toEqual([]);
    const version = await saveRecordingVersion(
      run.id,
      '// @node task\nawait page1.goto("https://example.com");',
      LOCAL_WORKSPACE_ID,
    );
    const replay = await createRun(
      {
        mode: 'replay',
        sourceRunId: run.id,
        recordingVersionId: version.id,
      },
      undefined,
      LOCAL_WORKSPACE_ID,
    );

    expect(replay.recordingSteps?.[0].planNodeId).toBe('task');
  },
);

it.each(['', ' '.repeat(100001)])(
  'rejects invalid script size before reading or writing records',
  async (code) => {
    await expect(
      saveRecordingVersion(randomUUID(), code, LOCAL_WORKSPACE_ID),
    ).rejects.toMatchObject({
      status: 400,
      message: '请提供有效脚本（最多 100,000 字符）。',
    });
  },
);

it('preserves scripts exactly at the length limit', async () => {
  const run = await createRun(
    { case: 'Script boundary', url: input.url },
    undefined,
    LOCAL_WORKSPACE_ID,
  );

  await finishRun(run.id, 'passed');
  const statement = 'await page1.goto("https://example.com");\n//';
  const code = statement + 'x'.repeat(100000 - statement.length);
  const version = await saveRecordingVersion(run.id, code, LOCAL_WORKSPACE_ID);

  expect(version.code).toBe(code);
  expect((await listRecordingVersions(run.id, LOCAL_WORKSPACE_ID))[0].code).toBe(code);
});

it('distinguishes missing recordings from recordings without edited versions', async () => {
  const missing = randomUUID();

  await expect(listRecordingVersions(missing, LOCAL_WORKSPACE_ID)).rejects.toMatchObject({
    status: 404,
  });
  await expect(
    saveRecordingVersion(missing, 'await page1.goto("https://example.com");', LOCAL_WORKSPACE_ID),
  ).rejects.toMatchObject({ status: 404 });
  const run = await createRun(
    { case: 'Check title', url: input.url },
    undefined,
    LOCAL_WORKSPACE_ID,
  );

  expect(await listRecordingVersions(run.id, LOCAL_WORKSPACE_ID)).toEqual([]);
  await finishRun(run.id, 'passed');
  await expect(
    saveRecordingVersion(
      run.id,
      '// @node unknown\nawait page1.goto("https://example.com");',
      LOCAL_WORKSPACE_ID,
    ),
  ).rejects.toThrow('计划节点 unknown 不存在');
  expect(await listRecordingVersions(run.id, LOCAL_WORKSPACE_ID)).toEqual([]);
});

it('saves independent versions and claims an immutable replay snapshot from a repaired failed recording', async () => {
  const original = await createRun(
    { case: 'Original goal', url: input.url },
    undefined,
    LOCAL_WORKSPACE_ID,
  );

  await expect(
    saveRecordingVersion(
      original.id,
      'await page1.goto("https://example.com");',
      LOCAL_WORKSPACE_ID,
    ),
  ).rejects.toThrow('结束');
  await finishRun(original.id, 'failed', 'Original failure');
  await expect(
    saveRecordingVersion(original.id, 'process.exit();', LOCAL_WORKSPACE_ID),
  ).rejects.toThrow('第 1 行');
  const version = await saveRecordingVersion(
    original.id,
    'await page1.goto("https://example.com");\nawait expect(page1).toHaveURL("https://example.com/");',
    LOCAL_WORKSPACE_ID,
  );
  const versions = await listRecordingVersions(original.id, LOCAL_WORKSPACE_ID);

  expect(versions).toHaveLength(1);
  expect(versions[0]).toEqual(version);
  expect(version).not.toHaveProperty('steps');
  expect(versions[0]).not.toHaveProperty('steps');
  const replay = await createRun(
    {
      mode: 'replay',
      sourceRunId: original.id,
      recordingVersionId: version.id,
    },
    undefined,
    LOCAL_WORKSPACE_ID,
  );

  expect(replay.recordingVersionId).toBe(version.id);
  expect(replay.recordingSteps).toHaveLength(2);
  await saveRecordingVersion(
    original.id,
    'await page1.goto("https://other.example.com");',
    LOCAL_WORKSPACE_ID,
  );
  expect(
    (await getRun(replay.id, { userId: LOCAL_WORKSPACE_ID })).recordingSteps?.[0].action,
  ).toMatchObject({
    platform: 'web',
    action: { value: 'https://example.com' },
  });
  expect((await getRun(original.id, { userId: LOCAL_WORKSPACE_ID })).error).toBe(
    'Original failure',
  );
  await finishRun(replay.id, 'passed');
  const unrelated = await createRun(
    { case: 'Other run', url: input.url },
    undefined,
    LOCAL_WORKSPACE_ID,
  );

  await finishRun(unrelated.id, 'failed');
  await expect(
    createRun(
      { mode: 'replay', sourceRunId: unrelated.id, recordingVersionId: version.id },
      undefined,
      LOCAL_WORKSPACE_ID,
    ),
  ).rejects.toThrow('不属于');
});
