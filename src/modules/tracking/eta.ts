import { config } from '../../config';

export interface Pt { lat: number; lng: number }

export function haversineM(a: Pt, b: Pt) {
  const R = 6371000, rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const roadM = (a: Pt, b: Pt) => haversineM(a, b) * config.etaRoadFactor;
const travelS = (m: number) => m / ((config.etaSpeedKmh * 1000) / 3600);

export interface Eta { seconds: number; at: string; distance_m: number; basis: string }

/** Pure function: easy to unit-test (Day 5). */
export function computeEta(i: {
  status: string; rider: Pt | null; restaurant: Pt; customer: Pt; now?: number;
}): Eta | null {
  const { status, rider, restaurant, customer } = i;
  if (status === 'DELIVERED' || status === 'CANCELLED') return null;

  const restToCust = roadM(restaurant, customer);
  let sec = 0, dist = 0, basis = '';

  if (status === 'PICKED_UP') {
    dist = roadM(rider ?? restaurant, customer);
    sec = travelS(dist);
    basis = rider ? 'rider_to_customer' : 'restaurant_to_customer';
  } else if (status === 'READY' && rider) {
    const toRest = roadM(rider, restaurant);
    dist = toRest + restToCust;
    sec = travelS(dist) + config.etaHandoffSec;
    basis = 'rider_to_restaurant_to_customer';
  } else if (status === 'READY') {
    dist = restToCust;
    sec = travelS(dist) + config.etaDispatchBufferSec + config.etaHandoffSec;
    basis = 'awaiting_rider';
  } else { // PLACED, ACCEPTED
    dist = restToCust;
    sec = travelS(dist) + config.etaPrepSec + config.etaDispatchBufferSec + config.etaHandoffSec;
    basis = 'awaiting_preparation';
  }
  sec = Math.max(30, Math.round(sec));
  return { seconds: sec, at: new Date((i.now ?? Date.now()) + sec * 1000).toISOString(), distance_m: Math.round(dist), basis };
}