import { queueWakeup } from '@testdog/services/infrastructure/queueWakeup';
import { redisKey } from '@testdog/services/infrastructure/redis';

export const taskReadyChannel = () => redisKey('tasks:ready');

export function taskWakeup(signal: AbortSignal) {
  return queueWakeup(signal, taskReadyChannel(), 1000);
}
