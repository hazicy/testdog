import {
  ownershipValues,
  assertWorkspaceId,
  ownedBy,
  type WorkspaceId,
} from '@testdog/services/shared/ownership';
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@testdog/database';
import { submissionRequests } from '@testdog/database/schema';
import { WorkspaceError } from '@testdog/services/shared/errors';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;

  return JSON.stringify(value) ?? 'null';
}

export async function submitOnce<T extends Record<string, unknown>>(
  request: Request,
  payload: unknown,
  create: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<T>,
  userId: WorkspaceId,
): Promise<T> {
  assertWorkspaceId(userId);
  const key = request.headers.get('Idempotency-Key');

  if (key && !z.uuid().safeParse(key).success) throw new WorkspaceError('提交请求 ID 无效。');
  const fingerprint = createHash('sha256')
    .update(`${new URL(request.url).pathname}:${canonical(payload)}`)
    .digest('hex');

  return db.transaction(async (tx) => {
    if (!key) return create(tx);
    const inserted = await tx
      .insert(submissionRequests)
      .values({ key, fingerprint, ...ownershipValues(userId) })
      .onConflictDoNothing()
      .returning();

    if (!inserted.length) {
      const [existing] = await tx
        .select()
        .from(submissionRequests)
        .where(and(eq(submissionRequests.key, key), ownedBy(submissionRequests, userId)));

      if (existing.fingerprint !== fingerprint)
        throw new WorkspaceError('同一请求 ID 不能提交不同参数。', 409);

      return existing.response as T;
    }

    const response = await create(tx);

    await tx
      .update(submissionRequests)
      .set({ response })
      .where(and(eq(submissionRequests.key, key), ownedBy(submissionRequests, userId)));

    return response;
  });
}
