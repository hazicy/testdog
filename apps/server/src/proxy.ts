import { NextResponse, type NextRequest } from 'next/server';
import { workspaceAuthorized } from '@api/shared/auth';

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;

  if (path === '/api/auth' || path.startsWith('/api/auth/') || (await workspaceAuthorized(request)))
    return NextResponse.next();

  return NextResponse.json(
    { success: false, message: '请先登录' },
    { status: 401, headers: { 'Cache-Control': 'no-store' } },
  );
}

export const config = { matcher: '/api/:path*' };
