import { ownedBy, type WorkspaceId } from '@testdog/services/shared/ownership';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@testdog/database';
import { recordingVersions, testRuns } from '@testdog/database/schema';
import { parseRecordingScript, ScriptError } from '@testdog/contracts/runs/lib/recordingScript';
import { isActiveRun } from '@testdog/contracts/runs/types';
import { parseDeviceRecordingScript } from '@testdog/contracts/runs/lib/deviceRecording';
import type { RecordingOperation } from '@testdog/contracts/runs/types';
import { WorkspaceError } from '@testdog/services/shared/errors';
import { assertRunAccess } from '@testdog/services/runs/repository';
import { recordingCodeSchema, recordingInputMessage } from '@testdog/contracts/runs/schemas';

const recordingVersionFields = {
  id: recordingVersions.id,
  runId: recordingVersions.runId,
  code: recordingVersions.code,
  createdAt: recordingVersions.createdAt,
  platform: recordingVersions.platform,
  targetSnapshot: recordingVersions.targetSnapshot,
  schemaVersion: recordingVersions.schemaVersion,
};

export async function listRecordingVersions(runId: string, userId: WorkspaceId) {
  await assertRunAccess(runId, userId);

  return db
    .select(recordingVersionFields)
    .from(recordingVersions)
    .where(eq(recordingVersions.runId, runId))
    .orderBy(desc(recordingVersions.createdAt), desc(recordingVersions.id));
}

export async function saveRecordingVersion(runId: string, input: unknown, userId: WorkspaceId) {
  const parsed = recordingCodeSchema.safeParse(input);

  if (!parsed.success) throw new WorkspaceError(recordingInputMessage);
  const code = parsed.data;
  const [run] = await db
    .select({
      status: testRuns.status,
      plan: testRuns.plan,
      targetSnapshot: testRuns.targetSnapshot,
    })
    .from(testRuns)
    .where(and(eq(testRuns.id, runId), ownedBy(testRuns, userId)));

  if (!run) throw new WorkspaceError('执行记录不存在。', 404);
  if (isActiveRun(run.status)) throw new WorkspaceError('请等待录制结束后编辑。', 409);
  let steps: RecordingOperation[];

  try {
    steps =
      run.targetSnapshot.platform !== 'web'
        ? parseDeviceRecordingScript(code, run.targetSnapshot.platform)
        : parseRecordingScript(code);
  } catch (error) {
    throw new WorkspaceError(
      error instanceof ScriptError
        ? error.message
        : '等待参数须为有效条件，超时范围为 1000–5000 毫秒。',
    );
  }

  for (const step of steps) {
    if (step.planNodeId && (!run.plan || !Object.hasOwn(run.plan.nodes, step.planNodeId)))
      throw new WorkspaceError(`计划节点 ${step.planNodeId} 不存在。`);
  }

  const [version] = await db
    .insert(recordingVersions)
    .values({
      runId,
      code,
      steps,
      platform: run.targetSnapshot.platform,
      targetSnapshot: run.targetSnapshot,
    })
    .returning(recordingVersionFields);

  return version;
}
