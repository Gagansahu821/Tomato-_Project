import { redis } from '../../redis';
import { config } from '../../config';

const GEO = 'riders:geo';    // GEO set: member = riderId
const SEEN = 'riders:seen';  // ZSET: member = riderId, score = last ping (epoch ms)
export const locChannel = (riderId: string) => `rider:${riderId}:loc`;

/** One pipelined round trip: GEOADD + ZADD + PUBLISH. No Postgres on the hot path. */
export async function recordPing(riderId: string, lat: number, lng: number, ts = Date.now()) {
  const res = await redis
    .pipeline()
    .geoadd(GEO, lng, lat, riderId)
    .zadd(SEEN, ts, riderId)
    .publish(locChannel(riderId), JSON.stringify({ rider_id: riderId, lat, lng, ts })) // Day 4 SSE fan-out
    .exec();
const failed = res?.find((item) => item[0] !== null);  if (failed) throw failed[0];
  return ts;
}

export async function getLocation(riderId: string) {
  const [pos, seen] = await Promise.all([redis.geopos(GEO, riderId), redis.zscore(SEEN, riderId)]);
  if (!pos[0] || !seen) return null;
  const last = Number(seen);
  return {
    lat: Number(pos[0][1]),
    lng: Number(pos[0][0]),
    last_seen_ms: last,
    online: Date.now() - last <= config.riderOfflineAfterSec * 1000,
  };
}

/** Nearest ONLINE riders within radius. Day 3 dispatch calls this. */
export async function nearestOnline(lat: number, lng: number, radiusM: number, limit: number) {
  // Over-fetch because some hits may be stale and filtered out below.
  const raw = (await redis.geosearch(
    GEO, 'FROMLONLAT', lng, lat, 'BYRADIUS', radiusM, 'm', 'ASC', 'COUNT', limit * 3, 'WITHDIST',
  )) as [string, string][];
  if (!raw.length) return [];

  const scores = await redis.zmscore(SEEN, ...raw.map(r => r[0]));
  const cutoff = Date.now() - config.riderOfflineAfterSec * 1000;
  return raw
    .map(([riderId, dist], i) => ({ riderId, distanceM: Number(dist), seen: scores[i] ? Number(scores[i]) : 0 }))
    .filter(r => r.seen >= cutoff)
    .slice(0, limit)
    .map(({ riderId, distanceM }) => ({ riderId, distanceM }));
}

// Atomically remove riders silent past the cutoff (batches of 500).
const SWEEP_LUA = `
local ids = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1], 'LIMIT', 0, 500)
if #ids > 0 then
  redis.call('ZREM', KEYS[1], unpack(ids))
  redis.call('ZREM', KEYS[2], unpack(ids))
end
return ids`;

export function startSweeper(log: { info: (o: any, m?: string) => void }, everyMs = 10_000) {
  const timer = setInterval(async () => {
    try {
      const cutoff = Date.now() - config.riderOfflineAfterSec * 1000;
      for (;;) {
        const ids = (await redis.eval(SWEEP_LUA, 2, GEO, SEEN, cutoff)) as string[];
        if (ids.length) log.info({ count: ids.length }, 'riders marked offline');
        if (ids.length < 500) break;
      }
    } catch (e) {
      console.error('sweeper failed', e);
    }
  }, everyMs);
  return () => clearInterval(timer);
}