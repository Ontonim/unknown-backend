/**
 * Vestora API (/v1) er OpenAPI 3.1 spec. Scalar-e "Vestora API v1" document.
 * Example gulo "Vestora: API specification for the backend" PDF theke.
 */
import { REVENUE_BANDS, RAISE_BANDS } from '../modules/vestora/company/applications';
import { COMPANY_DOCUMENTS } from '../modules/vestora/config';
import { RISKS, SECTORS } from '../modules/vestora/core/validators';

type Schema = Record<string, unknown>;

/* ------------------------------- helpers ------------------------------- */

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const str = (extra: Schema = {}): Schema => ({ type: 'string', ...extra });
const int = (extra: Schema = {}): Schema => ({ type: 'integer', ...extra });
const num: Schema = { type: 'number' };
const bool: Schema = { type: 'boolean' };
const dateTime = str({ format: 'date-time' });
const nullable = (s: Schema): Schema => ({ ...s, type: [s.type, 'null'] });
const list = (items: Schema): Schema => ({ type: 'array', items });
const oneOf = (values: readonly string[]): Schema => str({ enum: values });
const obj = (properties: Record<string, Schema>, optional: string[] = []): Schema => ({
  type: 'object',
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
  properties,
});

const json = (schema: Schema, example?: unknown) => ({
  'application/json': { schema, ...(example === undefined ? {} : { example }) },
});
const ok = (description: string, schema: Schema, example: unknown) => ({ description, content: json(schema, example) });
const body = (schema: Schema, example: unknown) => ({ required: true, content: json(schema, example) });

type ErrorCase = [code: string, message: string, extra?: Record<string, unknown>];

/** Status onujayi error response; ek status-e ekadhik code hole alada example */
function errors(cases: Record<number, ErrorCase[]>) {
  return Object.fromEntries(
    Object.entries(cases).map(([status, group]) => [
      status,
      {
        description: group.map(([code]) => `\`${code}\``).join(', '),
        content: {
          'application/json': {
            schema: ref('Error'),
            examples: Object.fromEntries(
              group.map(([code, message, extra]) => [code, { value: { error: { code, message, ...extra } } }]),
            ),
          },
        },
      },
    ]),
  );
}

const invalid: ErrorCase = [
  'validation_failed',
  'Please check the highlighted fields.',
  { fields: { email: "That email address doesn't look right." } },
];
const limited: ErrorCase = ['rate_limited', 'Too many requests. Please try again shortly.', { retryAfterSeconds: 60 }];
const noAuth: ErrorCase = ['unauthenticated', 'Please sign in to continue.'];
const notCompany: ErrorCase = ['forbidden', 'This page is for company accounts.'];
const notFound: ErrorCase = ['not_found', 'We could not find that.'];

const session = [{ sessionCookie: [] }];
const pathParam = (name: string, example: string) => ({ name, in: 'path', required: true, schema: str(), example });
const queryParam = (name: string, schema: Schema, description: string) => ({ name, in: 'query', required: false, schema, description });
const setCookie = {
  'Set-Cookie': {
    description: '`vestora_session`; HttpOnly; Secure; SameSite=Lax',
    schema: str(),
  },
};

/* ------------------------------- examples ------------------------------- */

const user = {
  user: {
    id: 'usr_01JDX4M8ZP',
    accountType: 'individual',
    fullName: 'Test Investor',
    entityName: null,
    email: 'test.investor@example.com',
    emailVerified: false,
    phone: '+8801712345678',
    phoneVerified: true,
    country: 'BD',
    kycStatus: 'not_started',
    createdAt: '2026-11-28T10:02:14Z',
  },
};

const phone = {
  masked: '+880 •••• •••678',
  codeLength: 6,
  expiresAt: '2026-11-28T10:10:00Z',
  resendAvailableAt: '2026-11-28T10:01:00Z',
};

const card = {
  slug: 'northwind-agritech',
  name: 'Northwind Agritech',
  initials: 'NA',
  logoUrl: null,
  sector: 'agriculture',
  city: 'Nakuru',
  country: 'KE',
  summary: 'Cold-chain storage network cutting post-harvest loss for 9,000 farmers.',
  instrument: 'revenue_share_note',
  projectedReturn: { minPercent: 14, maxPercent: 18 },
  termMonths: 36,
  minInvestmentCents: 50000,
  targetRaiseCents: 120000000,
  raisedCents: 91200000,
  investorCount: 418,
  risk: 'moderate',
  status: 'open',
  opensAt: '2026-11-10T00:00:00Z',
  closesAt: '2026-12-10T12:00:00Z',
};

const documentExample = {
  type: 'audited_accounts',
  title: 'Two years of audited financial statements',
  status: 'needs_changes',
  uploadedAt: '2026-11-29T08:20:00Z',
  note: "FY24 is missing the auditor's signature page",
};

const sessionResponse = (description: string) => ({
  ...ok(description, ref('UserResponse'), user),
  headers: setCookie,
});

/* --------------------------------- spec --------------------------------- */

export function buildVestoraOpenApi(origin: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Vestora API',
      version: '1.0.0',
      description: [
        'Vestora website-er 20 ta JSON endpoint.',
        '',
        '## Conventions',
        '| Topic | Rule |',
        '|---|---|',
        '| Format | JSON in/out, field name camelCase |',
        '| Session | `vestora_session` cookie (HttpOnly, Secure, SameSite=Lax). Browser theke `credentials: "include"`. Token localStorage-e na |',
        '| Money | Integer US cents, field `...Cents` (`91200000` = $912,000) |',
        '| Percentages | Number: `2.5` = 2.5% |',
        '| Dates | ISO 8601 UTC: `2026-12-02T12:00:00Z` |',
        '| Phone | E.164: `+8801712345678` |',
        '| Countries | ISO 3166-1 alpha-2: `BD`, `KE`, `MY` |',
        '| Lists | `?limit=20&cursor=...` -> `{ "data": [...], "nextCursor": "..." \\| null }` |',
        '| Rate limit | `429` + `Retry-After` header + `retryAfterSeconds` |',
        '',
        '## Error shape',
        '```json\n{ "error": { "code": "validation_failed", "message": "Please check the highlighted fields.", "fields": { "email": "..." } } }\n```',
        'Common code: `validation_failed` (422), `unauthenticated` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `rate_limited` (429), `server_error` (500).',
        '',
        '## Test korar niyom (ei page theke)',
        '1. **Register** -> response-er `registrationId` nao. Development-e SMS code server log-e print hoy.',
        '2. **Verify code** call korle browser-e session cookie set hoy.',
        '3. Er por Session lage emon API (jemon `GET /me`) sorasori "Test Request" dile kaj kore.',
      ].join('\n'),
    },
    servers: [{ url: `${origin}/v1`, description: 'Current server' }],
    tags: [
      { name: 'Sign-up', description: '1-3: Registration ar phone OTP' },
      { name: 'Session & password', description: '4-8' },
      { name: 'Opportunities', description: '9-11' },
      { name: 'Homepage data', description: '12-14 (public, cacheable)' },
      { name: 'Company applications', description: '15' },
      { name: 'Company accounts', description: '16-20' },
    ],
    paths: {
      '/auth/register': {
        post: {
          tags: ['Sign-up'],
          operationId: 'v1Register',
          summary: '1. Register (SMS code pathay)',
          description:
            'Investor-er pending registration banay ar 6 digit code SMS kore. `entityName` shudhu `institutional` hole lagbe.\n\nPassword: 8+ character, 1 number, 1 upper-case letter ba symbol. Duto `accepted...` flag `true` hote hobe.',
          requestBody: body(ref('RegisterRequest'), {
            accountType: 'individual',
            fullName: 'Test Investor',
            entityName: null,
            country: 'BD',
            email: 'test.investor@example.com',
            phone: '+8801712345678',
            password: 'Testpass1!',
            acceptedRiskWarning: true,
            acceptedTerms: true,
          }),
          responses: {
            201: ok('Pending registration', ref('Registration'), { registrationId: 'reg_01JDX4K7Q9', phone }),
            ...errors({
              409: [
                ['email_taken', 'An account with this email already exists.', { fields: { email: 'This email is already registered.' } }],
                ['phone_taken', 'An account with this phone number already exists.', { fields: { phone: 'This phone number is already registered.' } }],
              ],
              422: [invalid],
              429: [limited],
            }),
          },
        },
      },
      '/auth/register/{registrationId}/otp/verify': {
        post: {
          tags: ['Sign-up'],
          operationId: 'v1VerifyOtp',
          summary: '2. Code verify + sign in',
          description: 'Thik code hole phone verified, account active, session cookie set. Code 10 minute valid, 5 bar bhul hole lock.',
          parameters: [pathParam('registrationId', 'reg_01JDX4K7Q9')],
          requestBody: body(obj({ code: str({ pattern: '^\\d{6}$' }) }), { code: '715204' }),
          responses: {
            200: sessionResponse('Signed in: GET /me er user object'),
            ...errors({
              400: [['otp_invalid', 'That code is not right.', { attemptsLeft: 4 }]],
              404: [['registration_not_found', 'This registration was not found. Please start again.']],
              409: [['email_taken', 'An account with this email already exists.']],
              410: [['otp_expired', 'That code has expired. Please request a new one.']],
              422: [invalid],
              423: [['otp_locked', 'Too many wrong codes. Please request a new one.', { retryAfterSeconds: 40 }]],
              429: [limited],
            }),
          },
        },
      },
      '/auth/register/{registrationId}/otp/resend': {
        post: {
          tags: ['Sign-up'],
          operationId: 'v1ResendOtp',
          summary: '3. Notun code pathao',
          description: 'Body nai. Purono code batil. 60 second cooldown; proti phone number-e ghonta-y 5 SMS.',
          parameters: [pathParam('registrationId', 'reg_01JDX4K7Q9')],
          responses: {
            200: ok('Notun code pathano hoyeche', obj({ phone: ref('PhoneChallenge') }), { phone }),
            ...errors({
              404: [['registration_not_found', 'This registration was not found. Please start again.']],
              429: [
                ['resend_too_soon', 'Please wait before asking for another code.', { retryAfterSeconds: 42 }],
                limited,
              ],
            }),
          },
        },
      },
      '/auth/login': {
        post: {
          tags: ['Session & password'],
          operationId: 'v1Login',
          summary: '4. Sign in (email + password)',
          description: '`remember: true` -> 30 din; nahole browser bondho porjonto. 10 bar bhul hole account 15 minute lock.',
          requestBody: body(obj({ email: str({ format: 'email' }), password: str(), remember: bool }, ['remember']), {
            email: 'test.investor@example.com',
            password: 'Testpass1!',
            remember: true,
          }),
          responses: {
            200: sessionResponse('Signed in'),
            ...errors({
              401: [['invalid_credentials', 'The email or password is not right.']],
              422: [invalid],
              423: [['account_locked', 'Too many failed attempts. This account is locked for a short while.', { retryAfterSeconds: 900 }]],
              429: [limited],
            }),
          },
        },
      },
      '/auth/logout': {
        post: {
          tags: ['Session & password'],
          operationId: 'v1Logout',
          summary: '5. Sign out',
          security: session,
          responses: { 204: { description: 'Session shesh, cookie clear' }, ...errors({ 401: [noAuth] }) },
        },
      },
      '/me': {
        get: {
          tags: ['Session & password'],
          operationId: 'v1Me',
          summary: '6. Signed-in user',
          description:
            '`kycStatus`: `not_started`, `pending`, `approved`, `rejected`. Shudhu `approved` data room khole. Company user-er `companyId` o ashe.',
          security: session,
          responses: { 200: ok('User', ref('UserResponse'), user), ...errors({ 401: [noAuth] }) },
        },
      },
      '/auth/password/forgot': {
        post: {
          tags: ['Session & password'],
          operationId: 'v1ForgotPassword',
          summary: '7. Password reset email',
          description: 'Email thakuk ba na thakuk **shobsomoy 202**. Reset link 30 minute valid (development-e server log-e).',
          requestBody: body(obj({ email: str({ format: 'email' }) }), { email: 'test.investor@example.com' }),
          responses: { 202: { description: 'Accepted' }, ...errors({ 422: [invalid], 429: [limited] }) },
        },
      },
      '/auth/password/reset': {
        post: {
          tags: ['Session & password'],
          operationId: 'v1ResetPassword',
          summary: '8. Notun password set',
          description: 'Safol hole ei user-er onno shob session shesh.',
          requestBody: body(obj({ token: str(), password: str({ format: 'password' }) }), {
            token: 'token-from-the-email-link',
            password: 'Newpass2!',
          }),
          responses: {
            204: { description: 'Password bodlano hoyeche' },
            ...errors({
              400: [['token_invalid', 'This reset link is not valid. Please request a new one.']],
              410: [['token_expired', 'This reset link has expired. Please request a new one.']],
              422: [['validation_failed', 'Please check the highlighted fields.', { fields: { password: 'Use at least 8 characters.' } }]],
              429: [limited],
            }),
          },
        },
      },
      '/opportunities': {
        get: {
          tags: ['Opportunities'],
          operationId: 'v1ListOpportunities',
          summary: '9. Opportunity list',
          description: '`summary` shob open round-er hisab (shudhu ei page-er na). `closesAt` asol closing time.',
          parameters: [
            queryParam('status', { ...oneOf(['open', 'funded', 'closed']), default: 'open' }, 'Round status'),
            queryParam('sector', { ...oneOf([...SECTORS, 'all']), default: 'all' }, 'Sector'),
            queryParam('risk', { ...oneOf([...RISKS, 'all']), default: 'all' }, 'Risk rating'),
            queryParam('q', str(), 'Name, sector, city, country-te text search'),
            queryParam(
              'sort',
              { ...oneOf(['closing', 'funded', 'minimum', 'newest']), default: 'closing' },
              'closing (age je shesh), funded (beshi %), minimum (kom age), newest',
            ),
            queryParam('limit', int({ minimum: 1, maximum: 100, default: 20 }), 'Page size'),
            queryParam('cursor', str(), 'Ager response-er nextCursor'),
          ],
          responses: {
            200: ok(
              'Summary + page',
              obj({
                summary: obj({ openCount: int(), targetTotalCents: int(), raisedTotalCents: int(), investorCount: int() }),
                data: list(ref('OpportunityCard')),
                nextCursor: nullable(str()),
              }),
              {
                summary: { openCount: 6, targetTotalCents: 1030000000, raisedTotalCents: 607300000, investorCount: 2356 },
                data: [card],
                nextCursor: null,
              },
            ),
            ...errors({ 422: [['validation_failed', 'Please check the highlighted fields.', { fields: { sort: 'Use closing, funded, minimum or newest.' } }]] }),
          },
        },
      },
      '/opportunities/{slug}': {
        get: {
          tags: ['Opportunities'],
          operationId: 'v1GetOpportunity',
          summary: '10. Opportunity detail',
          description: 'Public. `documents`-er title shobai dekhe; `locked: false` shudhu KYC `approved` signed-in user-er jonno.',
          security: [{}, ...session],
          parameters: [pathParam('slug', 'northwind-agritech')],
          responses: {
            200: ok('Detail', ref('OpportunityDetail'), {
              ...card,
              founded: 2019,
              employees: 86,
              overview: 'Northwind operates solar-powered cold rooms at collection points across the Rift Valley...',
              highlights: ['Revenue up 64% year on year, audited', 'Utilisation above 80% at 21 of 24 sites'],
              risks: ['Seasonal revenue concentrated in four harvest months'],
              useOfFunds: [
                { label: 'New cold-storage sites', percent: 62 },
                { label: 'Refrigerated transport', percent: 23 },
                { label: 'Working capital', percent: 15 },
              ],
              financials: [
                { label: 'Revenue (FY24)', value: '$2.1M' },
                { label: 'Gross margin', value: '41%' },
              ],
              quarterlyRevenue: [{ period: '2024-Q1', revenueCents: 34200000, audited: true }],
              diligence: [{ stage: 'document_verification', result: 'passed', completedAt: '2026-10-02T00:00:00Z' }],
              documents: [{ id: 'doc_01JDX6', title: 'Diligence report', type: 'pdf', sizeBytes: 2483021, locked: true }],
            }),
            ...errors({ 404: [notFound] }),
          },
        },
      },
      '/opportunities/{slug}/documents/{documentId}': {
        get: {
          tags: ['Opportunities'],
          operationId: 'v1GetDocumentLink',
          summary: '11. Data room download link',
          description: 'Session + approved KYC. 15 minute-er signed link dey; proti access audit log-e jay.',
          security: session,
          parameters: [pathParam('slug', 'northwind-agritech'), pathParam('documentId', 'doc_01JDX6')],
          responses: {
            200: ok('Short-lived link', obj({ url: str({ format: 'uri' }), expiresAt: dateTime }), {
              url: 'https://files.vestora.example/...?signature=...',
              expiresAt: '2026-11-28T10:15:00Z',
            }),
            ...errors({
              401: [noAuth],
              403: [['kyc_required', 'Complete your identity check to open the data room.']],
              404: [notFound],
            }),
          },
        },
      },
      '/live': {
        get: {
          tags: ['Homepage data'],
          operationId: 'v1Live',
          summary: '12. Live activity panel',
          description:
            '5 second cache. `pointsCents`: shesh 36 ta 5-second interval, purono age, sesh ta cholche. `...Today` Asia/Dhaka midnight-e reset. Commitment-e shudhu city ar $50-e round kora amount.',
          responses: {
            200: ok('Live data', ref('Live'), {
              updatedAt: '2026-11-28T10:04:55Z',
              committedTodayCents: 18435000,
              investorsToday: 37,
              flow: { intervalSeconds: 5, pointsCents: [120000, 95000, 0, 310000, 45000, 250000] },
              nextClosing: { slug: 'tidewater-logistics', name: 'Tidewater Logistics', closesAt: '2026-12-02T12:00:00Z', fundedPercent: 97 },
              events: [
                {
                  id: 'evt_01JDX7',
                  type: 'commitment',
                  at: '2026-11-28T10:04:12Z',
                  investorCity: 'Dhaka',
                  amountCents: 50000,
                  opportunity: { slug: 'northwind-agritech', name: 'Northwind Agritech' },
                },
                {
                  id: 'evt_01JDX6',
                  type: 'milestone',
                  at: '2026-11-28T09:51:40Z',
                  text: 'Tidewater Logistics passed 95% of its target',
                  opportunity: { slug: 'tidewater-logistics', name: 'Tidewater Logistics' },
                },
              ],
            }),
          },
        },
      },
      '/stats': {
        get: {
          tags: ['Homepage data'],
          operationId: 'v1Stats',
          summary: '13. Platform totals',
          description: 'Dine ekbar hisab, 1 ghonta cache.',
          responses: {
            200: ok('Totals', ref('Stats'), {
              asOf: '2026-11-28',
              raisedTotalCents: 4860000000,
              companiesFunded: 74,
              verifiedInvestors: 12400,
              countries: 9,
              medianDaysOpen: 31,
              diligence: {
                periodMonths: 24,
                funnel: [
                  { stage: 'document_verification', title: 'Document verification', count: 1240, duration: '3–5 days' },
                  { stage: 'investment_committee', title: 'Investment committee', count: 74, duration: '1 week' },
                ],
                declineReasons: [{ reason: 'Financials did not reconcile to bank records', percent: 31 }],
              },
            }),
          },
        },
      },
      '/platform': {
        get: {
          tags: ['Homepage data'],
          operationId: 'v1Platform',
          summary: '14. Platform settings',
          description: '1 din cache. Bracket value gulo placeholder: signed partner na thaka porjonto purone na.',
          responses: {
            200: ok('Settings', ref('Platform'), {
              feePercentOfProfit: 2.5,
              currency: 'USD',
              legalName: 'Vestora Capital Ltd.',
              regulator: '[Regulator name]',
              licenceNumber: '[000000]',
              escrowBank: '[Escrow bank]',
              auditor: '[Audit firm]',
              supportEmail: 'support@vestora.example',
              supportHours: 'Sun–Thu, 9:00–18:00',
            }),
          },
        },
      },
      '/companies/applications': {
        post: {
          tags: ['Company applications'],
          operationId: 'v1ApplyCompany',
          summary: '15. Company application',
          description:
            '`website` optional, baki shob required. Bot protection: server-e Turnstile configure thakle `captchaToken` lagbe. Contact-ke confirmation email jay.',
          requestBody: body(ref('CompanyApplicationRequest'), {
            company: {
              name: 'Northwind Agritech Ltd',
              country: 'KE',
              registrationNumber: 'PVT-2019-004512',
              website: 'https://northwind.example',
              sector: 'agriculture',
              annualRevenueBand: '1m_5m',
              raiseBand: '1m_3m',
            },
            contact: { fullName: 'Amina Otieno', jobTitle: 'CEO', email: 'amina@northwind.example', phone: '+254712345678' },
            confirmedAuthorised: true,
            acceptedTerms: true,
          }),
          responses: {
            201: ok('Received', obj({ applicationId: str(), reference: str(), status: oneOf(['received']) }), {
              applicationId: 'app_01JDX8',
              reference: 'APP-2026-0412',
              status: 'received',
            }),
            ...errors({
              409: [['duplicate_application', 'We already received an application for this company.']],
              422: [invalid],
              429: [limited],
            }),
          },
        },
      },
      '/company-invitations/{token}': {
        get: {
          tags: ['Company accounts'],
          operationId: 'v1GetInvitation',
          summary: '16. Invite details',
          parameters: [pathParam('token', 'token-from-the-invite-email')],
          responses: {
            200: ok('Invite', obj({ companyName: str(), email: str({ format: 'email' }), expiresAt: dateTime }), {
              companyName: 'Northwind Agritech Ltd',
              email: 'amina@northwind.example',
              expiresAt: '2026-12-05T10:00:00Z',
            }),
            ...errors({
              404: [['invite_invalid', 'This invitation link is not valid.']],
              409: [['invite_used', 'This invitation has already been used. Please sign in.']],
              410: [['invite_expired', 'This invitation has expired. Ask your analyst for a new one.']],
              429: [limited],
            }),
          },
        },
      },
      '/company-invitations/{token}/accept': {
        post: {
          tags: ['Company accounts'],
          operationId: 'v1AcceptInvitation',
          summary: '17. Invite accept (password + phone)',
          description: 'Response endpoint 1-er moto. Er por endpoint 2 diye phone verify korlei company user sign in.',
          parameters: [pathParam('token', 'token-from-the-invite-email')],
          requestBody: body(obj({ fullName: str(), phone: str(), password: str({ format: 'password' }), acceptedTerms: bool }), {
            fullName: 'Amina Otieno',
            phone: '+254712345678',
            password: 'Testpass1!',
            acceptedTerms: true,
          }),
          responses: {
            201: ok('Pending registration', ref('Registration'), {
              registrationId: 'reg_01JDX4K7Q9',
              phone: { ...phone, masked: '+254 ••• •••678' },
            }),
            ...errors({
              404: [['invite_invalid', 'This invitation link is not valid.']],
              409: [
                ['invite_used', 'This invitation has already been used. Please sign in.'],
                ['email_taken', 'An account with this email already exists.'],
                ['phone_taken', 'An account with this phone number already exists.'],
              ],
              410: [['invite_expired', 'This invitation has expired. Ask your analyst for a new one.']],
              422: [invalid],
              429: [limited],
            }),
          },
        },
      },
      '/company/application': {
        get: {
          tags: ['Company accounts'],
          operationId: 'v1CompanyApplication',
          summary: '18. Review tracker',
          description: '`status`: received, in_review, approved, declined, live, funded. `declined` hole `declineStage` ar `declineReason` ashe.',
          security: session,
          responses: {
            200: ok('Tracker', ref('CompanyApplication'), {
              reference: 'APP-2026-0412',
              status: 'in_review',
              stages: [
                { key: 'application', title: 'Application', state: 'done', note: 'Received 3 Mar' },
                { key: 'documents', title: 'Documents', state: 'done', note: '7 of 7 uploaded' },
                { key: 'diligence', title: 'Diligence', state: 'current', note: 'Financial review in progress' },
                { key: 'committee', title: 'Committee', state: 'next', note: null },
                { key: 'live_round', title: 'Live round', state: 'next', note: null },
                { key: 'funds_released', title: 'Funds released', state: 'next', note: null },
              ],
              analyst: { name: 'Farhan Rahman', email: 'farhan@vestora.example' },
              opportunitySlug: null,
            }),
            ...errors({ 401: [noAuth], 403: [notCompany], 404: [notFound] }),
          },
        },
      },
      '/company/documents': {
        get: {
          tags: ['Company accounts'],
          operationId: 'v1CompanyDocuments',
          summary: '19. Document checklist',
          security: session,
          responses: {
            200: ok('7 ta document', obj({ data: list(ref('CompanyDocument')) }), { data: [documentExample] }),
            ...errors({ 401: [noAuth], 403: [notCompany] }),
          },
        },
        post: {
          tags: ['Company accounts'],
          operationId: 'v1UploadCompanyDocument',
          summary: '19. Document upload',
          description: '`multipart/form-data`: `type` + `file` (PDF, JPG, PNG; max 25 MB). Abar upload korle ager ta replace.',
          security: session,
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: obj({
                  type: oneOf(COMPANY_DOCUMENTS.map((d) => d.type)),
                  file: str({ format: 'binary', contentMediaType: 'application/octet-stream' }),
                }),
              },
            },
          },
          responses: {
            201: ok('Submitted row', ref('CompanyDocument'), { ...documentExample, status: 'submitted', note: null }),
            ...errors({
              401: [noAuth],
              403: [notCompany],
              413: [['file_too_large', 'The file is too large. The limit is 25 MB.']],
              415: [['file_type_not_allowed', 'Only PDF, JPG and PNG files are accepted.']],
              422: [['validation_failed', 'Please check the highlighted fields.', { fields: { type: 'Choose a document type from the checklist.' } }]],
              429: [limited],
            }),
          },
        },
      },
      '/company/round': {
        get: {
          tags: ['Company accounts'],
          operationId: 'v1CompanyRound',
          summary: '20. Live round totals',
          description: 'Publish howar age `404`. Shudhu total, kono individual investor na.',
          security: session,
          responses: {
            200: ok('Round', ref('CompanyRound'), {
              opportunitySlug: 'northwind-agritech',
              targetRaiseCents: 120000000,
              committedCents: 91200000,
              investorCount: 418,
              closesAt: '2026-12-10T12:00:00Z',
              status: 'open',
              fundsArriveAs: 'One transfer at close',
              firstReportDue: '2027-06-30',
            }),
            ...errors({ 401: [noAuth], 403: [notCompany], 404: [notFound] }),
          },
        },
      },
    },
    components: {
      securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: 'vestora_session' } },
      schemas: {
        Error: obj({
          error: obj(
            {
              code: str(),
              message: str(),
              fields: { type: 'object', additionalProperties: { type: 'string' } },
              attemptsLeft: int(),
              retryAfterSeconds: int(),
            },
            ['fields', 'attemptsLeft', 'retryAfterSeconds'],
          ),
        }),
        RegisterRequest: obj(
          {
            accountType: oneOf(['individual', 'institutional']),
            fullName: str(),
            entityName: nullable(str()),
            country: str({ minLength: 2, maxLength: 2 }),
            email: str({ format: 'email' }),
            phone: str({ pattern: '^\\+[1-9]\\d{7,14}$' }),
            password: str({ format: 'password', minLength: 8 }),
            acceptedRiskWarning: { type: 'boolean', const: true },
            acceptedTerms: { type: 'boolean', const: true },
          },
          ['entityName'],
        ),
        PhoneChallenge: obj({ masked: str(), codeLength: int(), expiresAt: dateTime, resendAvailableAt: dateTime }),
        Registration: obj({ registrationId: str(), phone: ref('PhoneChallenge') }),
        UserResponse: obj({
          user: obj(
            {
              id: str(),
              accountType: oneOf(['individual', 'institutional', 'company']),
              fullName: str(),
              entityName: nullable(str()),
              email: str({ format: 'email' }),
              emailVerified: bool,
              phone: str(),
              phoneVerified: bool,
              country: str(),
              kycStatus: oneOf(['not_started', 'pending', 'approved', 'rejected']),
              createdAt: dateTime,
              companyId: str({ description: 'Shudhu company user' }),
            },
            ['companyId'],
          ),
        }),
        OpportunityCard: obj({
          slug: str(),
          name: str(),
          initials: str(),
          logoUrl: nullable(str()),
          sector: oneOf(SECTORS),
          city: str(),
          country: str(),
          summary: str(),
          instrument: oneOf([
            'revenue_share_note',
            'equity',
            'asset_backed_note',
            'project_bond',
            'convertible_note',
            'profit_share',
          ]),
          projectedReturn: obj({ minPercent: num, maxPercent: num }),
          termMonths: int(),
          minInvestmentCents: int(),
          targetRaiseCents: int(),
          raisedCents: int(),
          investorCount: int(),
          risk: oneOf(RISKS),
          status: oneOf(['open', 'funded', 'closed']),
          opensAt: dateTime,
          closesAt: dateTime,
        }),
        OpportunityDetail: {
          allOf: [
            ref('OpportunityCard'),
            obj({
              founded: int(),
              employees: int(),
              overview: str(),
              highlights: list(str()),
              risks: list(str()),
              useOfFunds: list(obj({ label: str(), percent: num })),
              financials: list(obj({ label: str(), value: str() })),
              quarterlyRevenue: list(obj({ period: str(), revenueCents: int(), audited: bool })),
              diligence: list(obj({ stage: str(), result: str(), completedAt: nullable(dateTime) })),
              documents: list(obj({ id: str(), title: str(), type: str(), sizeBytes: int(), locked: bool })),
            }),
          ],
        },
        Live: obj({
          updatedAt: dateTime,
          committedTodayCents: int(),
          investorsToday: int(),
          flow: obj({ intervalSeconds: int(), pointsCents: list(int()) }),
          nextClosing: {
            anyOf: [obj({ slug: str(), name: str(), closesAt: dateTime, fundedPercent: int() }), { type: 'null' }],
          },
          events: list(
            obj(
              {
                id: str(),
                type: oneOf(['commitment', 'milestone', 'update']),
                at: dateTime,
                investorCity: str({ description: 'commitment only' }),
                amountCents: int({ description: 'commitment only' }),
                text: str({ description: 'milestone / update' }),
                opportunity: obj({ slug: str(), name: str() }),
              },
              ['investorCity', 'amountCents', 'text'],
            ),
          ),
        }),
        Stats: obj({
          asOf: str({ format: 'date' }),
          raisedTotalCents: int(),
          companiesFunded: int(),
          verifiedInvestors: int(),
          countries: int(),
          medianDaysOpen: int(),
          diligence: obj({
            periodMonths: int(),
            funnel: list(obj({ stage: str(), title: str(), count: int(), duration: str() })),
            declineReasons: list(obj({ reason: str(), percent: int() })),
          }),
        }),
        Platform: obj({
          feePercentOfProfit: num,
          currency: str(),
          legalName: str(),
          regulator: str(),
          licenceNumber: str(),
          escrowBank: str(),
          auditor: str(),
          supportEmail: str({ format: 'email' }),
          supportHours: str(),
        }),
        CompanyApplicationRequest: obj(
          {
            company: obj(
              {
                name: str(),
                country: str(),
                registrationNumber: str(),
                website: str({ format: 'uri' }),
                sector: oneOf(SECTORS),
                annualRevenueBand: oneOf(REVENUE_BANDS),
                raiseBand: oneOf(RAISE_BANDS),
              },
              ['website'],
            ),
            contact: obj({ fullName: str(), jobTitle: str(), email: str({ format: 'email' }), phone: str() }),
            confirmedAuthorised: { type: 'boolean', const: true },
            acceptedTerms: { type: 'boolean', const: true },
            captchaToken: str(),
          },
          ['captchaToken'],
        ),
        CompanyApplication: obj(
          {
            reference: str(),
            status: oneOf(['received', 'in_review', 'approved', 'declined', 'live', 'funded']),
            stages: list(obj({ key: str(), title: str(), state: oneOf(['done', 'current', 'next']), note: nullable(str()) })),
            analyst: { anyOf: [obj({ name: str(), email: str() }), { type: 'null' }] },
            opportunitySlug: nullable(str()),
            declineStage: str(),
            declineReason: str(),
          },
          ['declineStage', 'declineReason'],
        ),
        CompanyDocument: obj({
          type: oneOf(COMPANY_DOCUMENTS.map((d) => d.type)),
          title: str(),
          status: oneOf(['missing', 'submitted', 'accepted', 'needs_changes']),
          uploadedAt: nullable(dateTime),
          note: nullable(str()),
        }),
        CompanyRound: obj({
          opportunitySlug: str(),
          targetRaiseCents: int(),
          committedCents: int(),
          investorCount: int(),
          closesAt: dateTime,
          status: oneOf(['open', 'funded', 'closed']),
          fundsArriveAs: str(),
          firstReportDue: nullable(str({ format: 'date' })),
        }),
      },
    },
  };
}
