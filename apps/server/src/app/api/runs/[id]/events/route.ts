import { requireUserId } from '@api/shared/auth';
import { eventStream } from '@api/realtime/eventStream';
import { apiError, validId } from '@testdog/services/http/api';

export const runtime = 'nodejs';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;

    validId(id);

    return await eventStream(request, id, await requireUserId(request));
  } catch (error) {
    return apiError(error);
  }
}
