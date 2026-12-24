import Redis from 'ioredis';
import { config } from '../../config';

// One subscriber connection per process, shared by every SSE client.
const sub = new Redis(config.redisUrl);
sub.on('error', e => console.error('redis sub error', e.message));

const listeners = new Map<string, Set<(msg: string) => void>>();

sub.on('message', (channel, msg) => {
  listeners.get(channel)?.forEach(fn => { try { fn(msg); } catch (e) { console.error('listener error', e); } });
});

export async function subscribe(channel: string, fn: (msg: string) => void) {
  let set = listeners.get(channel);
  if (!set) {
    set = new Set();
    listeners.set(channel, set);
    await sub.subscribe(channel);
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