import { describe, expect, it } from 'vitest';
import { assertTransition } from '../../src/stateMachine';

const outcome = (from: any, to: any, role: any) => {
  try { assertTransition(from, to, role); return 'ok'; } catch (e: any) { return `${e.status}:${e.code}`; }
};

describe('state machine', () => {
  it('allows the happy path for the right roles', () => {
    expect(outcome('PLACED', 'ACCEPTED', 'restaurant')).toBe('ok');
    expect(outcome('ACCEPTED', 'READY', 'restaurant')).toBe('ok');
    expect(outcome('READY', 'PICKED_UP', 'rider')).toBe('ok');
    expect(outcome('PICKED_UP', 'DELIVERED', 'rider')).toBe('ok');
  });
  it('rejects skips, backwards moves and terminal exits', () => {
    expect(outcome('PLACED', 'DELIVERED', 'restaurant')).toBe('409:ILLEGAL_TRANSITION');
    expect(outcome('READY', 'ACCEPTED', 'restaurant')).toBe('409:ILLEGAL_TRANSITION');
    expect(outcome('DELIVERED', 'CANCELLED', 'admin')).toBe('409:ILLEGAL_TRANSITION');
    expect(outcome('CANCELLED', 'PLACED' as any, 'admin')).toBe('409:ILLEGAL_TRANSITION');
  });
  it('cancellation rules by role and stage', () => {
    expect(outcome('PLACED', 'CANCELLED', 'customer')).toBe('ok');
    expect(outcome('ACCEPTED', 'CANCELLED', 'customer')).toBe('ok');
    expect(outcome('READY', 'CANCELLED', 'customer')).toBe('403:FORBIDDEN');
    expect(outcome('READY', 'CANCELLED', 'restaurant')).toBe('ok');
    expect(outcome('PICKED_UP', 'CANCELLED', 'admin')).toBe('409:ILLEGAL_TRANSITION');
  });
  it('wrong role gets 403', () => {
    expect(outcome('READY', 'PICKED_UP', 'customer')).toBe('403:FORBIDDEN');
  });
});