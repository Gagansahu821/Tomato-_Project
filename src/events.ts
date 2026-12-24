import { redis } from './redis';

export const orderChannel = (orderId: string) => `order:${orderId}:events`;

/** Fire-and-forget. Call AFTER the DB transaction commits. A lost publish is healed by the next snapshot. */
export async function publishOrderEvent(orderId: string, type: string, data: Record<string, unknown> = {}) {
  try {
    await redis.publish(orderChannel(orderId), JSON.stringify({ type, order_id: orderId, ts: Date.now(), ...data }));
  } catch (e) {
    console.error('publishOrderEvent failed', (e as Error).message);
  }
}