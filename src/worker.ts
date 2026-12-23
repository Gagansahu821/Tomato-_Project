import { startWorker } from './modules/dispatch/worker';
import { startSweeper } from './modules/locations/store';

startWorker(console as any).then(() => {
  startSweeper({ info: (o, m) => console.log(m, o) });
  console.log('worker running');
});