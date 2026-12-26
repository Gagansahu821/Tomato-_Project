import { describe, expect, it } from 'vitest';
import { classifyEvents } from '../../src/modules/support/delays';

const t0 = new Date('2026-01-01T12:00:00Z');
const at = (s: number) => new Date(t0.getTime() + s * 1000);
const ev = (type: string, s: number, to: string | null = null) => ({ type, to_status: to, created_at: at(s) });

describe('delay classification', () => {
  it('on-time order has no reasons', () => {
    const c = classifyEvents({ status: 'ACCEPTED', created_at: t0 },
      [ev('ORDER_PLACED', 0, 'PLACED'), ev('PAYMENT_SUCCEEDED', 20), ev('STATUS_CHANGED', 20, 'ACCEPTED')], { now: at(300) });
    expect(c.late).toBe(false);
    expect(c.primary).toBe('ON_TIME');
  });

  it('flags a slow restaurant', () => {
    const c = classifyEvents({ status: 'ACCEPTED', created_at: t0 },
      [ev('ORDER_PLACED', 0, 'PLACED'), ev('PAYMENT_SUCCEEDED', 30), ev('STATUS_CHANGED', 30, 'ACCEPTED')], { now: at(31 * 60) });
    expect(c.primary).toBe('RESTAURANT_PREP_DELAY');
  });

  it('flags rejected offers when no rider is found', () => {
    const c = classifyEvents({ status: 'READY', created_at: t0 }, [
      ev('ORDER_PLACED', 0, 'PLACED'), ev('PAYMENT_SUCCEEDED', 10), ev('STATUS_CHANGED', 10, 'ACCEPTED'),
      ev('STATUS_CHANGED', 600, 'READY'), ev('OFFER_CREATED', 601), ev('OFFER_EXPIRED', 632),
      ev('OFFER_CREATED', 633), ev('OFFER_EXPIRED', 664),
    ], { now: at(600 + 400) });
    expect(c.primary).toBe('RIDER_REJECTIONS');
  });

  it('flags a rider who lost connectivity', () => {
    const c = classifyEvents({ status: 'PICKED_UP', created_at: t0 }, [
      ev('ORDER_PLACED', 0, 'PLACED'), ev('PAYMENT_SUCCEEDED', 10), ev('STATUS_CHANGED', 10, 'ACCEPTED'),
      ev('STATUS_CHANGED', 600, 'READY'), ev('RIDER_ASSIGNED', 640), ev('STATUS_CHANGED', 900, 'PICKED_UP'),
    ], { now: at(1000), riderOnline: false });
    expect(c.primary).toBe('RIDER_OFFLINE');
  });
});