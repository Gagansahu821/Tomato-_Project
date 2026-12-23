import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { config } from './config';

// BullMQ needs maxRetriesPerRequest=null; each Queue/Worker gets its own connection.
export const makeConn = () => new Redis(config.redisUrl, { maxRetriesPerRequest: null });

export const dispatchQueue = new Queue('dispatch', {
  connection: makeConn(),
  defaultJobOptions: { removeOnComplete: true, removeOnFail: true, attempts: 3, backoff: { type: 'exponential', delay: 500 } },
});

// jobId dedupes: many triggers (READY, expiry, sweeper) collapse into one pending job per order.
export const enqueueDispatch = (orderId: string) =>
  dispatchQueue.add('dispatch', { orderId }, { jobId: `dispatch-${orderId}` });

// +250ms so the job never fires before the DB clock says the offer is expired.
export const enqueueExpiry = (offerId: string, ttlSec: number) =>
  dispatchQueue.add('expire', { offerId }, { jobId: `expire-${offerId}`, delay: ttlSec * 1000 + 250 });