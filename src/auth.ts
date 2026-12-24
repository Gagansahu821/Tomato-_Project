import jwt from 'jsonwebtoken';
import { FastifyRequest } from 'fastify';
import { config } from './config';
import { errors } from './errors';

export type Role = 'customer' | 'restaurant' | 'rider' | 'admin';
export interface AuthUser { id: string; role: Role }

declare module 'fastify' {
  interface FastifyRequest { user?: AuthUser }
}

export const signToken = (user: AuthUser) =>
  jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, { expiresIn: '7d' });

export function authenticate(...roles: Role[]) {
    return async (req: FastifyRequest) => {
    const header = req.headers.authorization;
    const raw = header?.startsWith('Bearer ') ? header.slice(7) : (req.query as any)?.token;
    if (!raw || typeof raw !== 'string') throw errors.unauthorized();
    try {
      const p = jwt.verify(raw, config.jwtSecret) as any;
      req.user = { id: p.sub, role: p.role };
    } catch {
      throw errors.unauthorized();
    }
    if (roles.length && !roles.includes(req.user.role)) throw errors.forbidden();
  };
}