import type { ModelClient } from '@testdog/ai/llm/contracts';
import type { Plan } from '@testdog/contracts/execution/plan';
import type { TestRun } from '@testdog/contracts/runs/types';
import type { Evaluator, DriverSession, ActionPlanner } from '@testdog/runtime/interfaces';
import type { PlatformAction } from '@testdog/contracts/execution/platform';

export interface RunEnvironment {
  session: DriverSession;
  planner: ActionPlanner;
  evaluator: Evaluator;
  environment: Record<string, unknown>;
  initial?: PlatformAction;
  finalize(interrupted: boolean): Promise<void>;
  cleanup?(): Promise<void>;
  healthy: boolean;
}

export class EnvironmentSetupError extends Error {
  constructor(
    cause: unknown,
    public healthy: boolean,
  ) {
    super('执行环境准备失败', { cause });
  }
}

export type RunEnvironmentOptions = {
  model?: ModelClient;
  run: TestRun;
  plan: Plan;
  expectedEnvironment?: Record<string, unknown>;
  resource?: { deviceId: string | null; metadata: Record<string, unknown> };
  signal: AbortSignal;
  report: (message: string) => Promise<void>;
};
