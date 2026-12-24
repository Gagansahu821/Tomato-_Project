import { Worker } from 'bullmq';
import { config } from '../../config';
import { dispatchQueue, makeConn } from '../../queue';
import { dispatchOrder, expireOffer, sweep } from './service';

export async function startWorker(log: { error: (o: any, m?: string) => void }) {
  const worker = new Worker('dispatch', async job => {
    switch (job.name) {
      case 'dispatch': return dispatchOrder(job.data.orderId);
      case 'expire':   return expireOffer(job.data.offerId);
      case 'sweep':    return sweep();
    }
  }, { connection: makeConn(), concurrency: config.workerConcurrency });

worker.on('failed', (job, err) => {
  log.error({
    job: job?.name,
    jobId: job?.id,
    errorName: err?.name,
    errorMessage: err?.message,
    stack: err?.stack,
  }, 'job failed');
});
  // Repeatable job: runs once per interval across all instances.
  await dispatchQueue.upsertJobScheduler('sweep', { every: 3000 }, { name: 'sweep' });
  return () => worker.close();
}