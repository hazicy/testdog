import { readFileSync } from 'node:fs';
import { ESLint } from 'eslint';
import { beforeAll, expect, it } from 'vitest';

const eslint = new ESLint();

beforeAll(async () => {
  await eslint.lintText('export const probe = 1;', {
    filePath: 'apps/web/src/components/BoundaryProbe.tsx',
  });
}, 30000);

async function violations(source: string, filePath = 'apps/web/src/components/BoundaryProbe.tsx') {
  const [result] = await eslint.lintText(source, { filePath });

  return result.messages.filter((message) => message.ruleId === 'no-restricted-imports');
}

it.each([
  '@testdog/database',
  '../../db/index',
  '@testdog/ai/llm/deepseek',
  '@/engine/llm/futureProvider',
  '@testdog/runtime/evaluator',
  '@testdog/runtime/planRunner',
  '@testdog/worker/execution/environment',
  '@testdog/drivers/web/replay',
  '@testdog/ai/planner/webPlanner',
  '@testdog/drivers/web/browserSession',
  '@testdog/drivers/web/observer',
  '../../engine/platform/web/pageReadiness.ts',
  '@testdog/drivers/web/webActions',
  '@testdog/drivers/web/webLocator',
  '@testdog/drivers/web/recordingLocator',
  '@testdog/ai/planner/nativePlanner',
  '../../engine/compiler/textCompiler.ts',
  '@testdog/services/runs/recordings',
  '../../server/runs/repository',
  '@testdog/services/runs/artifactResponse',
  '@testdog/services/runs/artifactStorage',
  '@/server/futureRepository',
  '@testdog/services/test-cases/repository',
  '@testdog/services/scheduling/scheduler',
  '@/server/realtime/eventStream',
  '@/server/shared/auth',
  '@testdog/services/testing/testDatabase',
  '../../server/execution/executeRun.ts',
])('blocks server runtime imports in browser components: %s', async (path) => {
  expect(await violations(`import '${path}';`)).toHaveLength(1);
});

it.each([
  "import { renderToStaticMarkup } from 'react-dom/server'; export { renderToStaticMarkup };",
  "import type { TestRun } from '@testdog/contracts/runs/types'; export type Run = TestRun;",
  "import { recordingScript } from '@testdog/contracts/runs/lib/recordingScript'; export { recordingScript };",
  "import { layoutPlan } from '../apps/web/src/features/runs/lib/planLayout'; export { layoutPlan };",
  "import { testSchema } from '@testdog/contracts/test-cases/schemas'; export { testSchema };",
])('permits shared browser utilities and erased type imports', async (source) => {
  expect(await violations(source)).toEqual([]);
});

it.each([
  'apps/web/src/features/workspace/components/BoundaryProbe.tsx',
  'apps/web/src/features/runs/hooks/useBoundaryProbe.ts',
  'apps/web/src/features/test-cases/components/BoundaryProbe.tsx',
])('applies browser boundaries to feature components and hooks: %s', async (filePath) => {
  for (const path of [
    '@testdog/database',
    '@testdog/worker/execution/environment',
    '@testdog/services/test-cases/repository',
    '@testdog/services/scheduling/lease',
    '@testdog/services/realtime/preview',
    '@testdog/services/infrastructure/redis',
    '@testdog/ai/llm/deepseek',
  ])
    expect(await violations(`import '${path}';`, filePath)).toHaveLength(1);
  expect(
    await violations(
      "import type { TestRun } from '@testdog/contracts/runs/types'; export type Run = TestRun;",
      filePath,
    ),
  ).toEqual([]);
});

it.each([
  './llm/deepseek',
  './platform/web/playwrightSession',
  '@testdog/drivers/native/agentDeviceSession',
  '@testdog/worker/execution/environment',
  '../apps/web/src/features/runs/components/RunDetail',
  '@testdog/contracts/runs/lib/recordingScript',
  '@testdog/database',
])('keeps platform, model and persistence implementations out of PlanRunner: %s', async (path) => {
  expect(await violations(`import '${path}';`, 'packages/runtime/src/planRunner.ts')).toHaveLength(
    1,
  );
});

it('permits PlanRunner to depend on shared contracts and erased evaluator types', async () => {
  expect(
    await violations(
      "import { ObservationSchema } from '@testdog/contracts/execution/platform'; import type { Evaluator } from '@testdog/runtime/interfaces'; export type Check = Evaluator; export { ObservationSchema };",
      'packages/runtime/src/planRunner.ts',
    ),
  ).toEqual([]);
});

it.each([
  'packages/ai/src/compiler/textCompiler.ts',
  'packages/ai/src/evaluator.ts',
  'packages/ai/src/planner/webPlanner.ts',
  'packages/ai/src/planner/nativePlanner.ts',
])(
  'requires model injection and permits the provider independent contract in %s',
  async (filePath) => {
    for (const path of [
      '@testdog/ai/llm/deepseek',
      '../../llm/futureProvider.ts',
      'openai/resources/responses/responses',
      '@testdog/services/infrastructure/model',
    ])
      expect(await violations(`import '${path}';`, filePath)).toHaveLength(1);
    expect(
      await violations(
        "import type { ModelClient } from '@testdog/ai/llm/contracts'; export type Client = ModelClient;",
        filePath,
      ),
    ).toEqual([]);
  },
);

it.each([
  'packages/drivers/src/web/playwrightSession.ts',
  'packages/drivers/src/web/recordingLocator.ts',
])('keeps Web sessions and recording locators independent of persistence: %s', async (filePath) => {
  for (const path of [
    '@testdog/worker/execution/recording/webRecorder',
    '../../../../server/runs/repository.ts',
    '@testdog/database',
  ])
    expect(await violations(`import '${path}';`, filePath)).toHaveLength(1);
  expect(
    await violations(
      "import type { RecordedAction } from './types'; export type Action = RecordedAction;",
      filePath,
    ),
  ).toEqual([]);
});

it.each([
  ['packages/contracts/src/BoundaryProbe.ts', '@testdog/runtime/planRunner'],
  ['packages/contracts/src/BoundaryProbe.ts', '@testdog/ai/llm/contracts'],
  ['packages/contracts/src/BoundaryProbe.ts', '@testdog/runtime/interfaces'],
  ['packages/contracts/src/BoundaryProbe.ts', '@testdog/services/runs/repository'],
  ['packages/contracts/src/BoundaryProbe.ts', '@/client/api'],
  ['packages/runtime/src/BoundaryProbe.ts', '@testdog/database'],
  ['packages/runtime/src/BoundaryProbe.ts', '@testdog/ai/evaluator'],
  ['packages/runtime/src/BoundaryProbe.ts', '@testdog/drivers/web/playwrightSession'],
  ['packages/runtime/src/BoundaryProbe.ts', '@/server/auth/auth'],
  ['packages/services/src/BoundaryProbe.ts', '@/server/shared/auth'],
  ['packages/services/src/BoundaryProbe.ts', 'next/server'],
  ['packages/services/src/BoundaryProbe.ts', 'better-auth/minimal'],
])('blocks reverse package dependencies in %s: %s', async (filePath, dependency) => {
  expect(await violations(`import '${dependency}';`, filePath)).toHaveLength(1);
});

it.each([
  ['contracts', []],
  ['ai', ['@testdog/contracts', '@testdog/runtime']],
  ['database', ['@testdog/contracts']],
  ['drivers', ['@testdog/contracts', '@testdog/runtime']],
  ['runtime', ['@testdog/contracts']],
  ['services', ['@testdog/database', '@testdog/drivers', '@testdog/contracts', '@testdog/ai']],
] as const)(
  'keeps %s package dependencies in the intended direction, including tests',
  (name, allowed) => {
    const manifest = JSON.parse(readFileSync(`packages/${name}/package.json`, 'utf8'));
    const internal = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter(
      (dependency) => dependency.startsWith('@testdog/'),
    );

    expect(
      internal.filter((dependency) => !(allowed as readonly string[]).includes(dependency)),
    ).toEqual([]);
  },
);

it.each([
  '@testdog/worker/execution/executeRun',
  '@testdog/worker/execution/cancellation',
  '../execution/environment',
])('keeps execution implementations out of run business modules: %s', async (dependency) => {
  expect(
    await violations(`import '${dependency}';`, 'packages/services/src/runs/submission.ts'),
  ).toHaveLength(1);
});

it('permits run business modules to use shared execution data', async () => {
  expect(
    await violations(
      "import { defaultWebTarget } from '@testdog/contracts/execution/target'; export { defaultWebTarget };",
      'packages/services/src/runs/submission.ts',
    ),
  ).toEqual([]);
});
