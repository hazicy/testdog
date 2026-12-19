import { requireUserId } from '@api/shared/auth';
import { NextResponse } from 'next/server';
import { db } from '@testdog/database';
import { automationBuilds } from '@testdog/database/schema';
import { apiError } from '@testdog/services/http/api';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    await requireUserId(request);
    const builds = await db
      .select({
        id: automationBuilds.id,
        platform: automationBuilds.platform,
        appId: automationBuilds.appId,
        sha256: automationBuilds.sha256,
        createdAt: automationBuilds.createdAt,
      })
      .from(automationBuilds);

    return NextResponse.json({ builds });
  } catch (error) {
    return apiError(error);
  }
}
