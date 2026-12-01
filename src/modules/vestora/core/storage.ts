/**
 * Private file storage: data room document ar company upload. Link short-lived ar HMAC-signed.
 * Ekhon local disk (FILES_DIR). Ekadhik server instance chalale ei file-er modhye
 * S3 / Supabase Storage driver boshate hobe (saveFile, deleteFile, signedUrl).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { env } from '../../../config/env';
import { apiPublicUrl, DOWNLOAD_TTL_SEC } from '../config';
import { forbidden, notFoundError } from './errors';

const root = path.resolve(env.FILES_DIR);
const secret =
  env.FILE_SIGNING_SECRET ?? createHmac('sha256', env.OTP_SECRET).update('vestora-file-signing').digest('hex');

function resolveKey(key: string): string {
  const full = path.resolve(root, key);
  if (!full.startsWith(root + path.sep)) throw notFoundError();
  return full;
}

export async function saveFile(key: string, data: Buffer): Promise<void> {
  const full = resolveKey(key);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, data);
}

export async function deleteFile(key: string): Promise<void> {
  await rm(resolveKey(key), { force: true });
}

/** `inline`: browser-e dekhano (admin-er KYC photo), na hole download. Duto-i signature-er bhitore. */
const sign = (key: string, expires: number, name: string, inline: boolean) =>
  createHmac('sha256', secret).update(`${key}\n${expires}\n${name}${inline ? '\ninline' : ''}`).digest('hex');

export function signedUrl(
  key: string,
  downloadName: string,
  options: { ttlSec?: number; inline?: boolean } = {},
): { url: string; expiresAt: Date } {
  const expires = Math.floor(Date.now() / 1000) + (options.ttlSec ?? DOWNLOAD_TTL_SEC);
  const inline = options.inline ?? false;
  const safePath = key.split('/').map(encodeURIComponent).join('/');
  const query = new URLSearchParams({
    expires: String(expires),
    name: downloadName,
    signature: sign(key, expires, downloadName, inline),
    ...(inline ? { inline: '1' } : {}),
  });
  return { url: `${apiPublicUrl}/v1/files/${safePath}?${query}`, expiresAt: new Date(expires * 1000) };
}

/** Signed link ta ekhane download hoy. Session lage na: signature-i permission. */
export const filesRouter = Router();

filesRouter.get('/*key', (req, res, next) => {
  const params = req.params as unknown as { key: string[] };
  const key = params.key.join('/');
  const expires = Number(req.query.expires);
  const name = String(req.query.name ?? '');
  const given = Buffer.from(String(req.query.signature ?? ''), 'hex');
  const inline = req.query.inline === '1';
  const expected = Buffer.from(sign(key, expires, name, inline), 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected) || !(expires * 1000 > Date.now())) {
    throw forbidden('This download link is invalid or has expired.');
  }
  res.set('Cache-Control', 'private, no-store');
  const relative = path.relative(root, resolveKey(key)); // folder-er baire gele 404
  // root dile FILES_DIR-er path-e "." folder thakleo download kaj kore
  const done = (err?: Error) => {
    if (err && !res.headersSent) next(notFoundError('That file is not available.'));
  };
  if (!inline) return res.download(relative, name, { root }, done);
  // Admin app onno origin-e <img> diye dekhay
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.attachment(name);
  res.set('Content-Disposition', res.get('Content-Disposition')!.replace(/^attachment/, 'inline'));
  res.sendFile(relative, { root, cacheControl: false }, done);
});
