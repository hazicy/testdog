import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@testdog/database';
import {
  authUsers,
  workspaces,
  workspaceMembers,
  workspaceInvitations,
} from '@testdog/database/schema';
import { WorkspaceError } from '@testdog/services/shared/errors';
import { LOCAL_WORKSPACE_ID } from '@testdog/services/shared/ownership';

type Identity = { id: string; email: string };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const teamId = z.uuid();
const name = z.string().trim().min(1).max(80);

export const teamCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), name }),
  z.object({ action: z.literal('switch'), teamId: teamId.nullable() }),
  z.object({ action: z.literal('rename'), teamId, name }),
  z.object({ action: z.literal('invite'), teamId, email: z.email().trim().toLowerCase() }),
  z.object({ action: z.literal('revoke'), teamId, invitationId: z.uuid() }),
  z.object({ action: z.literal('accept'), token: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.object({
    action: z.literal('member'),
    teamId,
    userId: z.string().min(1),
    role: z.enum(['admin', 'member']),
  }),
  z.object({ action: z.literal('remove'), teamId, userId: z.string().min(1) }),
]);

export async function ensureLocalWorkspace(tx: Tx | typeof db = db): Promise<string> {
  await tx
    .insert(workspaces)
    .values({ id: LOCAL_WORKSPACE_ID, name: 'Local', kind: 'personal', ownerUserId: null })
    .onConflictDoNothing();

  return LOCAL_WORKSPACE_ID;
}

export async function ensurePersonalWorkspace(
  userId: string,
  tx: Tx | typeof db = db,
): Promise<string> {
  const [existing] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.kind, 'personal'), eq(workspaces.ownerUserId, userId)));

  if (existing) return existing.id;

  const [created] = await tx
    .insert(workspaces)
    .values({ name: 'Personal', kind: 'personal', ownerUserId: userId })
    .onConflictDoNothing()
    .returning({ id: workspaces.id });

  if (created) return created.id;

  const [retry] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.kind, 'personal'), eq(workspaces.ownerUserId, userId)));

  if (!retry) throw new WorkspaceError('无法初始化个人工作区。', 500);

  return retry.id;
}

export async function requireTeamMember(id: string, userId: string, tx: Tx | typeof db = db) {
  if (!teamId.safeParse(id).success) throw new WorkspaceError('团队不存在或无权访问。', 403);
  const [member] = await tx
    .select()
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(
      and(
        eq(workspaceMembers.workspaceId, id),
        eq(workspaceMembers.userId, userId),
        eq(workspaces.kind, 'team'),
      ),
    );

  if (!member) throw new WorkspaceError('团队不存在或无权访问。', 403);

  return member.workspace_members;
}

export async function listTeams(user: Identity, activeTeamId: string | null) {
  const memberships = await db
    .select({ id: workspaces.id, name: workspaces.name, role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(and(eq(workspaceMembers.userId, user.id), eq(workspaces.kind, 'team')))
    .orderBy(workspaces.createdAt);
  const active = memberships.find((team) => team.id === activeTeamId);

  if (!active) return { teams: memberships, activeTeamId, members: [], invitations: [] };
  const members = await db
    .select({
      userId: workspaceMembers.userId,
      name: authUsers.name,
      email: authUsers.email,
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .innerJoin(authUsers, eq(authUsers.id, workspaceMembers.userId))
    .where(eq(workspaceMembers.workspaceId, active.id))
    .orderBy(authUsers.name);
  const invitations =
    active.role === 'admin'
      ? await db
          .select({
            id: workspaceInvitations.id,
            email: workspaceInvitations.email,
            expiresAt: workspaceInvitations.expiresAt,
          })
          .from(workspaceInvitations)
          .where(
            and(
              eq(workspaceInvitations.workspaceId, active.id),
              gt(workspaceInvitations.expiresAt, new Date().toISOString()),
            ),
          )
      : [];

  return { teams: memberships, activeTeamId: active.id, members, invitations };
}

export async function executeTeamCommand(user: Identity, raw: unknown) {
  const parsed = teamCommand.safeParse(raw);

  if (!parsed.success) throw new WorkspaceError('团队参数无效。');
  const input = parsed.data;

  return db.transaction(async (tx) => {
    if (input.action === 'create') {
      const [team] = await tx
        .insert(workspaces)
        .values({ name: input.name, kind: 'team' })
        .returning();

      await tx
        .insert(workspaceMembers)
        .values({ workspaceId: team.id, userId: user.id, role: 'admin' });

      return { activeTeamId: team.id };
    }

    if (input.action === 'accept') {
      const [invitation] = await tx
        .select()
        .from(workspaceInvitations)
        .where(
          eq(
            workspaceInvitations.tokenHash,
            createHash('sha256').update(input.token).digest('hex'),
          ),
        )
        .for('update');

      if (!invitation || Date.parse(invitation.expiresAt) <= Date.now())
        throw new WorkspaceError('邀请已失效，请联系团队管理员重新邀请。', 410);
      if (invitation.email !== user.email.toLowerCase())
        throw new WorkspaceError('请使用被邀请的邮箱登录后接受邀请。', 403);
      await tx
        .insert(workspaceMembers)
        .values({ workspaceId: invitation.workspaceId, userId: user.id, role: 'member' })
        .onConflictDoNothing();
      await tx.delete(workspaceInvitations).where(eq(workspaceInvitations.id, invitation.id));

      return { activeTeamId: invitation.workspaceId };
    }

    if (input.action === 'switch') {
      if (input.teamId) await requireTeamMember(input.teamId, user.id, tx);

      return { activeTeamId: input.teamId };
    }

    // Serialize administration so simultaneous requests cannot remove every administrator.
    await tx.select().from(workspaces).where(eq(workspaces.id, input.teamId)).for('update');
    const actor = await requireTeamMember(input.teamId, user.id, tx);
    const leaving = input.action === 'remove' && input.userId === user.id;

    if (actor.role !== 'admin' && !leaving)
      throw new WorkspaceError('仅团队管理员可执行此操作。', 403);
    if (input.action === 'rename') {
      await tx.update(workspaces).set({ name: input.name }).where(eq(workspaces.id, input.teamId));
    } else if (input.action === 'invite') {
      const existing = await tx
        .select({ email: authUsers.email })
        .from(workspaceMembers)
        .innerJoin(authUsers, eq(authUsers.id, workspaceMembers.userId))
        .where(
          and(eq(workspaceMembers.workspaceId, input.teamId), eq(authUsers.email, input.email)),
        );

      if (existing.length) throw new WorkspaceError('该用户已是团队成员。', 409);
      const token = randomBytes(32).toString('hex');
      const values = {
        tokenHash: createHash('sha256').update(token).digest('hex'),
        expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
      };

      await tx
        .insert(workspaceInvitations)
        .values({ ...values, workspaceId: input.teamId, email: input.email })
        .onConflictDoUpdate({
          target: [workspaceInvitations.workspaceId, workspaceInvitations.email],
          set: values,
        });

      return { invitationToken: token };
    } else if (input.action === 'revoke') {
      await tx
        .delete(workspaceInvitations)
        .where(
          and(
            eq(workspaceInvitations.id, input.invitationId),
            eq(workspaceInvitations.workspaceId, input.teamId),
          ),
        );
    } else {
      const target = await requireTeamMember(input.teamId, input.userId, tx);

      if (target.role === 'admin' && (input.action === 'remove' || input.role !== 'admin')) {
        const admins = await tx
          .select()
          .from(workspaceMembers)
          .where(
            and(eq(workspaceMembers.workspaceId, input.teamId), eq(workspaceMembers.role, 'admin')),
          );

        if (admins.length < 2) throw new WorkspaceError('请先指定另一位管理员。', 409);
      }

      const where = and(
        eq(workspaceMembers.workspaceId, input.teamId),
        eq(workspaceMembers.userId, input.userId),
      );

      if (input.action === 'remove') await tx.delete(workspaceMembers).where(where);
      else await tx.update(workspaceMembers).set({ role: input.role }).where(where);
      if (leaving) return { activeTeamId: null };
    }

    return {};
  });
}
