import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import type { NextConfig } from 'next';

const workspaceRoot = resolve(process.cwd(), '../..');

if (existsSync(resolve(workspaceRoot, 'pnpm-workspace.yaml'))) {
  loadDotenv({ path: resolve(workspaceRoot, '.env') });
  process.env.TESTDOG_DATA_DIR ||= resolve(workspaceRoot, '.automation');
}

const nextConfig: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: resolve(process.cwd(), '../..'),
  transpilePackages: [
    '@testdog/contracts',
    '@testdog/ai',
    '@testdog/services',
    '@testdog/database',
    '@testdog/runtime',
    '@testdog/drivers',
  ],
  serverExternalPackages: ['playwright', 'playwright-core', '@playwright/test', 'agent-device'],
  allowedDevOrigins: ['192.168.2.123', '192.168.2.35'],
};

export default nextConfig;
