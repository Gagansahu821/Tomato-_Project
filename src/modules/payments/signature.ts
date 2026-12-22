import crypto from 'crypto';
import { AppError } from '../../errors';

const bad = (code: string, msg: string) => new AppError(401, code, msg);

/**
 * Header format: X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 * Verified against the RAW bytes, never re-serialized JSON.
 */
export function verifySignature(
  header: string | undefined,
  rawBody: string,
  secret: string,
  toleranceSec: number,
  nowSec = Math.floor(Date.now() / 1000),
) {
  if (!header) throw bad('INVALID_SIGNATURE', 'Missing X-Signature header');

  let t: string | undefined;
  const sigs: string[] = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === 't') t = v;
    else if (k === 'v1') sigs.push(v);
  }
  if (!t || !/^\d+$/.test(t) || sigs.length === 0) {
    throw bad('INVALID_SIGNATURE', 'Malformed X-Signature header');
  }

  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  const ok = sigs.some(
    s => /^[0-9a-f]{64}$/i.test(s) && crypto.timingSafeEqual(Buffer.from(s, 'hex'), expected),
  );
  if (!ok) throw bad('INVALID_SIGNATURE', 'Signature mismatch');

  // Freshness is checked AFTER the signature so unauthenticated callers learn nothing.
  if (Math.abs(nowSec - Number(t)) > toleranceSec) {
    throw bad('STALE_SIGNATURE', 'Timestamp outside tolerance window');
  }
}