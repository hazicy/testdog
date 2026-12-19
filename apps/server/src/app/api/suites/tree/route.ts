import { NextResponse } from 'next/server';
import { requireUserId } from '@api/shared/auth';
import { getSuiteTree } from '@testdog/services/suites/repository';
import { apiError } from '@testdog/services/http/api';

export async function GET(request: Request) {
  try {
    return NextResponse.json(await getSuiteTree(await requireUserId(request)));
  } catch (error) {
    return apiError(error);
  }
}
