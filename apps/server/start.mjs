import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';

const workspaceRoot = resolve(process.cwd(), '../..');

if (existsSync(resolve(workspaceRoot, 'pnpm-workspace.yaml'))) {
  loadDotenv({ path: [resolve(process.cwd(), '.env'), resolve(workspaceRoot, '.env')] });
  process.env.TESTDOG_DATA_DIR ||= resolve(workspaceRoot, '.automation');
}

process.env.PORT = process.env.TESTDOG_API_PORT || '3001';
process.env.HOSTNAME = process.env.TESTDOG_API_HOST || '127.0.0.1';
await import('./.next/standalone/apps/server/server.js');
