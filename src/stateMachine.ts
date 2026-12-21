import { Role } from './auth';
import { AppError, errors } from './errors';

export type Status = 'PLACED' | 'ACCEPTED' | 'READY' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';

// from -> to -> roles allowed to trigger it
const rules: Record<Status, Partial<Record<Status, Role[]>>> = {
  PLACED:    { ACCEPTED: ['restaurant', 'admin'], CANCELLED: ['customer', 'restaurant', 'admin'] },
  ACCEPTED:  { READY: ['restaurant', 'admin'],    CANCELLED: ['customer', 'restaurant', 'admin'] },
  READY:     { PICKED_UP: ['rider'],              CANCELLED: ['restaurant', 'admin'] },
  PICKED_UP: { DELIVERED: ['rider'] },
  DELIVERED: {},
  CANCELLED: {},
};

export function assertTransition(from: Status, to: Status, role: Role) {
  const allowed = rules[from]?.[to];
  if (!allowed) {
    throw new AppError(409, 'ILLEGAL_TRANSITION', `Cannot move order from ${from} to ${to}`);
  }
  if (!allowed.includes(role)) throw errors.forbidden(`${role} cannot move ${from} to ${to}`);
}