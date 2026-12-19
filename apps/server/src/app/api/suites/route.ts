import { NextResponse } from 'next/server';
import { requireUserId } from '@api/shared/auth';
import { listSuites, saveSuite } from '@testdog/services/suites/repository';
import { readPage } from '@testdog/services/shared/pagination';
import { apiError } from '@testdog/services/http/api';

export async function GET(request: Request) {
  try {
    return NextResponse.json(await listSuites(readPage(request), await requireUserId(request)));
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const scope = await requireUserId(request);

    return NextResponse.json(
      await saveSuite(undefined, await request.json().catch(() => null), scope),
      { status: 201 },
    );
  } catch (error) {
    return apiError(error);
  }
}
