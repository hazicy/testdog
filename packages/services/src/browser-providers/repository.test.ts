import { defaultWebTarget } from '@testdog/contracts/execution/target';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const isolated = vi.hoisted(() => ({
  client: undefined as import('@electric-sql/pglite').PGlite | undefined,
}));

vi.mock('@testdog/database', async () => {
  const result = await (
    await import('@testdog/services/testing/testDatabase')
  ).createTestDatabase();

  isolated.client = result.client;

  return { db: result.db };
});
vi.mock('@api/shared/auth', () => ({
  requireUserId: async (request: Request) => {
    const user = request.headers.get('test-user');

    if (!user) {
      const { WorkspaceError } = await import('@testdog/services/shared/errors');

      throw new WorkspaceError('请先登录', 401);
    }

    return user;
  },
}));
import { db } from '@testdog/database';
import {
  authUsers,
  browserProviderIntegrations,
  testRuns,
  workspaces,
} from '@testdog/database/schema';
import { LOCAL_WORKSPACE_ID } from '@testdog/services/shared/ownership';
import { eq } from 'drizzle-orm';
import { decryptSecret } from '@testdog/services/infrastructure/secrets';
import {
  browserProviderDefinitions,
  type BrowserProviderDefinition,
} from '@testdog/services/browser-providers/registry';
import { browserlessProvider } from '@testdog/drivers/web/providers/browserless';
import {
  readBrowserProviders,
  saveBrowserProvider,
  savedBrowserProvider,
  browserProviderForRun,
} from '@testdog/services/browser-providers/repository';
import { PUT } from '../../../../apps/server/src/app/api/integrations/browser-providers/[provider]/route';

const input = {
  version: 0,
  enabled: true,
  endpoint: 'wss://example.com/chromium/playwright?token=embedded',
  token: 'secret-token',
};

const aliceWorkspace = '00000000-0000-4000-8000-00000000000a';
const bobWorkspace = '00000000-0000-4000-8000-00000000000b';

beforeEach(async () => {
  vi.stubEnv('TESTDOG_INTEGRATION_SECRET', 'browser-provider-test-secret-at-least-32-characters');
  await isolated.client!.exec(
    'TRUNCATE auth_users, browser_provider_integrations, test_runs CASCADE',
  );
  await db.insert(authUsers).values([
    { id: 'alice', name: 'Alice', email: 'alice@example.com' },
    { id: 'bob', name: 'Bob', email: 'bob@example.com' },
  ]);
  await db
    .insert(workspaces)
    .values([
      { id: LOCAL_WORKSPACE_ID, name: 'Local', kind: 'personal' },
      { id: aliceWorkspace, name: 'Alice', kind: 'personal', ownerUserId: 'alice' },
      { id: bobWorkspace, name: 'Bob', kind: 'personal', ownerUserId: 'bob' },
    ])
    .onConflictDoNothing();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await isolated.client!.close();
});

describe('browser provider configuration', () => {
  it('encrypts credentials, returns only status, preserves blank values and supports clearing embedded tokens', async () => {
    const saved = await saveBrowserProvider('browserless', input, aliceWorkspace);

    expect(saved).toMatchObject({
      version: 1,
      enabled: true,
      configured: true,
      hasCredentials: true,
    });
    expect(JSON.stringify(saved)).not.toContain('secret-token');
    expect(saved).not.toHaveProperty('endpoint');
    const [row] = await db.select().from(browserProviderIntegrations);

    expect(row.encryptedConfig).not.toContain('secret-token');
    expect(decryptSecret(row.encryptedConfig, aliceWorkspace, 'browserless')).toEqual({
      endpoint: 'wss://example.com/chromium/playwright',
      token: 'secret-token',
    });
    await saveBrowserProvider('browserless', { version: 1, enabled: false }, aliceWorkspace);
    expect((await savedBrowserProvider('browserless', aliceWorkspace)).config).toMatchObject({
      token: 'secret-token',
    });
    const cleared = await saveBrowserProvider(
      'browserless',
      { version: 2, enabled: true, clearToken: true },
      aliceWorkspace,
    );

    expect(cleared.hasCredentials).toBe(false);
    expect((await savedBrowserProvider('browserless', aliceWorkspace)).config).not.toHaveProperty(
      'token',
    );
  });
  it('isolates users and local unassigned configuration and resolves the persisted run owner', async () => {
    await saveBrowserProvider('browserless', input, aliceWorkspace);
    await saveBrowserProvider(
      'browserless',
      { ...input, token: 'local-token' },
      LOCAL_WORKSPACE_ID,
    );
    expect((await readBrowserProviders(bobWorkspace))[0].configured).toBe(false);
    const [run] = await db
      .insert(testRuns)
      .values({
        workspaceId: aliceWorkspace,
        name: 'run',
        goal: 'test',
        targetSnapshot: defaultWebTarget('https://example.com'),
        status: 'queued',
      })
      .returning();

    expect((await browserProviderForRun(run.id, 'chromium'))!.config).toMatchObject({
      token: 'secret-token',
    });
    expect(await browserProviderForRun(run.id, 'webkit')).toBeUndefined();
    await db.update(testRuns).set({ workspaceId: bobWorkspace }).where(eq(testRuns.id, run.id));
    expect(await browserProviderForRun(run.id, 'chromium')).toBeUndefined();
    await expect(savedBrowserProvider('browserless', bobWorkspace)).rejects.toThrow('请先保存');
    await expect(
      browserProviderForRun('00000000-0000-4000-8000-000000000000', 'chromium'),
    ).rejects.toThrow('执行记录不存在');
  });
  it('rejects stale versions and invalid endpoints and handles unknown providers', async () => {
    await saveBrowserProvider('browserless', input, aliceWorkspace);
    await expect(saveBrowserProvider('browserless', input, aliceWorkspace)).rejects.toMatchObject({
      status: 409,
    });
    for (const endpoint of [
      'https://example.com/chromium/playwright',
      'ws://user:password@example.com/chromium/playwright',
      'wss://example.com',
      'wss://example.com/webkit/playwright',
    ]) {
      await expect(
        saveBrowserProvider('browserless', { ...input, version: 1, endpoint }, aliceWorkspace),
      ).rejects.toThrow('配置无效');
    }

    await expect(saveBrowserProvider('unknown', input, aliceWorkspace)).rejects.toMatchObject({
      status: 404,
    });
  });
  it('fails visibly for unreadable enabled configurations and allows full replacement', async () => {
    await saveBrowserProvider('browserless', input, aliceWorkspace);
    await db.update(browserProviderIntegrations).set({ encryptedConfig: 'corrupt' });
    expect((await readBrowserProviders(aliceWorkspace))[0]).toMatchObject({
      configured: false,
      configurationError: expect.any(String),
    });
    await expect(savedBrowserProvider('browserless', aliceWorkspace)).rejects.toThrow('无法解密');
    await expect(
      saveBrowserProvider('browserless', { version: 1, enabled: true }, aliceWorkspace),
    ).rejects.toThrow('完整配置');
    expect(
      await saveBrowserProvider('browserless', { ...input, version: 1 }, aliceWorkspace),
    ).toMatchObject({ configured: true });
  });
  it('switches active providers through the generic store without changing runtime code', async () => {
    const definitions = browserProviderDefinitions as BrowserProviderDefinition[];

    // A fake second adapter proves the extension point without pretending to implement BrowserStack.
    definitions.push({
      ...definitions[0],
      name: 'Test provider',
      adapter: { ...browserlessProvider, id: 'test-provider' },
    });
    try {
      await saveBrowserProvider('browserless', input, aliceWorkspace);
      await saveBrowserProvider('test-provider', input, aliceWorkspace);
      const results = await readBrowserProviders(aliceWorkspace);

      expect(results.find((row) => row.provider === 'browserless')).toMatchObject({
        enabled: false,
        version: 2,
      });
      expect(results.find((row) => row.provider === 'test-provider')).toMatchObject({
        enabled: true,
      });
      const [row] = await db
        .select()
        .from(browserProviderIntegrations)
        .where(eq(browserProviderIntegrations.provider, 'test-provider'));

      expect(() => decryptSecret(row.encryptedConfig, aliceWorkspace, 'browserless')).toThrow();
    } finally {
      definitions.pop();
    }
  });
  it('rejects unauthenticated saves', async () => {
    const response = await PUT(
      new Request('http://localhost/api/integrations/browser-providers/browserless', {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
      { params: Promise.resolve({ provider: 'browserless' }) },
    );

    expect(response.status).toBe(401);
    expect(await db.select().from(browserProviderIntegrations)).toHaveLength(0);
  });
  it('authenticates the generic save endpoint and returns safe status', async () => {
    const response = await PUT(
      new Request('http://localhost/api/integrations/browser-providers/browserless', {
        method: 'PUT',
        headers: { 'test-user': aliceWorkspace, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      }),
      { params: Promise.resolve({ provider: 'browserless' }) },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      integration: { provider: 'browserless', configured: true },
    });
    const [row] = await db.select().from(browserProviderIntegrations);

    expect(row.workspaceId).toBe(aliceWorkspace);
  });
});
