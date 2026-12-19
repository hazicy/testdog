import { logger } from '@testdog/services/infrastructure/logger';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import { db } from '@testdog/database';
import {
  testRuns,
  runDetailVersions,
  runSteps,
  runArtifacts,
  runBrowserLogs,
  automationRunEvents,
} from '@testdog/database/schema';
import type { TestRun, ExecutionStep, RunArtifact } from '@testdog/contracts/runs/types';
import { assertWorkspaceId, ownedBy, type WorkspaceId } from '@testdog/services/shared/ownership';
import { WorkspaceError } from '@testdog/services/shared/errors';
import { runWrite } from '@testdog/services/scheduling/lease';
import { storeArtifactFile } from '@testdog/services/runs/artifactStorage';
import { matchesEtag } from '@testdog/services/http/jsonResponse';
import { runRecord, stepRecord, artifactRecord } from '@testdog/services/runs/mappers';

export async function getRun(id: string, options: { userId: WorkspaceId }): Promise<TestRun> {
  assertWorkspaceId(options?.userId);

  return readRun(id, and(eq(testRuns.id, id), ownedBy(testRuns, options.userId))!);
}

export function getRunInternal(id: string): Promise<TestRun> {
  return readRun(id, eq(testRuns.id, id));
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function getRunRepresentation(
  id: string,
  userId: WorkspaceId,
  condition: string | null,
) {
  assertWorkspaceId(userId);
  const filter = and(eq(testRuns.id, id), ownedBy(testRuns, userId))!;

  return db.transaction(
    async (tx) => {
      const [row] = await tx
        .select({ version: runDetailVersions.version })
        .from(testRuns)
        .innerJoin(runDetailVersions, eq(runDetailVersions.runId, testRuns.id))
        .where(filter);

      if (!row) throw new WorkspaceError('执行记录不存在。', 404);
      // Increment the format version whenever the JSON representation changes in code.
      const etag = `W/"run-detail-v1:${id}:${row.version}"`;

      return {
        etag,
        run: matchesEtag(condition, etag) ? undefined : await readRunSnapshot(tx, id, filter),
      };
    },
    { isolationLevel: 'repeatable read' },
  );
}

async function readRun(id: string, filter: SQL): Promise<TestRun> {
  return db.transaction((tx) => readRunSnapshot(tx, id, filter), {
    isolationLevel: 'repeatable read',
  });
}

async function readRunSnapshot(tx: Tx, id: string, filter: SQL): Promise<TestRun> {
  const [row] = await tx.select().from(testRuns).where(filter);

  if (!row) throw new WorkspaceError('执行记录不存在。', 404);
  const run = runRecord(row);
  const [steps, artifacts, events] = await Promise.all([
    tx.select().from(runSteps).where(eq(runSteps.runId, id)).orderBy(asc(runSteps.sequence)),
    tx
      .select()
      .from(runArtifacts)
      .where(eq(runArtifacts.runId, id))
      .orderBy(asc(runArtifacts.elapsedMs), asc(runArtifacts.capturedAt), asc(runArtifacts.id)),
    tx
      .select({ at: automationRunEvents.at, message: automationRunEvents.message })
      .from(automationRunEvents)
      .where(eq(automationRunEvents.runId, id))
      .orderBy(asc(automationRunEvents.sequence)),
  ]);

  return {
    ...run,
    events: events.map((event) => ({ ...event, at: new Date(event.at).toISOString() })),
    steps: steps.map(stepRecord),
    artifacts: artifacts.map(artifactRecord),
  };
}

export async function appendEvent(id: string, message: string) {
  return runWrite(id, async (tx) => {
    const [run] = await tx
      .select({ attempt: testRuns.attempt })
      .from(testRuns)
      .where(eq(testRuns.id, id));
    // runWrite holds the run lock, so concurrent appends cannot reuse a sequence.
    const [last] = await tx
      .select({ sequence: sql<number>`coalesce(max(${automationRunEvents.sequence}), 0)` })
      .from(automationRunEvents)
      .where(eq(automationRunEvents.runId, id));

    await tx.insert(automationRunEvents).values({
      runId: id,
      attempt: run.attempt,
      sequence: last.sequence + 1,
      at: new Date().toISOString(),
      message,
    });
  });
}

export async function savePlan(id: string, plan: TestRun['plan']) {
  return runWrite(id, async (tx) => {
    await tx.update(testRuns).set({ plan }).where(eq(testRuns.id, id));
  });
}

export async function insertStep(step: ExecutionStep) {
  return runWrite(step.runId, async (tx) => {
    await tx.insert(runSteps).values(step);
  });
}

export async function finishStep(id: string, patch: Partial<ExecutionStep>) {
  const [existing] = await db
    .select({ runId: runSteps.runId })
    .from(runSteps)
    .where(eq(runSteps.id, id));

  if (!existing) throw new WorkspaceError('步骤不存在', 404);

  return runWrite(existing.runId, async (tx) => {
    await tx.update(runSteps).set(patch).where(eq(runSteps.id, id));
  });
}

export async function insertArtifact(artifact: RunArtifact, path: string) {
  const stored = await storeArtifactFile(artifact.runId, artifact.id, path, artifact.contentType);

  try {
    return await runWrite(artifact.runId, async (tx) => {
      await tx.insert(runArtifacts).values({ ...artifact, path: stored.path });
    });
  } catch (error) {
    await stored
      .rollback()
      .catch((err) =>
        logger.error(
          { err, runId: artifact.runId, artifactId: artifact.id },
          'Artifact cleanup failed',
        ),
      );
    throw error;
  }
}

export async function getArtifact(runId: string, id: string, userId: WorkspaceId) {
  await assertRunAccess(runId, userId);

  const [artifact] = await db
    .select()
    .from(runArtifacts)
    .where(and(eq(runArtifacts.runId, runId), eq(runArtifacts.id, id)));

  if (!artifact) throw new WorkspaceError('画面附件不存在。', 404);

  return artifact;
}

export async function appendBrowserLogs(
  id: string,
  logs: import('@testdog/contracts/runs/types').BrowserLog[],
) {
  if (!logs.length) return;

  return runWrite(id, async (tx) => {
    await tx
      .insert(runBrowserLogs)
      .values(logs.map((data) => ({ id: data.id, runId: id, data })))
      .onConflictDoNothing();
  });
}

// User-facing reads always require an explicit authenticated scope.
export async function assertRunAccess(id: string, userId: WorkspaceId) {
  const [run] = await db
    .select({ id: testRuns.id })
    .from(testRuns)
    .where(and(eq(testRuns.id, id), ownedBy(testRuns, userId)));

  if (!run) throw new WorkspaceError('执行记录不存在。', 404);
}
