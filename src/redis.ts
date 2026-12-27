import Redis from 'ioredis';
import { config } from './config';

export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: null,
  connectTimeout: 10000,
  keepAlive: 10000,
  enableReadyCheck: true,
  retryStrategy(times) {
    return Math.min(times * 500, 5000);
  },
});

redis.on('connect', () => {
  console.log('Redis connected successfully');
});

redis.on('ready', () => {
  console.log('Redis is ready');
});

redis.on('error', (e: Error) => {
  console.error('Redis connection error:', e.message);
});

redis.on('reconnecting', (delay: number) => {
  console.warn(`Redis reconnecting in ${delay}ms`);
});