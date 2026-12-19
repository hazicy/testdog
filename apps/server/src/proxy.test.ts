import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { proxy } from '@api/proxy';

const authorized = vi.hoisted(() => vi.fn());

vi.mock('@api/shared/auth', () => ({ workspaceAuthorized: authorized }));

beforeEach(() => {
  authorized.mockReset();
  authorized.mockResolvedValue(false);
});

it.each(['/api', '/api/runs', '/api/events', '/api/runs/abc/artifacts/def'])(
  'protects %s even when accessed without the Web proxy',
  async (path) => {
    const response = await proxy(new NextRequest('http://localhost' + path));

    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
  },
);

it('allows authentication callbacks and checks other requests', async () => {
  await proxy(new NextRequest('http://localhost/api/auth/callback/google'));
  expect(authorized).not.toHaveBeenCalled();
  authorized.mockResolvedValue(true);
  expect((await proxy(new NextRequest('http://localhost/api/runs'))).status).toBe(200);
  expect(authorized).toHaveBeenCalledOnce();
});
