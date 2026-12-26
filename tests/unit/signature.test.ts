import crypto from 'crypto';
import { describe, expect, it } from 'vitest';
import { verifySignature } from '../../src/modules/payments/signature';

const SECRET = 'whsec_aiopen_r2_test';
const NOW = 1_800_000_000;
const sig = (body: string, t = NOW, secret = SECRET) =>
  `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const code = (fn: () => void) => { try { fn(); } catch (e: any) { return e.code; } return null; };

describe('webhook signature', () => {
  const body = '{"id":"e1"}';
  it('accepts a valid signature', () => {
    expect(code(() => verifySignature(sig(body), body, SECRET, 300, NOW))).toBeNull();
  });
  it('rejects wrong secret, tampered body, missing and malformed headers', () => {
    expect(code(() => verifySignature(sig(body, NOW, 'x'), body, SECRET, 300, NOW))).toBe('INVALID_SIGNATURE');
    expect(code(() => verifySignature(sig(body), body + ' ', SECRET, 300, NOW))).toBe('INVALID_SIGNATURE');
    expect(code(() => verifySignature(undefined, body, SECRET, 300, NOW))).toBe('INVALID_SIGNATURE');
    expect(code(() => verifySignature('garbage', body, SECRET, 300, NOW))).toBe('INVALID_SIGNATURE');
    expect(code(() => verifySignature(`t=${NOW},v1=zz`, body, SECRET, 300, NOW))).toBe('INVALID_SIGNATURE');
  });
  it('rejects a correctly signed but stale timestamp', () => {
    expect(code(() => verifySignature(sig(body, NOW - 301), body, SECRET, 300, NOW))).toBe('STALE_SIGNATURE');
  });
});