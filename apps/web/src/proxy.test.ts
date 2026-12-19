import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';

import { proxy, config } from '@/proxy';

const authorized = vi.fn();

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  vi.stubGlobal('fetch', authorized);
  authorized.mockReset();
  authorized.mockResolvedValue(new Response(null, { status: 401 }));
});

test('allows public entry points and OAuth callbacks without a session', async () => {
  for (const path of [
    '/',
    '/login',
    '/register',
    '/api/auth/sign-up/email',
    '/api/auth/callback/google',
  ]) {
    expect((await proxy(new NextRequest('http://localhost' + path))).status).toBe(200);
  }

  expect(authorized).not.toHaveBeenCalled();
});

test('protects pages and forwards APIs including evidence and realtime', async () => {
  const page = await proxy(new NextRequest('http://localhost/runs/abc?tab=logs'));

  expect(page.status).toBe(307);
  expect(page.headers.get('location')).toBe(
    'http://localhost/login?callbackURL=%2Fruns%2Fabc%3Ftab%3Dlogs',
  );
  for (const path of ['/api/runs', '/api/events', '/api/runs/abc/artifacts/def']) {
    const result = await proxy(new NextRequest('http://localhost' + path));

    expect(new URL(result.headers.get('x-middleware-rewrite')!).pathname).toBe(path);
  }
});

test('allows authenticated access', async () => {
  authorized.mockResolvedValue(new Response());
  expect((await proxy(new NextRequest('http://localhost/cases'))).status).toBe(200);
});

test.each(['/issues', '/integrations', '/settings'])(
  'protects workspace destination %s and its descendants',
  async (path) => {
    for (const url of [path, `${path}/detail`]) {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
      const response = await proxy(new NextRequest(`http://localhost${url}`));

      expect(response.status).toBe(307);
      expect(new URL(response.headers.get('location')!).searchParams.get('callbackURL')).toBe(url);
    }
  },
);

test('forwards query parameters to the configured API origin', async () => {
  vi.stubEnv('TESTDOG_API_URL', 'http://server:3001');
  try {
    const response = await proxy(new NextRequest('http://localhost/api/runs?q=a%20b&tag=x&tag=y'));

    expect(response.headers.get('x-middleware-rewrite')).toBe(
      'http://server:3001/api/runs?q=a%20b&tag=x&tag=y',
    );
  } finally {
    vi.unstubAllEnvs();
  }
});
