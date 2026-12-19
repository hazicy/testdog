import { requireUserId } from '@api/shared/auth';
import { NextResponse } from 'next/server';
import { listBrowserLogs } from '@testdog/services/runs/logs';
import { apiError, validId } from '@testdog/services/http/api';

export const runtime = 'nodejs';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;

    validId(id);

    return NextResponse.json(await listBrowserLogs(id, request, await requireUserId(request)));
  } catch (error) {
    return apiError(error);
  }
}
