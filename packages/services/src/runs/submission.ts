import {
  ownershipValues,
  assertWorkspaceId,
  ownedBy,
  type WorkspaceId,
} from '@testdog/services/shared/ownership';
import {
  resolvePlanPlugins,
  resolvePluginInvocations,
  resolvePlansPlugins,
} from '@testdog/services/plugins/repository';
import { and, asc, eq } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { db } from '@testdog/database';
import { testCases, testRuns, runSteps, recordingVersions } from '@testdog/database/schema';
import type { Plan } from '@testdog/contracts/execution/plan';
import { defaultWebTarget, type TestTarget } from '@testdog/contracts/execution/target';
import { isActiveRun, type RecordingOperation } from '@testdog/contracts/runs/types';
import { runRequestSchema, type RunRequest } from '@testdog/contracts/runs/schemas';
import { WorkspaceError } from '@testdog/services/shared/errors';
import { submitOnce } from '@testdog/services/shared/idempotency';
import type { z } from 'zod';
import { recordingOperation } from '@testdog/contracts/runs/lib/recordingOperation';
import { runRecord, stepRecord } from '@testdog/services/runs/mappers';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type RunOptions = { batchId?: string };

function parseRunRequest(raw: unknown) {
  const parsed = runRequestSchema.safeParse(raw);

  if (!parsed.success) throw new WorkspaceError('执行参数无效，请指定用例、测试描述或来源记录。');

  return parsed.data;
}

export async function submitRun(request: Request, raw: unknown, userId: WorkspaceId) {
  const input = parseRunRequest(raw);

  return submitOnce(
    request,
    input,
    async (tx) => ({ success: true, run: await persistRun(input, {}, tx, userId) }),
    userId,
  );
}

export async function createRun(
  request: RunRequest & RunOptions,
  transaction: Tx | undefined,
  userId: WorkspaceId,
) {
  assertWorkspaceId(userId);
  const { batchId, ...raw } = request;

  return persistRun(parseRunRequest(raw), { batchId }, transaction, userId);
}

async function persistRun(
  input: z.output<typeof runRequestSchema>,
  { batchId }: RunOptions,
  transaction: Tx | undefined,
  userId: WorkspaceId,
) {
  const persist = async (tx: Tx) => {
    let snapshot: {
      targetSnapshot: TestTarget;
      testId?: string;
      name: string;
      goal: string;
      plan?: Plan | null;
      sourceRunId?: string;
      recordingVersionId?: string;
      recordingSteps?: RecordingOperation[];
      replayEnvironmentSnapshot?: Record<string, unknown> | null;
      mode: 'record' | 'replay';
    };

    if ('draft' in input) {
      snapshot = {
        name: `${input.draft.name} · 草稿试跑`,
        goal: input.draft.goal,
        plan: input.draft.plan,
        targetSnapshot: input.draft.target,
        mode: 'record',
      };
    } else if (input.mode === 'replay') {
      const [source] = await tx
        .select()
        .from(testRuns)
        .where(and(eq(testRuns.id, input.sourceRunId), ownedBy(testRuns, userId)));

      if (!source) throw new WorkspaceError('原执行不存在。', 404);

      if (input.target && !isDeepStrictEqual(input.target, source.targetSnapshot))
        throw new WorkspaceError('运行目标与原录制不兼容。', 409);
      const [version] = input.recordingVersionId
        ? await tx
            .select()
            .from(recordingVersions)
            .where(
              and(
                eq(recordingVersions.id, input.recordingVersionId),
                eq(recordingVersions.runId, source.id),
              ),
            )
        : [];

      if (input.recordingVersionId && !version)
        throw new WorkspaceError('录制版本不存在或不属于此执行。', 404);
      if (isActiveRun(source.status)) throw new WorkspaceError('请等待录制结束后再重新运行。', 409);
      if (!version && (source.status !== 'passed' || !source.replayable))
        throw new WorkspaceError('录制包含失败或无法准确定位的步骤，请重新录制。');
      snapshot = {
        targetSnapshot: source.targetSnapshot,
        testId: source.testId ?? undefined,
        name: source.name,
        goal: source.goal,
        mode: 'replay',
        sourceRunId: source.id,
        recordingVersionId: version?.id,
        plan: source.plan,
        replayEnvironmentSnapshot: source.environmentSnapshot,
        recordingSteps:
          version?.steps.map(recordingOperation) ??
          (
            await tx
              .select()
              .from(runSteps)
              .where(eq(runSteps.runId, source.id))
              .orderBy(asc(runSteps.sequence))
          ).map((row) => recordingOperation(stepRecord(row))),
      };
    } else if ('testId' in input) {
      const [test] = await tx
        .select()
        .from(testCases)
        .where(and(eq(testCases.id, input.testId), ownedBy(testCases, userId)));

      if (!test) throw new WorkspaceError('用例不存在。', 404);
      const target = input.target ?? test.target;

      snapshot = {
        targetSnapshot: target,
        testId: test.id,
        name: test.name,
        goal: test.goal,
        plan: test.plan,
        mode: 'record',
      };
    } else {
      const target = input.target ?? defaultWebTarget(input.url!);

      snapshot = {
        targetSnapshot: target,
        name: '临时测试',
        goal: input.case,
        mode: 'record',
      };
    }

    if (snapshot.mode === 'record' && snapshot.plan)
      snapshot.plan = await resolvePlanPlugins(snapshot.plan, userId, tx);
    if (snapshot.recordingSteps) {
      const pluginSteps = snapshot.recordingSteps.filter(
        (step) => step.action?.platform === 'web' && step.action.action.type === 'plugin',
      );
      const resolved = await resolvePluginInvocations(
        pluginSteps.map((step) => {
          if (step.action?.platform !== 'web' || step.action.action.type !== 'plugin')
            throw new Error('Invalid plugin step');

          return step.action.action.plugin;
        }),
        userId,
        tx,
      );

      pluginSteps.forEach((step, index) => {
        if (step.action?.platform === 'web' && step.action.action.type === 'plugin')
          step.action = {
            ...step.action,
            action: { ...step.action.action, plugin: resolved[index] },
          };
      });
    }

    const [run] = await tx
      .insert(testRuns)
      .values({ ...snapshot, ...ownershipValues(userId), batchId, status: 'queued' })
      .returning();

    return runRecord(run);
  };

  return transaction ? persist(transaction) : db.transaction(persist);
}

/** All cases have already been scoped and share-locked by the suite transaction. */
export async function createCaseRuns(
  tests: Pick<typeof testCases.$inferSelect, 'id' | 'target' | 'name' | 'goal' | 'plan'>[],
  batchId: string,
  tx: Tx,
  userId: WorkspaceId,
) {
  assertWorkspaceId(userId);
  const plans = await resolvePlansPlugins(
    tests.flatMap((test) => (test.plan ? [test.plan] : [])),
    userId,
    tx,
  );
  let planIndex = 0;
  const rows = tests.map((test) => ({
    ...ownershipValues(userId),
    batchId,
    testId: test.id,
    targetSnapshot: test.target,
    name: test.name,
    goal: test.goal,
    mode: 'record' as const,
    status: 'queued' as const,
    plan: test.plan ? plans[planIndex++] : null,
  }));

  for (let offset = 0; offset < rows.length; offset += 200)
    await tx.insert(testRuns).values(rows.slice(offset, offset + 200));
}
