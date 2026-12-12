/** /api/kyc (docs/backend-docs/03-identity-check.md, endpoint 18-23). Protita answer puro KycState. */
import { Router, type Request } from 'express';
import { authenticate, requireRole } from '../../middleware/auth';
import { makeLimiter } from '../../middleware/rateLimit';
import { parse } from '../vestora/core/errors';
import { readMultipart } from '../vestora/core/upload';
import { MAX_PHOTO_BYTES, photoTooLarge, readPhoto, removePhotos, savePhoto, type Photo } from './photos';
import { addressSchema, documentTypeSchema, personalSchema, submitSchema } from './schema';
import { assertEditable, getKycState, saveStep, submitKyc } from './service';

export const kycRouter = Router();
kycRouter.use(authenticate, requireRole('USER'));

const uploadLimit = makeLimiter({
  prefix: 'kyc-upload',
  points: 30,
  durationSec: 3600,
  key: (req) => req.auth!.id,
  message: 'Too many uploads. Try again later.',
});

/** `photos` ta photo + chhoto text field-er jayga */
const readPhotoForm = (req: Request, field: string, photos: number) =>
  readMultipart(req, {
    field,
    maxBodyBytes: photos * MAX_PHOTO_BYTES + 64 * 1024,
    tooLarge: () => photoTooLarge(field),
  });

/** Photo disk-e rekhe DB-te likhe; DB fail korle notun file, hole purono file muche */
async function savePhotos(
  userId: string,
  photos: (Photo | null)[],
  write: (keys: (string | null)[]) => ReturnType<typeof saveStep>,
) {
  let keys: (string | null)[] = [];
  try {
    // Front ar back eksathe likhi
    const saved = await Promise.allSettled(photos.map((photo) => (photo ? savePhoto(userId, photo) : Promise.resolve(null))));
    keys = saved.map((s) => (s.status === 'fulfilled' ? s.value : null));
    const failed = saved.find((s) => s.status === 'rejected');
    if (failed) throw (failed as PromiseRejectedResult).reason;
    return await write(keys);
  } catch (e) {
    await removePhotos(keys);
    throw e;
  }
}

// 18
kycRouter.get('/', async (req, res) => {
  res.json(await getKycState(req.auth!.id));
});

// 19
kycRouter.put('/personal', async (req, res) => {
  const body = parse(personalSchema, req.body);
  res.json((await saveStep(req.auth!.id, body)).state);
});

// 20
kycRouter.put('/address', async (req, res) => {
  const body = parse(addressSchema, req.body);
  res.json((await saveStep(req.auth!.id, { ...body, line2: body.line2 ?? null })).state);
});

// 21. multipart: type, front, back (passport chhara)
kycRouter.post('/document', uploadLimit, async (req, res) => {
  const userId = req.auth!.id;
  await assertEditable(userId);
  const form = await readPhotoForm(req, 'front', 2);
  const { type } = parse(documentTypeSchema, { type: form.get('type') ?? undefined });
  const front = await readPhoto(form, 'front', 'Add a photo of your ID.');
  const back = type === 'passport' ? null : await readPhoto(form, 'back', 'Add a photo of the back of your ID.');

  const { replaced, state } = await savePhotos(userId, [front, back], ([frontKey, backKey]) =>
    saveStep(userId, { documentType: type, documentFrontKey: frontKey, documentBackKey: backKey, documentUploadedAt: new Date() }),
  );
  await removePhotos([replaced?.documentFrontKey, replaced?.documentBackKey]);
  res.json(state);
});

// 22. multipart: selfie
kycRouter.post('/selfie', uploadLimit, async (req, res) => {
  const userId = req.auth!.id;
  await assertEditable(userId);
  const form = await readPhotoForm(req, 'selfie', 1);
  const selfie = await readPhoto(form, 'selfie', 'Add a selfie.');

  const { replaced, state } = await savePhotos(userId, [selfie], ([selfieKey]) =>
    saveStep(userId, { selfieKey, selfieUploadedAt: new Date() }),
  );
  await removePhotos([replaced?.selfieKey]);
  res.json(state);
});

// 23. body nai, ba { returnProductSlug }
kycRouter.post('/submit', async (req, res) => {
  const { returnProductSlug } = parse(submitSchema, req.body);
  res.json(await submitKyc(req.auth!.id, returnProductSlug ?? null));
});
