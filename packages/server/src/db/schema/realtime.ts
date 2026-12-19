import {
  integer,
  bigserial,
  pgTable,
  uuid,
  text,
  jsonb,
  timestamp,
  boolean,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { workspaces } from './workspaces';
import { testRuns } from './runs';

// Durable notification outbox; published entries remain briefly for SSE catch-up.
export const realtimeOutbox = pgTable(
  'realtime_outbox',
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    id: bigserial({ mode: 'number' }).primaryKey(),
    runId: uuid().references(() => testRuns.id, { onDelete: 'cascade' }),
    revision: integer(),
    kind: text().notNull(),
    data: jsonb().$type<Record<string, unknown>>().notNull(),
    summary: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    publishedAt: timestamp({ withTimezone: true, mode: 'string' }),
    claimToken: uuid(),
    claimUntil: timestamp({ withTimezone: true, mode: 'string' }),
  },
  (table) => [
    index('realtime_outbox_workspace_summary_idx')
      .on(table.workspaceId, table.id)
      .where(sql`${table.summary} = true`),
    uniqueIndex('realtime_outbox_run_revision_idx').on(table.runId, table.revision),
    index('realtime_outbox_pending_idx')
      .on(table.id)
      .where(sql`${table.publishedAt} is null`),
  ],
);
