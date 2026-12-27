import { buildApp } from './app';
import { config } from './config';
import { pool } from './db';
import { redis } from './redis';
import { startSweeper } from './modules/locations/store';
import { startWorker } from './modules/dispatch/worker';

async function main() {
  const app = await buildApp();

  // Start HTTP server first so Render can detect the port.
  await app.listen({
    port: config.port,
    host: '0.0.0.0',
  });

  app.log.info(`Server listening on port ${config.port}`);

  let stopSweeper = () => {};
  let stopWorker: () => Promise<void> = async () => {};

  // Start background services after HTTP server is available.
  stopSweeper = startSweeper(app.log);

  if (config.runWorker) {
    stopWorker = await startWorker(app.log);
    app.log.info('Dispatch worker initialized');
  }

  let shuttingDown = false;

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;

    app.log.info('Shutting down...');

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

main().catch(error => {
  console.error('Server startup failed:', error);
  process.exit(1);
});