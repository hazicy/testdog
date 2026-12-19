import { requireUserId } from '@api/shared/auth';
import { serveArtifact } from '@testdog/services/runs/artifactResponse';
import { getArtifact } from '@testdog/services/runs/repository';
import { apiError, validId } from '@testdog/services/http/api';

export const runtime = 'nodejs';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; artifactId: string }> },
) {
  try {
    const { id, artifactId } = await context.params;

    validId(id);
    validId(artifactId);

    return await serveArtifact(
      request,
      await getArtifact(id, artifactId, await requireUserId(request)),
    );
  } catch (error) {
    return apiError(error);
  }
}

export const HEAD = GET;
