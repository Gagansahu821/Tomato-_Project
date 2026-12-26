import { describe, expect, it } from 'vitest';
import { computeEta } from '../../src/modules/tracking/eta';

const rest = { lat: 12.97, lng: 77.59 };
const cust = { lat: 12.99, lng: 77.61 };
const base = { restaurant: rest, customer: cust };

describe('ETA', () => {
  it('is null once the order is finished', () => {
    expect(computeEta({ ...base, status: 'DELIVERED', rider: null })).toBeNull();
    expect(computeEta({ ...base, status: 'CANCELLED', rider: null })).toBeNull();
  });

  it('shrinks stage by stage', () => {
    const placed = computeEta({ ...base, status: 'ACCEPTED', rider: null })!.seconds;
    const awaitingRider = computeEta({ ...base, status: 'READY', rider: null })!.seconds;
    const riderAtRest = computeEta({ ...base, status: 'READY', rider: rest })!.seconds;
    const pickedUp = computeEta({ ...base, status: 'PICKED_UP', rider: rest })!.seconds;
    expect(placed).toBeGreaterThan(awaitingRider);
    expect(awaitingRider).toBeGreaterThan(riderAtRest);
    expect(riderAtRest).toBeGreaterThan(pickedUp);
  });

  it('counts down as the rider approaches the customer', () => {
    const far = computeEta({ ...base, status: 'PICKED_UP', rider: { lat: 12.9705, lng: 77.5905 } })!;
    const near = computeEta({ ...base, status: 'PICKED_UP', rider: { lat: 12.989, lng: 77.609 } })!;
    expect(near.seconds).toBeLessThan(far.seconds);
    expect(near.distance_m).toBeLessThan(far.distance_m);
  });

  it('never reports below 30 seconds', () => {
    expect(computeEta({ ...base, status: 'PICKED_UP', rider: cust })!.seconds).toBe(30);
  });
});