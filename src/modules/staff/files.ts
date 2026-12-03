/** A29 `POST /company/files` ar public image route. Admin docs 02. */
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import type { StoredFile } from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { apiPublicUrl } from '../vestora/config';
import { ApiError, notFoundError, validationError } from '../vestora/core/errors';
import { iso } from '../vestora/core/format';
import { saveFile, signedUrl } from '../vestora/core/storage';
import { readMultipart, sniffFile } from '../vestora/core/upload';
import { record } from './core';

const MB = 1024 * 1024;
const RULES = {
  logo: { types: ['png', 'webp', 'svg'], max: MB, label: 'a PNG, WebP or SVG of 1 MB or less' },
  product_image: { types: ['jpg', 'png', 'webp'], max: 5 * MB, label: 'a JPEG, PNG or WebP of 5 MB or less' },
  document: { types: ['pdf'], max: 10 * MB, label: 'a PDF of 10 MB or less' },
} as const;
export type Purpose = keyof typeof RULES;

const MIME: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml' };

function sniff(data: Buffer): string | null {
  const known = sniffFile(data);
  if (known) return known.ext;
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  const text = data.toString('utf8').trimStart();
  // Script-wala SVG neya hoy na
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text) && !/<script|\son\w+\s*=|javascript:|<foreignObject/i.test(text)) return 'svg';
  return null;
}

export const publicFileUrl = (id: string) => `${apiPublicUrl}/api/public-files/${id}`;

export const fileDto = (f: StoredFile) => ({
  id: f.id,
  purpose: f.purpose,
  name: f.name,
  sizeBytes: f.sizeBytes,
  contentType: f.contentType,
  url: f.purpose === 'document' ? signedUrl(f.storageKey, f.name).url : publicFileUrl(f.id),
  createdAt: iso(f.createdAt),
});

/** Profile/product-e boshanor age: file ta ei company-r, ar thik dhoroner */
export async function ownFiles(companyId: string, ids: string[], purpose: Purpose, field: string) {
  const files = await prisma.storedFile.findMany({ where: { id: { in: ids }, companyId, purpose } });
  const byId = new Map(files.map((f) => [f.id, f]));
  if (ids.some((id) => !byId.has(id))) throw validationError({ [field]: 'Upload the file first.' });
  return byId;
}

export const companyFilesRouter = Router(); // /api/company/files

companyFilesRouter.post('/', async (req, res) => {
  const tooLarge = () => new ApiError(413, 'file_too_large', 'The file is too large.', { fields: { file: 'Choose a smaller file.' } });
  const form = await readMultipart(req, { field: 'file', maxBodyBytes: 10 * MB + 64 * 1024, tooLarge });
  const purpose = String(form.get('purpose') ?? '') as Purpose;
  const rule = RULES[purpose];
  if (!rule || !Object.hasOwn(RULES, purpose)) throw validationError({ purpose: 'Use logo, product_image or document.' });
  const file = form.get('file');
  if (!file || typeof file === 'string') throw validationError({ file: 'Choose a file.' });
  const data = Buffer.from(await file.arrayBuffer());
  const ext = sniff(data);
  if (!ext || !(rule.types as readonly string[]).includes(ext)) throw validationError({ file: `Use ${rule.label}.` });
  if (data.length > rule.max) throw tooLarge();

  const id = `fil_${randomUUID()}`;
  const storageKey = `staff/${req.company!.id}/${id}.${ext}`;
  await saveFile(storageKey, data);
  const stored = await prisma.$transaction(async (tx) => {
    const stored = await tx.storedFile.create({
      data: {
        id,
        companyId: req.company!.id,
        purpose,
        name: (file.name || `file.${ext}`).replace(/[^\p{L}\p{N} ._-]/gu, '').slice(-120),
        sizeBytes: data.length,
        contentType: MIME[ext]!,
        storageKey,
        createdById: req.staff!.id,
      },
    });
    await record(tx, req, { action: 'file.upload', entity: 'StoredFile', entityId: id, label: stored.name });
    return stored;
  });
  res.status(201).json(fileDto(stored));
});

/** Logo ar product image investor app dekhay, tai login chhara. Document kokhono na. */
export const publicFilesRouter = Router(); // /api/public-files

publicFilesRouter.get('/:id', async (req, res) => {
  const file = await prisma.storedFile.findFirst({ where: { id: String(req.params.id), purpose: { in: ['logo', 'product_image'] } } });
  const full = file && path.resolve(env.FILES_DIR, file.storageKey);
  if (!file || !full || !existsSync(full)) throw notFoundError('That file is not available.');
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  res.set('Cache-Control', 'public, max-age=86400, immutable');
  res.type(file.contentType);
  createReadStream(full).pipe(res);
});
