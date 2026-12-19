import { NextResponse } from 'next/server';
import { requireUserId } from '@api/shared/auth';
import { apiError } from '@testdog/services/http/api';
import { readIntegrations } from '@testdog/services/integrations/repository';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    return NextResponse.json(await readIntegrations(await requireUserId(request)));
  } catch (error) {
    return apiError(error);
  }
}
