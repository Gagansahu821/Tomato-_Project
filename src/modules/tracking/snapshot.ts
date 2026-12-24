import { AuthUser } from '../../auth';
import { query } from '../../db';
import { getLocation } from '../locations/store';
import { computeEta, haversineM } from './eta';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const STATUS_TEXT: Record<string, string> = {
  PLACED: 'placed and waiting for payment confirmation',
  ACCEPTED: 'paid and accepted, and the restaurant is preparing it',
  READY: 'ready at the restaurant, waiting for a rider to collect it',
  PICKED_UP: 'picked up and on its way to you',
  DELIVERED: 'delivered',
  CANCELLED: 'cancelled',
};

export async function loadTrackingRow(orderId: string) {
  if (!UUID.test(orderId)) return null;
  const [o] = await query(
    `SELECT o.id, o.status, o.payment_status, o.rider_id, o.customer_id, o.restaurant_id,
            o.delivery_lat, o.delivery_lng, o.created_at, o.updated_at,
            r.lat AS rest_lat, r.lng AS rest_lng
     FROM orders o JOIN users r ON r.id = o.restaurant_id WHERE o.id=$1`, [orderId]);
  return o ?? null;
}

export const canView = (u: AuthUser, o: any) =>
  u.role === 'admin' ||
  (u.role === 'customer' && o.customer_id === u.id) ||
  (u.role === 'restaurant' && o.restaurant_id === u.id) ||
  (u.role === 'rider' && o.rider_id === u.id);

export async function buildSnapshot(orderId: string) {
  const o = await loadTrackingRow(orderId);
  if (!o) return null;
  const cust = { lat: o.delivery_lat, lng: o.delivery_lng };
  const rest = { lat: o.rest_lat ?? o.delivery_lat, lng: o.rest_lng ?? o.delivery_lng };
  const loc = o.rider_id ? await getLocation(o.rider_id) : null;
  const eta = computeEta({ status: o.status, rider: loc ? { lat: loc.lat, lng: loc.lng } : null, restaurant: rest, customer: cust });
  return {
    order_id: o.id,
    status: o.status,
    payment_status: o.payment_status,
    rider_id: o.rider_id as string | null,
    rider: loc ? {
      id: o.rider_id, lat: loc.lat, lng: loc.lng, online: loc.online, updated_at: loc.last_seen_ms,
      distance_to_customer_m: Math.round(haversineM(loc, cust)),
    } : null,
    eta,
    ts: Date.now(),
  };
}