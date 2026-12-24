import { buildApp } from './app';
import { config } from './config';
import { pool } from './db';
import { redis } from './redis';
import { startSweeper } from './modules/locations/store';
import { startWorker } from './modules/dispatch/worker';
async function main() {
  const app = await buildApp();
  const stopSweeper = startSweeper(app.log);
   // moves into the worker process on Day 3
     const stopWorker = config.runWorker ? await startWorker(app.log) : async () => {};
  await app.listen({ port: config.port, host: '0.0.0.0' });

  const shutdown = async () => {
    stopSweeper();
    await stopWorker();
    await app.close();
    await pool.end();
    redis.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
main().catch(e => { console.error(e); process.exit(1); });