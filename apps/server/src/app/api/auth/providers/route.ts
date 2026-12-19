import { configuredProviders } from '@api/auth/auth';

export function GET() {
  return Response.json(Object.keys(configuredProviders()));
}
