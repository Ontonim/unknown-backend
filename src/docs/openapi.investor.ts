/**
 * Investor website API (Phase 2-3) ar admin identity check review. openapi.ts eta merge kore.
 * Shesh kotha: website repo-r docs/backend-docs (02, 03) ar docs/admin/backend-docs (05).
 */

const bearer = [{ bearerAuth: [] }];
const json = (example: unknown) => ({ 'application/json': { schema: { type: Array.isArray(example) ? 'array' : 'object' }, example } });
const ok = (description: string, example: unknown) => ({ '200': { description, content: json(example) } });
const body = (example: unknown) => ({ required: true, content: json(example) });
const failures = (cases: Record<number, string>) =>
  Object.fromEntries(Object.entries(cases).map(([status, description]) => [status, { description }]));

type Op = {
  tag: string;
  id: string;
  summary: string;
  responses: Record<string, unknown>;
  request?: unknown;
  parameters?: unknown[];
};
const op = ({ tag, id, summary, responses, request, parameters }: Op) => ({
  tags: [tag],
  operationId: id,
  summary,
  security: bearer,
  ...(parameters ? { parameters } : {}),
  ...(request ? { requestBody: request } : {}),
  responses: { ...responses, ...failures({ 401: 'Session nai ba shesh', 403: 'Onno role' }) },
});

const kycState = {
  status: 'rejected',
  rejection: { reason: 'The photo of your ID is blurry.', redoStep: 'document' },
  personal: { fullName: 'Amina Rahman', dateOfBirth: '1990-04-21', nationality: 'BD' },
  address: { line1: '12 Lake Road', line2: null, city: 'Dhaka', postcode: '1212', country: 'BD' },
  document: { type: 'passport', uploadedAt: '2026-11-28T10:00:00Z' },
  selfie: { uploadedAt: '2026-11-28T10:02:00Z' },
  submittedAt: '2026-11-28T10:05:00Z',
  reviewedAt: '2026-11-28T16:00:00Z',
};
const kycOk = ok('Puro KycState', kycState);
const saveErrors = failures({ 409: '`kyc_locked`: pending ba approved', 422: '`validation_failed` + `fields`' });

const multipart = (properties: Record<string, unknown>, required: string[]) => ({
  required: true,
  content: { 'multipart/form-data': { schema: { type: 'object', required, properties } } },
});
const photo = { type: 'string', format: 'binary', description: 'JPEG, PNG, WebP, HEIC. Max 10 MB' };
const uploadErrors = failures({
  409: '`kyc_locked`',
  413: '`file_too_large` + `fields`',
  422: '`validation_failed` / `file_type_not_allowed` + `fields`',
  429: '`RATE_LIMITED` (ghonta-y 30 upload)',
});

const review = {
  ...kycState,
  status: 'pending',
  rejection: null,
  reviewedAt: null,
  images: { documentFront: { url: 'https://…', expiresAt: '2026-12-01T15:22:00Z' }, documentBack: null, selfie: { url: 'https://…', expiresAt: '2026-12-01T15:22:00Z' } },
  documentNumber: null,
  ageYears: 36,
  returnProductSlug: null,
  flags: [],
  history: [],
};
const investorId = [{ name: 'investorId', in: 'path', required: true, schema: { type: 'string' } }];
const APP = 'Investor: app shell';
const KYC = 'Investor: identity check';
const ADMIN = 'Admin: identity check';

export const investorTags = [
  { name: APP, description: 'Top bar: balance (USD cents) ar bell. `GET /api/me` "Profile"-e' },
  { name: KYC, description: 'Endpoint 18-23. Protita answer puro KycState' },
  { name: ADMIN, description: 'A75-A78 (admin docs draft). ADMIN role-er Bearer token' },
];

export const investorPaths = {
  '/api/wallet/summary': {
    get: op({
      tag: APP,
      id: 'getInvestorWalletSummary',
      summary: '16. Balance-er 4 ta ongsho (USD cents)',
      responses: ok('Summary', {
        currency: 'USD', totalCents: 648240, availableCents: 65000, lockedLowRiskCents: 400000, inHighRiskCents: 163240,
        pendingCents: 20000, unwithdrawnProfitCents: 1990, nextUnlockAt: null, nextPayoutAt: null,
      }),
    }),
  },
  '/api/notifications/unread-count': {
    get: op({ tag: APP, id: 'getUnreadCount', summary: '17. Bell-er number', responses: ok('Count', { count: 3 }) }),
  },
  '/api/kyc': { get: op({ tag: KYC, id: 'getKyc', summary: '18. Identity check-er obostha', responses: kycOk }) },
  '/api/kyc/personal': {
    put: op({ tag: KYC, id: 'putKycPersonal', summary: '19. Personal (18+)', request: body(kycState.personal), responses: { ...kycOk, ...saveErrors } }),
  },
  '/api/kyc/address': {
    put: op({ tag: KYC, id: 'putKycAddress', summary: '20. Address', request: body(kycState.address), responses: { ...kycOk, ...saveErrors } }),
  },
  '/api/kyc/document': {
    post: op({
      tag: KYC,
      id: 'postKycDocument',
      summary: '21. ID-r photo (passport chhara `back` lage)',
      request: multipart({ type: { type: 'string', enum: ['passport', 'national_id', 'driving_licence'] }, front: photo, back: photo }, ['type', 'front']),
      responses: { ...kycOk, ...uploadErrors },
    }),
  },
  '/api/kyc/selfie': {
    post: op({ tag: KYC, id: 'postKycSelfie', summary: '22. Selfie', request: multipart({ selfie: photo }, ['selfie']), responses: { ...kycOk, ...uploadErrors } }),
  },
  '/api/kyc/submit': {
    post: op({
      tag: KYC,
      id: 'submitKyc',
      summary: '23. Review-e pathao (body optional)',
      request: { required: false, content: json({ returnProductSlug: 'dhaka-tea-co-premium-blend' }) },
      responses: { ...kycOk, ...failures({ 409: '`kyc_locked`', 422: '`kyc_incomplete` ba `validation_failed`' }) },
    }),
  },
  '/api/admin/kyc': {
    get: op({
      tag: ADMIN,
      id: 'adminKycQueue',
      summary: 'A75. Queue (purono submit age)',
      parameters: [
        { name: 'status', in: 'query', schema: { type: 'string', enum: ['pending', 'approved', 'rejected'], default: 'pending' } },
        { name: 'limit', in: 'query', schema: { type: 'integer', default: 25, maximum: 100 } },
        { name: 'cursor', in: 'query', schema: { type: 'string' } },
        { name: 'q', in: 'query', description: 'Naam, username, mobile ba investor id', schema: { type: 'string', maxLength: 100 } },
        { name: 'documentType', in: 'query', schema: { type: 'string', enum: ['passport', 'national_id', 'driving_licence'] } },
        { name: 'country', in: 'query', description: 'Two-letter country code', schema: { type: 'string', minLength: 2, maxLength: 2 } },
      ],
      responses: ok('Queue', {
        data: [{ investorId: '3f1c…', fullName: 'Amina Rahman', country: 'BD', documentType: 'passport', submittedAt: '2026-11-30T16:00:00Z', waitingHours: 22, flags: [] }],
        nextCursor: null,
        total: 1,
      }),
    }),
  },
  '/api/admin/kyc/reject-reasons': {
    get: op({ tag: ADMIN, id: 'adminKycRejectReasons', summary: 'Reject reason list', responses: ok('List', [{ reasonCode: 'document_blurry', reason: 'The photo of your ID is blurry.', redoStep: 'document' }]) }),
  },
  '/api/admin/kyc/{investorId}': {
    get: op({ tag: ADMIN, id: 'adminKycReview', summary: 'A76. Review + 5 minute photo link (audit hoy)', parameters: investorId, responses: { ...ok('KycReview', review), ...failures({ 404: '`not_found`' }) } }),
  },
  '/api/admin/kyc/{investorId}/approve': {
    post: op({
      tag: ADMIN,
      id: 'adminKycApprove',
      summary: 'A77. Approve',
      parameters: investorId,
      request: { required: false, content: json({ reason: 'Documents match.' }) },
      responses: { ...ok('KycReview', { ...review, status: 'approved' }), ...failures({ 409: '`kyc_not_pending`' }) },
    }),
  },
  '/api/admin/kyc/{investorId}/reject': {
    post: op({
      tag: ADMIN,
      id: 'adminKycReject',
      summary: 'A78. Reject: `reasonCode`, ba `reason` + `redoStep`',
      parameters: investorId,
      request: body({ reasonCode: 'document_blurry', reason: null, redoStep: null }),
      responses: { ...ok('KycReview', { ...review, status: 'rejected' }), ...failures({ 409: '`kyc_not_pending`', 422: '`validation_failed`' }) },
    }),
  },
};
