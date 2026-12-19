import { requireUserId } from '@api/shared/auth';
import { NextResponse } from 'next/server';
import { getRunRepresentation } from '@testdog/services/runs/repository';
import { requestCancellation } from '@testdog/services/runs/lifecycle';
import { apiError, validId } from '@testdog/services/http/api';
import { jsonResponse } from '@testdog/services/http/jsonResponse';

export const runtime = 'nodejs';
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  try {
    const { id } = await context.params;

    validId(id);

    const { run, etag } = await getRunRepresentation(
      id,
      await requireUserId(request),
      request.headers.get('if-none-match'),
    );

    return jsonResponse(request, { run }, etag);
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(request: Request, context: Context) {
  try {
    const { id } = await context.params;

    validId(id);
    await requestCancellation(id, await requireUserId(request));

    return NextResponse.json({ success: true });
  } catch (error) {
    return apiError(error);
  }
}
