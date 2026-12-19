import {
  claimRun,
  registerResources,
  recoverLeases,
  withLease,
  releaseLease,
} from '@testdog/services/scheduling/scheduler';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
import { saveTest, deleteTest } from '@testdog/services/test-cases/repository';
import { createRun } from '@testdog/services/runs/submission';
import { getRun, insertStep } from '@testdog/services/runs/repository';
import { finishRun, requestCancellation } from '@testdog/services/runs/lifecycle';
import { saveRecordingVersion, listRecordingVersions } from '@testdog/services/runs/recordings';

beforeEach(async () => {
  await isolated.client!.exec('TRUNCATE run_artifacts, run_steps, test_runs, test_cases CASCADE');
});
afterAll(() => isolated.client!.close());

async function finishClaimed(...args: Parameters<typeof finishRun>) {
  await registerResources([
    { id: 'store-web', hostId: 'test', platform: 'web', profileId: 'mobile' },
  ]);
  const claim = (await claimRun('store-test', 'test', args[0]))!;

  await withLease(claim.lease, () => finishRun(...args));
  await releaseLease(claim.lease, true);
}

const input = { name: 'Login', url: 'https://example.com', goal: 'Verify login', tags: ['smoke'] };

describe('PostgreSQL workspace repository', () => {
  it('queues concurrent runs and preserves execution snapshots after edit and delete', async () => {
    const test = await saveTest(input, undefined, LOCAL_WORKSPACE_ID);
    const results = await Promise.allSettled([
      createRun({ testId: test.id }, undefined, LOCAL_WORKSPACE_ID),
      createRun({ testId: test.id }, undefined, LOCAL_WORKSPACE_ID),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
    const run = (
      results.find((result) => result.status === 'fulfilled') as PromiseFulfilledResult<
        Awaited<ReturnType<typeof createRun>>
      >
    ).value;

    await saveTest({ ...input, goal: 'Changed test' }, test.id, LOCAL_WORKSPACE_ID);
    await deleteTest(test.id, LOCAL_WORKSPACE_ID);
    const saved = await getRun(run.id, { userId: LOCAL_WORKSPACE_ID });

    expect(saved.goal).toBe('Verify login');
    expect(saved.testId).toBeUndefined();
  });
  it('recovers an expired lease, but leaves live workers running', async () => {
    const test = await saveTest(input, undefined, LOCAL_WORKSPACE_ID);
    const run = await createRun({ testId: test.id }, undefined, LOCAL_WORKSPACE_ID);

    await recoverLeases();
    expect((await getRun(run.id, { userId: LOCAL_WORKSPACE_ID })).status).toBe('queued');
    await registerResources([
      { id: 'recovery-web', hostId: 'test', platform: 'web', profileId: 'mobile' },
    ]);
    const claim = (await claimRun('recovery', 'test', run.id))!;

    await withLease(claim.lease, () =>
      insertStep({
        id: randomUUID(),
        runId: run.id,
        sequence: 1,
        kind: 'wait',
        title: 'Wait for page',
        status: 'running',
        startedAt: new Date(Date.now() - 120000).toISOString(),
        pageId: 'page-1',
        pageUrl: input.url,
        replayable: true,
      }),
    );
    await isolated.client!.query(
      'UPDATE test_runs SET "leaseUntil" = now() - interval \'2 minutes\', "startedAt" = now() - interval \'2 minutes\' WHERE id = $1',
      [run.id],
    );
    // claimRun moves the run to preparing; the in-flight step marks active work.
    expect((await getRun(run.id, { userId: LOCAL_WORKSPACE_ID })).status).toBe('preparing');
    await recoverLeases();
    const recovered = await getRun(run.id, { userId: LOCAL_WORKSPACE_ID });

    expect(recovered.status).toBe('failed');
    expect(recovered.error).toContain('连接中断');
    expect(recovered.durationMs).toBeGreaterThanOrEqual(120000);
    expect(recovered.steps[0].status).toBe('failed');
    expect(recovered.steps[0].durationMs).toBeGreaterThanOrEqual(120000);
    expect(recovered.finishedAt).toBeDefined();
    expect((await createRun({ testId: test.id }, undefined, LOCAL_WORKSPACE_ID)).status).toBe(
      'queued',
    );
  });
  it('stores cancellation intent and rejects replay of an incomplete recording', async () => {
    const run = await createRun(
      { case: 'Check title', url: input.url },
      undefined,
      LOCAL_WORKSPACE_ID,
    );

    await requestCancellation(run.id, LOCAL_WORKSPACE_ID);
    expect((await getRun(run.id, { userId: LOCAL_WORKSPACE_ID })).cancelRequested).toBe(true);
    expect((await getRun(run.id, { userId: LOCAL_WORKSPACE_ID })).status).toBe('cancelled');
    await expect(finishRun(run.id, 'cancelled', run.startedAt)).rejects.toThrow('claimed');
    await expect(
      createRun({ mode: 'replay', sourceRunId: run.id }, undefined, LOCAL_WORKSPACE_ID),
    ).rejects.toThrow('请重新录制');
  });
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
  await finishClaimed(original.id, 'failed', original.startedAt, 'Original failure');
  await expect(
    saveRecordingVersion(original.id, 'process.exit();', LOCAL_WORKSPACE_ID),
  ).rejects.toThrow('第 1 行');
  const version = await saveRecordingVersion(
    original.id,
    'await page1.goto("https://example.com");\nawait expect(page1).toHaveURL("https://example.com/");',
    LOCAL_WORKSPACE_ID,
  );

  expect(await listRecordingVersions(original.id, LOCAL_WORKSPACE_ID)).toHaveLength(1);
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
  await finishClaimed(replay.id, 'passed', replay.startedAt);
  const unrelated = await createRun(
    { case: 'Other run', url: input.url },
    undefined,
    LOCAL_WORKSPACE_ID,
  );

  await finishClaimed(unrelated.id, 'failed', unrelated.startedAt);
  await expect(
    createRun(
      { mode: 'replay', sourceRunId: unrelated.id, recordingVersionId: version.id },
      undefined,
      LOCAL_WORKSPACE_ID,
    ),
  ).rejects.toThrow('不属于');
});
