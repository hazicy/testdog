import { redisKey } from '@testdog/services/infrastructure/redis';

export const notificationReadyChannel = () => redisKey('notifications:ready');
