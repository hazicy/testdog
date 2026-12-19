import { NextResponse } from 'next/server';
import { requireUserId } from '@api/shared/auth';
import { getSuiteRun, cancelSuiteRun } from '@testdog/services/suites/runs';
import { apiError } from '@testdog/services/http/api';

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  try {
    return NextResponse.json(
      await getSuiteRun((await context.params).id, await requireUserId(request)),
    );
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(request: Request, context: Context) {
  try {
    await cancelSuiteRun((await context.params).id, await requireUserId(request));

    return NextResponse.json({ success: true });
  } catch (error) {
    return apiError(error);
  }
}
