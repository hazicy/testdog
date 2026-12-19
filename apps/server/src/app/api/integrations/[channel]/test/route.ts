import { NextResponse } from 'next/server';
import { requireUserId } from '@api/shared/auth';
import { apiError } from '@testdog/services/http/api';
import { WorkspaceError } from '@testdog/services/shared/errors';
import { submitOnce } from '@testdog/services/shared/idempotency';
import { channelSchema } from '@testdog/contracts/integrations/schemas';
import { queueTest } from '@testdog/services/integrations/repository';

export const runtime = 'nodejs';

export async function POST(request: Request, context: { params: Promise<{ channel: string }> }) {
  try {
    const userId = await requireUserId(request);
    const parsed = channelSchema.safeParse((await context.params).channel);

    if (!parsed.success) throw new WorkspaceError('通知渠道不存在。', 404);

    return NextResponse.json(
      await submitOnce(request, {}, (tx) => queueTest(parsed.data, userId, tx), userId),
      { status: 202 },
    );
  } catch (error) {
    return apiError(error);
  }
}
