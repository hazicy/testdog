import { NextResponse, type NextRequest } from 'next/server';
import { apiUrl } from '@/backend';

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;

  if (path === '/api' || path.startsWith('/api/')) {
    const url = apiUrl(path);

    url.search = request.nextUrl.search;

    return NextResponse.rewrite(url);
  }

  if (path === '/' || path === '/login' || path === '/register') return NextResponse.next();

  const session = await fetch(apiUrl('/api'), {
    method: 'HEAD',
    headers: { cookie: request.headers.get('cookie') ?? '' },
    cache: 'no-store',
    redirect: 'manual',
  });

  if (session.status === 401) {
    const url = new URL('/login', request.url);

    url.searchParams.set('callbackURL', path + request.nextUrl.search);

    return NextResponse.redirect(url);
  }

  if (!session.ok) return new NextResponse(null, { status: 503 });

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/',
    '/login',
    '/register',
    '/onboarding/:path*',
    '/cases/:path*',
    '/suites/:path*',
    '/runs/:path*',
    '/issues/:path*',
    '/integrations/:path*',
    '/plugins/:path*',
    '/settings/:path*',
    '/api/:path*',
  ],
};
