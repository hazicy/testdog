import type { TestTarget } from '@testdog/contracts/execution/target';
import {
  integer,
  pgTable,
  uuid,
  text,
  jsonb,
  timestamp,
  index,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import type { Plan } from '@testdog/contracts/execution/plan';
import { workspaces } from './workspaces';
import { testSuites } from './suites';

// Execution records are independent snapshots; deleting a case does not delete history.
export const testCases = pgTable(
  'test_cases',
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    folderId: uuid().references((): AnyPgColumn => testSuites.id, { onDelete: 'set null' }),
    folderPosition: integer().notNull().default(0),
    target: jsonb().$type<TestTarget>().notNull(),
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    goal: text().notNull(),
    plan: jsonb().$type<Plan>(),
    tags: jsonb().$type<string[]>().notNull().default([]),
    createdAt: timestamp({ withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (table) => [
    index('test_cases_workspace_updated_idx').on(table.workspaceId, table.updatedAt, table.id),
    index('test_cases_folder_idx').on(table.folderId, table.folderPosition),
  ],
);
