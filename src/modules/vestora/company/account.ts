/** Endpoint 18-20: signed-in company account */
import { Router } from 'express';
import { z } from 'zod';
import type { VCompanyDocument, VCompanyDocType, VTrackerStage } from '@prisma/client';
import { prisma } from '../../../lib/prisma';
import { audit } from '../../../lib/audit';
import { logger } from '../../../lib/logger';
import { COMPANY_DOCUMENTS, DILIGENCE_STAGES, TRACKER_STAGES } from '../config';
import { notFoundError, parse, validationError, ApiError } from '../core/errors';
import { iso, newId } from '../core/format';
import { limit, noStore } from '../core/http';
import { requireCompany, requireSession } from '../core/session';
import { deleteFile, saveFile } from '../core/storage';
import { assertSize, readMultipart, sniffFile } from '../core/upload';
import { catalog } from '../opportunities/catalog';

export const companyAccountRouter = Router();
companyAccountRouter.use(noStore, requireSession, requireCompany);

const DOC_TYPES = COMPANY_DOCUMENTS.map((d) => d.type) as [VCompanyDocType, ...VCompanyDocType[]];
const DOC_TITLES = new Map<string, string>(COMPANY_DOCUMENTS.map((d) => [d.type, d.title])); // O(1) title lookup

const documentRow = (type: VCompanyDocType, row?: VCompanyDocument) => ({
  type,
  title: DOC_TITLES.get(type)!,
  status: row?.status ?? 'missing',
  uploadedAt: row ? iso(row.uploadedAt) : null,
  note: row?.note ?? null,
});

/** Company-r shesh application (companyId, createdAt desc index) */
const latestApplication = (companyId: string) => ({ where: { companyId }, orderBy: { createdAt: 'desc' as const } });
const noApplication = () => notFoundError('No application was found for this company.');

async function currentApplication(companyId: string) {
  const application = await prisma.vCompanyApplication.findFirst({
    ...latestApplication(companyId),
    include: { opportunity: { select: { id: true, slug: true, fundsReleasedAt: true } }, diligence: true },
  });
  if (!application) throw noApplication();
  return application;
}

const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Dhaka' });

// 18. GET /company/application
companyAccountRouter.get('/application', async (req, res) => {
  const companyId = req.vs!.user.companyId!;
  const app = await currentApplication(companyId);
  const [uploaded, published] = await Promise.all([
    prisma.vCompanyDocument.count({ where: { companyId } }),
    app.opportunity ? catalog().then((all) => all.find((i) => i.id === app.opportunity!.id)) : undefined,
  ]);

  let status = app.status;
  if (status !== 'declined' && published) status = published.card.status === 'funded' ? 'funded' : 'live';

  const order = TRACKER_STAGES.map((s) => s.key) as VTrackerStage[];
  let current: number;
  if (status === 'funded') {
    current = app.opportunity?.fundsReleasedAt ? order.length : order.indexOf('funds_released');
  } else if (status === 'live') current = order.indexOf('live_round');
  else if (status === 'approved') current = Math.max(order.indexOf(app.currentStage), order.indexOf('live_round'));
  else current = order.indexOf(app.currentStage);

  const pendingCheck = DILIGENCE_STAGES.find((s) =>
    app.diligence.some((d) => d.stage === s.stage && d.result === 'pending'),
  );
  const custom = (app.stageNotes ?? {}) as Record<string, string | undefined>;
  const defaultNote: Partial<Record<VTrackerStage, string | null>> = {
    application: `Received ${shortDate.format(app.createdAt)}`,
    documents: `${uploaded} of ${COMPANY_DOCUMENTS.length} uploaded`,
    diligence: order[current] === 'diligence' && pendingCheck ? `${pendingCheck.title} in progress` : null,
  };

  res.json({
    reference: app.reference,
    status,
    stages: TRACKER_STAGES.map((s, i) => ({
      key: s.key,
      title: s.title,
      state: i < current ? 'done' : i === current ? 'current' : 'next',
      note: custom[s.key] ?? defaultNote[s.key] ?? null,
    })),
    analyst: app.analystName && app.analystEmail ? { name: app.analystName, email: app.analystEmail } : null,
    opportunitySlug: published?.card.slug ?? null,
    ...(status === 'declined' ? { declineStage: app.declineStage, declineReason: app.declineReason } : {}),
  });
});

// 19. GET /company/documents
companyAccountRouter.get('/documents', async (req, res) => {
  const rows = await prisma.vCompanyDocument.findMany({ where: { companyId: req.vs!.user.companyId! } });
  const byType = new Map(rows.map((r) => [r.type, r])); // O(T + R), ager rows.find O(T·R)
  res.json({ data: DOC_TYPES.map((type) => documentRow(type, byType.get(type))) });
});

const uploadSchema = z.object({ type: z.enum(DOC_TYPES, { error: 'Choose a document type from the checklist.' }) });

// 19. POST /company/documents  (multipart: type, file)
companyAccountRouter.post('/documents', limit('upload', 30, 3600, (req) => req.vs!.user.id), async (req, res) => {
  const user = req.vs!.user;
  const companyId = user.companyId!;
  const form = await readMultipart(req);
  const { type } = parse(uploadSchema, { type: form.get('type') ?? undefined });

  const file = form.get('file');
  if (!file || typeof file === 'string' || file.size === 0) throw validationError({ file: 'Attach a file.' });
  assertSize(file.size);
  const data = Buffer.from(await file.arrayBuffer());
  const kind = sniffFile(data);
  if (!kind) {
    throw new ApiError(415, 'file_type_not_allowed', 'Only PDF, JPG and PNG files are accepted.', {
      fields: { file: 'Upload a PDF, JPG or PNG.' },
    });
  }

  const storageKey = `company/${companyId}/${type}-${newId('f')}.${kind.ext}`;
  await saveFile(storageKey, data);
  const previous = await prisma.vCompanyDocument.findUnique({ where: { companyId_type: { companyId, type } } });
  const values = {
    status: 'submitted' as const,
    storageKey,
    fileName: (file.name || `${type}.${kind.ext}`).slice(0, 200),
    mimeType: kind.mime,
    sizeBytes: data.length,
    uploadedAt: new Date(),
    note: null,
    reviewedAt: null,
  };
  let row: VCompanyDocument;
  try {
    row = await prisma.vCompanyDocument.upsert({
      where: { companyId_type: { companyId, type } },
      create: { companyId, type, ...values },
      update: values,
    });
  } catch (e) {
    await deleteFile(storageKey).catch(() => undefined);
    throw e;
  }
  if (previous) {
    await deleteFile(previous.storageKey).catch((err) => logger.warn({ err }, 'old company document not removed'));
  }
  await audit(prisma, {
    actorId: user.id,
    action: 'VESTORA_COMPANY_DOCUMENT_UPLOAD',
    entity: 'VCompanyDocument',
    entityId: row.id,
    meta: { type, sizeBytes: data.length },
    ip: req.ip,
  });
  res.status(201).json(documentRow(type, row));
});

// 20. GET /company/round  (publish howar age 404)
companyAccountRouter.get('/round', async (req, res) => {
  // Shudhu opportunityId lage: include chhara 1 query (ager opportunity + diligence shoho 3)
  const app = await prisma.vCompanyApplication.findFirst({
    ...latestApplication(req.vs!.user.companyId!),
    select: { opportunityId: true },
  });
  if (!app) throw noApplication();
  const item = app.opportunityId ? (await catalog()).find((i) => i.id === app.opportunityId) : undefined;
  if (!item) throw notFoundError('Your round is not published yet.');
  const c = item.card;
  // Shudhu total: kono individual investor-er tothyo na
  res.json({
    opportunitySlug: c.slug,
    targetRaiseCents: c.targetRaiseCents,
    committedCents: c.raisedCents,
    investorCount: c.investorCount,
    closesAt: c.closesAt,
    status: c.status,
    fundsArriveAs: item.fundsArriveAs,
    firstReportDue: item.firstReportDue,
  });
});
