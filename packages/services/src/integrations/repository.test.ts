import { defaultWebTarget, targetUrl } from '@testdog/contracts/execution/target';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

const isolated = vi.hoisted(() => ({
  client: undefined as import('@electric-sql/pglite').PGlite | undefined,
}));
const send = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@testdog/database', async () => {
  const result = await (
    await import('@testdog/services/testing/testDatabase')
  ).createTestDatabase();

  isolated.client = result.client;

  return { db: result.db };
});
vi.mock('@testdog/services/integrations/delivery', () => ({ sendNotification: send }));
vi.mock('@api/shared/auth', async () => {
  const { WorkspaceError } = await import('@testdog/services/shared/errors');

  return {
    requireUserId: async (request: Request) => {
      const user = request.headers.get('test-user');

      if (!user) throw new WorkspaceError('请先登录', 401);

      return user;
    },
  };
});
import { db } from '@testdog/database';
import {
  authUsers,
  notificationIntegrations,
  notificationDeliveries,
  notificationEventRecords,
  testRuns,
  issues,
  issueOccurrences,
  issueVerifications,
  workspaces,
} from '@testdog/database/schema';
import { eq, sql } from 'drizzle-orm';
import {
  readIntegrations,
  saveIntegration,
  queueTest,
  retryDelivery,
} from '@testdog/services/integrations/repository';
import { dispatchNotifications } from '@testdog/services/integrations/dispatcher';
import { decryptSecret, encryptSecret } from '@testdog/services/infrastructure/secrets';
import { POST as testEndpoint } from '../../../../apps/server/src/app/api/integrations/[channel]/test/route';
import { PUT as saveEndpoint } from '../../../../apps/server/src/app/api/integrations/[channel]/route';

const aliceWorkspace = '00000000-0000-4000-8000-00000000000a';
const bobWorkspace = '00000000-0000-4000-8000-00000000000b';

beforeEach(async () => {
  vi.stubEnv('TESTDOG_SMTP_HOST', '');
  vi.stubEnv('TESTDOG_INTEGRATION_SECRET', 'integration-test-secret-at-least-32-characters');
  await isolated.client!.exec(
    'TRUNCATE auth_users, notification_integrations, notification_events, notification_deliveries, test_runs, issues, submission_requests CASCADE',
  );
  await db.insert(authUsers).values([
    { id: aliceWorkspace, name: 'Alice', email: 'alice@example.com' },
    { id: bobWorkspace, name: 'Bob', email: 'bob@example.com' },
  ]);
  await db
    .insert(workspaces)
    .values([
      { id: aliceWorkspace, name: 'Alice', kind: 'personal', ownerUserId: aliceWorkspace },
      { id: bobWorkspace, name: 'Bob', kind: 'personal', ownerUserId: bobWorkspace },
    ])
    .onConflictDoNothing();
  send.mockReset();
  send.mockResolvedValue();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await isolated.client!.close();
});
const input = {
  version: 0,
  enabled: true,
  events: ['run.failed', 'issue.created', 'issue.status_changed', 'verification.completed'],
  webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-hook',
  signingSecret: 'test-signing-secret',
};

async function failedRun(workspaceId = aliceWorkspace) {
  const [run] = await db
    .insert(testRuns)
    .values({
      workspaceId,
      name: '测试失败',
      goal: 'check',
      targetSnapshot: defaultWebTarget('https://example.com'),
      status: 'queued',
    })
    .returning();

  await db.update(testRuns).set({ status: 'failed' }).where(eq(testRuns.id, run.id));

  return run;
}

it('encrypts credentials, retains blank secrets, rejects stale configuration and isolates owners', async () => {
  const view = await saveIntegration('feishu', input, aliceWorkspace);
  const [row] = await db.select().from(notificationIntegrations);

  expect(row.encryptedConfig).not.toContain('test-hook');
  expect(row.encryptedConfig).not.toContain('test-signing-secret');
  expect(JSON.stringify(view)).not.toContain('test-hook');
  expect(decryptSecret(row.encryptedConfig, aliceWorkspace, 'feishu')).toMatchObject({
    webhookUrl: input.webhookUrl,
  });
  expect(() => decryptSecret(row.encryptedConfig, bobWorkspace, 'feishu')).toThrow('无法解密');
  expect(
    (await readIntegrations(bobWorkspace)).integrations.every((item) => !item.configured),
  ).toBe(true);
  const saved = await saveIntegration(
    'feishu',
    { version: 1, enabled: true, events: ['run.failed'] },
    aliceWorkspace,
  );

  expect(saved.hasSigningSecret).toBe(true);
  await expect(saveIntegration('feishu', input, aliceWorkspace)).rejects.toMatchObject({
    status: 409,
  });
  await saveIntegration(
    'feishu',
    { version: 2, enabled: false, events: [], clearSigningSecret: true },
    aliceWorkspace,
  );
  expect((await readIntegrations(aliceWorkspace)).integrations[0].hasSigningSecret).toBe(false);
});

const emailInput = {
  version: 0,
  enabled: true,
  events: ['run.failed'],
  recipients: ['recipient@example.com'],
};

function configureSmtp() {
  vi.stubEnv('TESTDOG_SMTP_HOST', 'smtp.platform.example.com');
  vi.stubEnv('TESTDOG_SMTP_PORT', '465');
  vi.stubEnv('TESTDOG_SMTP_USERNAME', 'platform@example.com');
  vi.stubEnv('TESTDOG_SMTP_PASSWORD', 'platform-secret');
  vi.stubEnv('TESTDOG_SMTP_FROM', 'platform@example.com');
}

it('stores only email preferences and rejects user-supplied SMTP parameters', async () => {
  const view = await saveIntegration('email', emailInput, aliceWorkspace);

  expect(view.email).toEqual({ recipients: emailInput.recipients });
  const [row] = await db.select().from(notificationIntegrations);

  expect(decryptSecret(row.encryptedConfig, aliceWorkspace, 'email')).toEqual({
    recipients: emailInput.recipients,
  });
  expect((await readIntegrations(aliceWorkspace)).emailAvailable).toBe(false);
  configureSmtp();
  const result = await readIntegrations(aliceWorkspace);

  expect(result.emailAvailable).toBe(true);
  expect(JSON.stringify(result)).not.toMatch(
    /platform-secret|smtp.platform|platform@example|hasPassword/,
  );
  for (const extra of [
    { host: 'smtp.user.example.com' },
    { port: 465 },
    { username: 'user' },
    { password: 'secret' },
    { from: 'user@example.com' },
  ]) {
    await expect(
      saveIntegration('email', { ...emailInput, version: 1, ...extra }, aliceWorkspace),
    ).rejects.toThrow('通知配置无效');
  }
});

it('reads legacy recipients without exposing SMTP settings and removes legacy credentials on save', async () => {
  const legacy = {
    host: 'smtp.legacy.example.com',
    port: 465 as const,
    username: 'legacy@example.com',
    password: 'legacy-secret',
    from: 'legacy@example.com',
    recipients: emailInput.recipients,
  };

  await db.insert(notificationIntegrations).values({
    workspaceId: aliceWorkspace,
    channel: 'email',
    version: 3,
    enabled: true,
    events: ['run.failed'],
    encryptedConfig: encryptSecret(legacy, aliceWorkspace, 'email'),
  });
  const result = await readIntegrations(aliceWorkspace);

  expect(result.integrations[1]).toMatchObject({
    version: 3,
    enabled: true,
    events: ['run.failed'],
    email: { recipients: legacy.recipients },
  });
  expect(JSON.stringify(result)).not.toMatch(
    /legacy-secret|smtp.legacy|legacy@example|hasPassword/,
  );
  await saveIntegration('email', { ...emailInput, version: 3 }, aliceWorkspace);
  const [row] = await db.select().from(notificationIntegrations);

  expect(decryptSecret(row.encryptedConfig, aliceWorkspace, 'email')).toEqual({
    recipients: legacy.recipients,
  });
});

it('allows saving email preferences without platform SMTP but blocks test and retry requests', async () => {
  await saveIntegration('email', emailInput, aliceWorkspace);
  await expect(
    db.transaction((tx) => queueTest('email', aliceWorkspace, tx)),
  ).rejects.toMatchObject({
    status: 503,
  });
  await expect(retryDelivery('email', randomUUID(), aliceWorkspace)).rejects.toMatchObject({
    status: 503,
  });
  expect(await db.select().from(notificationDeliveries)).toHaveLength(0);
  configureSmtp();
  await db.transaction((tx) => queueTest('email', aliceWorkspace, tx));
  await dispatchNotifications();
  expect(send).toHaveBeenCalledWith(
    'email',
    { recipients: emailInput.recipients },
    expect.any(Object),
    expect.any(String),
  );
});

it('validates email recipients and subscriptions and preserves owner and version checks', async () => {
  for (const recipients of [
    [],
    ['invalid'],
    Array.from({ length: 11 }, (_, i) => `user${i}@example.com`),
  ]) {
    await expect(
      saveIntegration('email', { ...emailInput, recipients }, aliceWorkspace),
    ).rejects.toThrow('通知配置无效');
  }

  await expect(
    saveIntegration('email', { ...emailInput, events: [] }, aliceWorkspace),
  ).rejects.toThrow('至少选择一个事件');
  await saveIntegration('email', emailInput, aliceWorkspace);
  expect((await readIntegrations(bobWorkspace)).integrations[1].configured).toBe(false);
  await expect(saveIntegration('email', emailInput, aliceWorkspace)).rejects.toMatchObject({
    status: 409,
  });
  await saveIntegration(
    'email',
    { ...emailInput, version: 1, recipients: ['updated@example.com'] },
    aliceWorkspace,
  );
  expect((await readIntegrations(aliceWorkspace)).integrations[1].email?.recipients).toEqual([
    'updated@example.com',
  ]);
});

it('queues committed events exactly once for matching subscriptions and never for other users', async () => {
  await saveIntegration('feishu', input, aliceWorkspace);
  const run = await failedRun();

  await db.update(testRuns).set({ error: 'Updated details' }).where(eq(testRuns.id, run.id));
  await failedRun(bobWorkspace);
  expect(await db.select().from(notificationDeliveries)).toHaveLength(1);
  await expect(
    db.transaction(async (tx) => {
      await tx.insert(issues).values({ workspaceId: aliceWorkspace, title: 'rolled back issue' });
      throw new Error('rollback');
    }),
  ).rejects.toThrow('rollback');
  expect(await db.select().from(notificationDeliveries)).toHaveLength(1);
  const [issue] = await db
    .insert(issues)
    .values({ workspaceId: aliceWorkspace, title: 'new issue' })
    .returning();

  await db.update(issues).set({ status: 'in_progress', version: 2 }).where(eq(issues.id, issue.id));
  await db.update(issues).set({ title: 'Updated issue title' }).where(eq(issues.id, issue.id));
  expect(
    (await db.select().from(notificationEventRecords)).map((item) => item.eventType).sort(),
  ).toEqual(['issue.created', 'issue.status_changed', 'run.failed']);
  const [verificationRun] = await db
    .insert(testRuns)
    .values({
      workspaceId: aliceWorkspace,
      name: 'regression',
      goal: 'check',
      targetSnapshot: defaultWebTarget('https://example.com'),
      status: 'queued',
    })
    .returning();
  const [source] = await db
    .insert(issueOccurrences)
    .values({
      issueId: issue.id,
      runId: run.id,
      snapshot: {
        name: run.name,
        goal: run.goal,
        url: targetUrl(run.targetSnapshot),
        artifacts: [],
      },
    })
    .returning();

  await db
    .insert(issueVerifications)
    .values({ issueId: issue.id, runId: verificationRun.id, occurrenceId: source.id });
  await db.update(testRuns).set({ status: 'passed' }).where(eq(testRuns.id, verificationRun.id));
  expect((await db.select().from(notificationEventRecords)).at(-1)?.eventType).toBe(
    'verification.completed',
  );
  await dispatchNotifications();
  expect(send).toHaveBeenCalledTimes(4);
  expect(
    (await readIntegrations(aliceWorkspace)).deliveries.every((item) => item.status === 'sent'),
  ).toBe(true);
  expect((await readIntegrations(bobWorkspace)).deliveries).toEqual([]);
});

it('retries delivery failures, recovers abandoned claims and cancels old configurations', async () => {
  await saveIntegration('feishu', input, aliceWorkspace);
  await failedRun();
  send.mockRejectedValue(new Error('飞书拒绝通知。'));
  await dispatchNotifications();
  let [delivery] = await db.select().from(notificationDeliveries);

  expect(delivery).toMatchObject({ status: 'pending', attempts: 1, lastError: '飞书拒绝通知。' });
  for (let index = 0; index < 2; index++) {
    await db
      .update(notificationDeliveries)
      .set({ nextAttemptAt: sql`now() - interval '1 second'` })
      .where(eq(notificationDeliveries.id, delivery.id));
    await dispatchNotifications();
  }

  [delivery] = await db.select().from(notificationDeliveries);
  expect(delivery).toMatchObject({ status: 'failed', attempts: 3 });
  await expect(retryDelivery('feishu', delivery.id, bobWorkspace)).rejects.toMatchObject({
    status: 404,
  });
  await retryDelivery('feishu', delivery.id, aliceWorkspace);
  await db
    .update(notificationDeliveries)
    .set({
      status: 'sending',
      attempts: 1,
      leaseToken: randomUUID(),
      leaseUntil: sql`now() - interval '1 second'`,
    })
    .where(eq(notificationDeliveries.id, delivery.id));
  send.mockResolvedValue();
  await dispatchNotifications();
  expect((await db.select().from(notificationDeliveries))[0]).toMatchObject({
    status: 'sent',
    attempts: 2,
  });
  await failedRun();
  await saveIntegration('feishu', { version: 1, enabled: false, events: [] }, aliceWorkspace);
  await dispatchNotifications();
  expect((await db.select().from(notificationDeliveries)).at(-1)?.status).toBe('skipped');
});

it('dispatches a mixed-owner batch using each delivery configuration and payload', async () => {
  await saveIntegration('feishu', input, aliceWorkspace);
  const bobWebhook = 'https://open.feishu.cn/open-apis/bot/v2/hook/bob-hook';

  await saveIntegration('feishu', { ...input, webhookUrl: bobWebhook }, bobWorkspace);
  const aliceRun = await failedRun(aliceWorkspace);
  const bobRun = await failedRun(bobWorkspace);

  await dispatchNotifications(10);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledWith(
    'feishu',
    expect.objectContaining({ webhookUrl: input.webhookUrl }),
    expect.objectContaining({ path: `/runs/${aliceRun.id}` }),
    expect.any(String),
  );
  expect(send).toHaveBeenCalledWith(
    'feishu',
    expect.objectContaining({ webhookUrl: bobWebhook }),
    expect.objectContaining({ path: `/runs/${bobRun.id}` }),
    expect.any(String),
  );
  expect((await readIntegrations(aliceWorkspace)).deliveries[0].status).toBe('sent');
  expect((await readIntegrations(bobWorkspace)).deliveries[0].status).toBe('sent');
  await dispatchNotifications();
  expect(send).toHaveBeenCalledTimes(2);
});

it('queues explicit tests while disabled and enforces route authentication, idempotency and throttling', async () => {
  const context = { params: Promise.resolve({ channel: 'feishu' }) };
  const request = (key: string, user = aliceWorkspace) =>
    new Request('http://localhost/api/integrations/feishu/test', {
      method: 'POST',
      headers: { 'Idempotency-Key': key, ...(user ? { 'test-user': user } : {}) },
    });

  expect((await testEndpoint(request(randomUUID(), ''), context)).status).toBe(401);
  expect((await testEndpoint(request(randomUUID()), context)).status).toBe(400);
  const save = new Request('http://localhost/api/integrations/feishu', {
    method: 'PUT',
    headers: { 'test-user': aliceWorkspace, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...input, enabled: false }),
  });

  expect((await saveEndpoint(save, context)).status).toBe(200);
  const key = randomUUID();
  const first = await (await testEndpoint(request(key), context)).json();
  const second = await (await testEndpoint(request(key), context)).json();

  expect(first.deliveryId).toBe(second.deliveryId);
  expect((await testEndpoint(request(randomUUID()), context)).status).toBe(429);
  await expect(db.transaction((tx) => queueTest('feishu', bobWorkspace, tx))).rejects.toThrow(
    '保存通知配置',
  );
  await dispatchNotifications();
  expect(send).toHaveBeenCalledTimes(1);
});

it('allows replacing credentials after encryption key rotation without exposing old secrets', async () => {
  await saveIntegration('feishu', input, aliceWorkspace);
  vi.stubEnv('TESTDOG_INTEGRATION_SECRET', 'new-integration-test-secret-at-least-32-characters');
  const view = (await readIntegrations(aliceWorkspace)).integrations[0];

  expect(view.configured).toBe(false);
  expect(view.configurationError).toContain('无法解密');
  await expect(
    saveIntegration('feishu', { version: 1, enabled: false, events: [] }, aliceWorkspace),
  ).rejects.toThrow('完整配置');
  const saved = await saveIntegration('feishu', { ...input, version: 1 }, aliceWorkspace);

  expect(saved.configured).toBe(true);
  expect(saved.configurationError).toBeUndefined();
});
