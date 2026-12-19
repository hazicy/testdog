import type { RunEnvironmentOptions, RunEnvironment } from '#execution/environment/types';
import { createNativeEnvironment } from '#execution/environment/native';
import { createWebEnvironment } from '#execution/environment/web';

export function createRunEnvironment(input: RunEnvironmentOptions): Promise<RunEnvironment> {
  const target = input.run.targetSnapshot;

  return target.platform === 'web'
    ? createWebEnvironment(input, target)
    : createNativeEnvironment(input, target);
}
