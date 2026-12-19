import { eq } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

export type WorkspaceId = string;
export const LOCAL_WORKSPACE_ID = '00000000-0000-0000-0000-000000000001';

export function assertWorkspaceId(workspaceId: unknown): asserts workspaceId is WorkspaceId {
  if (typeof workspaceId !== 'string' || !workspaceId)
    throw new TypeError('查询必须指定有效的工作区 ID');
}

export function ownershipValues(workspaceId: WorkspaceId) {
  assertWorkspaceId(workspaceId);

  return { workspaceId };
}

export function rowScope(row: { workspaceId: string }): WorkspaceId {
  return row.workspaceId;
}

export function ownedBy(table: { workspaceId: PgColumn }, workspaceId: WorkspaceId) {
  assertWorkspaceId(workspaceId);

  return eq(table.workspaceId, workspaceId);
}

export function workspaceChannel(workspaceId: WorkspaceId) {
  assertWorkspaceId(workspaceId);

  return `workspace:${workspaceId}`;
}
