import { NextResponse } from 'next/server';
import { requireUserId } from '@api/shared/auth';
import { listSuiteRuns } from '@testdog/services/suites/runs';
import { readPage } from '@testdog/services/shared/pagination';
import { apiError } from '@testdog/services/http/api';

export async function GET(request: Request) {
  try {
    return NextResponse.json(
      await listSuiteRuns(
        readPage(request),
        await requireUserId(request),
        new URL(request.url).searchParams.get('suiteId') ?? undefined,
      ),
    );
  } catch (error) {
    return apiError(error);
  }
}
