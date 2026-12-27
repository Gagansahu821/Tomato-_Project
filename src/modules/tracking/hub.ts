import Redis from 'ioredis';
import { config } from '../../config';

const sub = new Redis(config.redisUrl, {
  maxRetriesPerRequest: null,
  connectTimeout: 10000,
  keepAlive: 10000,

  retryStrategy(times) {
    return Math.min(times * 500, 5000);
  },
});

sub.on('connect', () => {
  console.log('Redis subscriber connecting');
});

sub.on('ready', () => {
  console.log('Redis subscriber ready');
});

sub.on('reconnecting', (delay:number) => {
  console.warn(`Redis subscriber reconnecting in ${delay}ms`);
});

sub.on('error', (e) => {
  console.error('Redis subscriber error:', e.message);
});

sub.on('end', () => {
  console.error('Redis subscriber connection ended');
});

const listeners = new Map<string, Set<(msg: string) => void>>();

sub.on('message', (channel, msg) => {
  listeners.get(channel)?.forEach(fn => {
    try {
      fn(msg);
    } catch (e) {
      console.error('Redis listener error:', e);
    }
  });
});

export async function subscribe(
  channel: string,
  fn: (msg: string) => void
) {
  let set = listeners.get(channel);

  if (!set) {
    set = new Set();
    listeners.set(channel, set);
    
    try {
      await sub.subscribe(channel);
    } catch (error) {
      listeners.delete(channel);
      throw error;
    }
  }

  set.add(fn);

  return async () => {
    set!.delete(fn);

    if (set!.size === 0 && listeners.get(channel) === set) {
      listeners.delete(channel);
      await sub.unsubscribe(channel).catch(() => {});
    }
  };
}