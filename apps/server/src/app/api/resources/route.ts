import { requireUserId } from '@api/shared/auth';
import { NextResponse } from 'next/server';
import { listResources } from '@testdog/services/scheduling/scheduler';
import { apiError } from '@testdog/services/http/api';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  try {
    await requireUserId(request);
    const resources = await listResources();

    // Shared capacity catalog; omit lease owners, run IDs and host metadata.
    return NextResponse.json({
      resources: resources.map((resource) => ({
        id: resource.id,
        platform: resource.platform,
        profileId: resource.profileId,
        deviceId: resource.deviceId,
        status: resource.status,
      })),
    });
  } catch (error) {
    return apiError(error);
  }
}
