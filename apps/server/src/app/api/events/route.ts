import { requireUserId } from '@api/shared/auth';
import { apiError } from '@testdog/services/http/api';
import { eventStream } from '@api/realtime/eventStream';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    return await eventStream(request, undefined, await requireUserId(request));
  } catch (error) {
    return apiError(error);
  }
}
