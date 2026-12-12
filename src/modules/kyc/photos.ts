/** KYC photo: JPEG, PNG, WebP, HEIC, protita max 10 MB (doc 03). File-er prothom byte dekhe type bujhi. */
import { randomUUID } from 'node:crypto';
import { logger } from '../../lib/logger';
import { ApiError, validationError } from '../vestora/core/errors';
import { deleteFile, saveFile } from '../vestora/core/storage';

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);

export function sniffPhoto(data: Buffer): 'jpg' | 'png' | 'webp' | 'heic' | null {
  const ascii = (from: number, to: number) => data.subarray(from, to).toString('latin1');
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(4, 8) === 'ftyp') {
    // ftyp box: major brand (8), version (12), compatible brand gulo (16...)
    const end = Math.min(data.length, data.readUInt32BE(0), 256);
    const brands = [ascii(8, 12)];
    for (let i = 16; i + 4 <= end; i += 4) brands.push(ascii(i, i + 4));
    if (brands.some((b) => HEIC_BRANDS.has(b)) || (brands[0] === 'mif1' && !brands.includes('avif'))) return 'heic';
  }
  return null;
}

export const photoTooLarge = (field: string) =>
  new ApiError(413, 'file_too_large', 'That photo is too large. The limit is 10 MB.', {
    fields: { [field]: 'Choose a photo of 10 MB or less.' },
  });

export type Photo = { data: Buffer; ext: string };

/** multipart field theke photo; na thakle, boro hole ba onno type hole oi field-er naam-e error */
export async function readPhoto(form: FormData, field: string, missing: string): Promise<Photo> {
  const file = form.get(field);
  if (!file || typeof file === 'string' || file.size === 0) throw validationError({ [field]: missing });
  if (file.size > MAX_PHOTO_BYTES) throw photoTooLarge(field);
  const data = Buffer.from(await file.arrayBuffer());
  const ext = sniffPhoto(data);
  if (!ext) {
    throw new ApiError(422, 'file_type_not_allowed', 'Use a JPEG, PNG, WebP or HEIC photo.', {
      fields: { [field]: 'Use a JPEG, PNG, WebP or HEIC photo.' },
    });
  }
  return { data, ext };
}

export async function savePhoto(userId: string, photo: Photo): Promise<string> {
  const key = `kyc/${userId}/${randomUUID()}.${photo.ext}`;
  await saveFile(key, photo.data);
  return key;
}

/** Purono/baddo photo muche; fail korle request fail hobe na */
export async function removePhotos(keys: (string | null | undefined)[]) {
  await Promise.all(
    keys.filter((key): key is string => !!key).map((key) => deleteFile(key).catch((err) => logger.warn({ err, key }, 'could not delete kyc photo'))),
  );
}
