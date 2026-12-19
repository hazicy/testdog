import { NextResponse } from 'next/server';
import { requireUserId } from '@api/shared/auth';
import { apiError } from '@testdog/services/http/api';
import { readPluginSettings } from '@testdog/services/plugins/repository';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    return NextResponse.json(await readPluginSettings(await requireUserId(request)));
  } catch (error) {
    return apiError(error);
  }
}
