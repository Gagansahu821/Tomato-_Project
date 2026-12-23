import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://tomato:tomato@localhost:5432/tomato',
  redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-secret',
  evalEnabled: process.env.EVAL_ENABLED === 'true',
  webhookSecret: process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test',
    webhookToleranceSec: Number(process.env.WEBHOOK_TOLERANCE_SEC ?? 300),
  riderOfflineAfterSec: Number(process.env.RIDER_OFFLINE_AFTER_SEC ?? 60),
    dispatchRadiusM: Number(process.env.DISPATCH_RADIUS_M ?? 5000),
  offerTtlSec: Number(process.env.OFFER_TTL_SEC ?? 30),
  offerRetryCooldownSec: Number(process.env.OFFER_RETRY_COOLDOWN_SEC ?? 60),
  workerConcurrency: Number(process.env.WORKER_CONCURRENCY ?? 20),
  runWorker: process.env.RUN_WORKER !== 'false',
};