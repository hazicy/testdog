import {
  integer,
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  index,
  check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { workspaces } from './workspaces';

export const testSuites = pgTable(
  'test_suites',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    parentId: uuid().references((): AnyPgColumn => testSuites.id, { onDelete: 'cascade' }),
    position: integer().notNull().default(0),
    name: text().notNull(),
    version: integer().notNull().default(1),
    updatedAt: timestamp({ withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (table) => [
    index('test_suites_parent_idx').on(table.parentId, table.position),
    index('test_suites_workspace_updated_idx').on(table.workspaceId, table.updatedAt, table.id),
  ],
);

export const suiteRuns = pgTable(
  'suite_runs',
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    suiteId: uuid().references(() => testSuites.id, { onDelete: 'set null' }),
    name: text().notNull(),
    total: integer().notNull(),
    cancelRequested: boolean().notNull().default(false),
    createdAt: timestamp({ withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (table) => [
    check('suite_runs_total_check', sql`${table.total} > 0`),
    index('suite_runs_workspace_created_idx').on(table.workspaceId, table.createdAt, table.id),
    index('suite_runs_suite_created_idx').on(table.suiteId, table.createdAt, table.id),
  ],
);
