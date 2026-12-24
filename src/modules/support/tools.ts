import { AuthUser } from '../../auth';
import { query } from '../../db';
import { buildSnapshot, canView, loadTrackingRow, STATUS_TEXT } from '../tracking/snapshot';
import { loadClassification, REASON_TEXT } from './delays';

export const toolDefs = [
  {
    name: 'get_order_status',
    description: 'Current status, rider and ETA of one order. Source of truth for "where is my order?".',
    input_schema: { type: 'object', properties: { order_id: { type: 'string' } }, required: ['order_id'] },
  },
  {
    name: 'get_order_timeline',
    description: 'Chronological list of what happened to an order (payment, acceptance, offers, pickup...).',
    input_schema: { type: 'object', properties: { order_id: { type: 'string' } }, required: ['order_id'] },
  },
  {
    name: 'get_delay_analysis',
    description: 'Whether the order is late and the classified reasons per stage. Source of truth for "why is it late?".',
    input_schema: { type: 'object', properties: { order_id: { type: 'string' } }, required: ['order_id'] },
  },
  {
    name: 'list_recent_orders',
    description: "The signed-in customer's recent orders (id, status, placed_at). Use when no order_id is known.",
    input_schema: { type: 'object', properties: {} },
  },
];

// Authorization lives HERE, not in the prompt: the model can pass any id, but only viewable orders resolve.
async function viewable(user: AuthUser, id: unknown) {
  if (typeof id !== 'string') return null;
  const row = await loadTrackingRow(id);
  return row && canView(user, row) ? row : null;
}

export async function runTool(user: AuthUser, name: string, input: any): Promise<any> {
  try {
    if (name === 'list_recent_orders') {
      if (user.role !== 'customer') return { error: 'order_id is required for this account type' };
      const orders = await query(
        `SELECT id AS order_id, status, created_at AS placed_at FROM orders
         WHERE customer_id=$1 ORDER BY created_at DESC LIMIT 5`, [user.id]);
      return { orders };
    }
    const row = await viewable(user, input?.order_id);
    if (!row) return { error: 'order_not_found' };

    if (name === 'get_order_status') {
      const s = (await buildSnapshot(row.id))!;
      return {
        order_id: s.order_id, status: s.status, status_description: STATUS_TEXT[s.status],
        payment_status: s.payment_status, rider_assigned: !!s.rider_id,
        rider_online: s.rider?.online ?? null, rider_distance_to_customer_m: s.rider?.distance_to_customer_m ?? null,
        eta_seconds: s.eta?.seconds ?? null, eta_at: s.eta?.at ?? null,
      };
    }
    if (name === 'get_order_timeline') {
      const events = await query(
        `SELECT type, from_status, to_status, created_at FROM order_events WHERE order_id=$1 ORDER BY created_at, id`, [row.id]);
      return { order_id: row.id, events };
    }
    if (name === 'get_delay_analysis') {
      const c = await loadClassification(row.id);
      return {
        order_id: row.id, late: c!.late, primary_reason: c!.primary,
        reasons: c!.reasons.map(r => ({ ...r, explanation: REASON_TEXT[r.code] })),
        offers: c!.offers,
      };
    }
    return { error: 'unknown_tool' };
  } catch (e) {
    return { error: 'tool_failed' };
  }
}