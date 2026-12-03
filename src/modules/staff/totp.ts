/** Authenticator app code (RFC 6238: 6 digit, 30 second) ar secret encrypt kore rakha. Node crypto, kono library na. */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_MS = 30_000;

export function newSecret(): string {
  let bits = '';
  for (const b of randomBytes(20)) bits += b.toString(2).padStart(8, '0');
  return bits.match(/.{5}/g)!.map((c) => ALPHABET[parseInt(c, 2)]).join('');
}

function decode32(secret: string): Buffer {
  let bits = '';
  for (const ch of secret) bits += ALPHABET.indexOf(ch).toString(2).padStart(5, '0');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
}

export function totpAt(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / STEP_MS)));
  const mac = createHmac('sha1', decode32(secret)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Phone-er ghori ektu age-pichhe holeo: age ar porer ek step */
export function verifyTotp(secret: string, code: string): boolean {
  const given = Buffer.from(code);
  return [-1, 0, 1].some((d) => {
    const expected = Buffer.from(totpAt(secret, Date.now() + d * STEP_MS));
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

const key = createHash('sha256').update(`staff-totp:${env.OTP_SECRET}`).digest();

export function encryptSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function decryptSecret(stored: string): string {
  const raw = Buffer.from(stored, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

export const otpauthUrl = (email: string, secret: string) =>
  `otpauth://totp/Vestora:${encodeURIComponent(email)}?secret=${secret}&issuer=Vestora`;
