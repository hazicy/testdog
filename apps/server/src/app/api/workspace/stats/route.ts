import { requireUserId } from '@api/shared/auth';
import { NextResponse } from 'next/server';
import { workspaceStats } from '@testdog/services/workspace/queries';
import { apiError } from '@testdog/services/http/api';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    return NextResponse.json(await workspaceStats(await requireUserId(request)));
  } catch (error) {
    return apiError(error);
  }
}
