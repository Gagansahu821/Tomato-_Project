import { Worker } from 'bullmq';
import { config } from '../../config';
import { dispatchQueue, makeConn } from '../../queue';
import { dispatchOrder, expireOffer, sweep } from './service';

export async function startWorker(log: {
  error: (o: any, m?: string) => void;
}) {
  const worker = new Worker(
    'dispatch',
    async job => {
      switch (job.name) {
        case 'dispatch':
          return dispatchOrder(job.data.orderId);

        case 'expire':
          return expireOffer(job.data.offerId);

        case 'sweep':
          return sweep();
      }
    },
    {
      connection: makeConn(),
      concurrency: config.workerConcurrency,
    },
  );

  worker.on('failed', (job, err) => {
    log.error(
      {
        job: job?.name,
        jobId: job?.id,
        errorName: err?.name,
        errorMessage: err?.message,
        stack: err?.stack,
      },
      'job failed',
    );
  });

  worker.on('error', err => {
    log.error({ error: err.message }, 'worker connection error');
  });

  let schedulerTimer: NodeJS.Timeout | undefined;
  let closed = false;

  const ensureScheduler = async () => {
    if (closed) return;

    try {
      await dispatchQueue.upsertJobScheduler(
        'sweep',
        { every: 3000 },
        { name: 'sweep' },
      );
    } catch (error) {
      log.error(
        { error: error instanceof Error ? error.message : error },
        'scheduler initialization failed; retrying',
      );

      if (!closed) {
        schedulerTimer = setTimeout(() => {
          void ensureScheduler();
        }, 5000);
      }
    }
  };

  void ensureScheduler();

  return async () => {
    closed = true;

    if (schedulerTimer) {
      clearTimeout(schedulerTimer);
    }

    await worker.close();
  };
}