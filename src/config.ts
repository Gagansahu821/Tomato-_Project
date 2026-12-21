import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://tomato:tomato@localhost:5432/tomato',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-secret',
  evalEnabled: process.env.EVAL_ENABLED === 'true',
  webhookSecret: process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test',
};