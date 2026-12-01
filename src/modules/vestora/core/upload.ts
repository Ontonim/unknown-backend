/** multipart/form-data: Node-er built-in parser, size limit shoho */
import type { Request } from 'express';
import { MAX_UPLOAD_BYTES } from '../config';
import { ApiError, validationError } from './errors';

const tooLarge = () =>
  new ApiError(413, 'file_too_large', 'The file is too large. The limit is 25 MB.', {
    fields: { file: 'Choose a file of 25 MB or less.' },
  });

export type MultipartLimit = {
  /** Error kon field-e dekhabe */
  field: string;
  maxBodyBytes: number;
  tooLarge: () => ApiError;
};

const DOCUMENT_UPLOAD: MultipartLimit = {
  field: 'file',
  maxBodyBytes: MAX_UPLOAD_BYTES + 64 * 1024, // boundary + field header-er jayga
  tooLarge,
};

function readBody(req: Request, { field, maxBodyBytes, tooLarge }: MultipartLimit): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBodyBytes) {
        req.off('data', onData);
        req.resume(); // baki data fele dao, tahole client 413 response porte pare
        reject(tooLarge());
        return;
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
    req.on('aborted', () => reject(validationError({ [field]: 'The upload was interrupted.' })));
  });
}

export async function readMultipart(req: Request, limit: MultipartLimit = DOCUMENT_UPLOAD): Promise<FormData> {
  const contentType = req.get('content-type') ?? '';
  if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
    throw validationError({ [limit.field]: 'Send the file as multipart/form-data.' });
  }
  if (Number(req.get('content-length') ?? 0) > limit.maxBodyBytes) {
    req.resume();
    throw limit.tooLarge();
  }
  const body = await readBody(req, limit);
  try {
    return await new Response(new Uint8Array(body), { headers: { 'content-type': contentType } }).formData();
  } catch {
    throw validationError({ [limit.field]: 'The upload could not be read.' });
  }
}

/** Extension/mimetype bishwas na kore file-er prothom byte dekhe */
export function sniffFile(data: Buffer): { ext: 'pdf' | 'jpg' | 'png'; mime: string } | null {
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return { ext: 'pdf', mime: 'application/pdf' };
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', mime: 'image/png' };
  }
  return null;
}

export function assertSize(bytes: number) {
  if (bytes > MAX_UPLOAD_BYTES) throw tooLarge();
}
