/**
 * OpenAPI 3.1 spec. Notun endpoint banale ekhane `paths` e add korlei Scalar UI (/docs) te dekha jabe.
 */

import { moneyPaths, moneySchemas, moneyTags } from './openapi.money';
import { productPaths, productSchemas, productTags } from './openapi.products';
import { investorPaths, investorTags } from './openapi.investor';
import { marketPaths, marketTags } from './openapi.market';

/* ------------------------------- helpers ------------------------------- */

const json = (schema: unknown, example?: unknown) => ({
  'application/json': { schema, ...(example !== undefined ? { example } : {}) },
});
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const err = (description: string, code: string, message: string) => ({
  description,
  content: json(ref('Error'), { error: { code, message } }),
});
const body = (schema: unknown, example: unknown) => ({ required: true, content: json(schema, example) });
const bearer = [{ bearerAuth: [] }];

const check = (description: string, extra: Record<string, unknown> = {}) => ({
  type: 'object',
  description,
  required: ['ok'],
  properties: {
    ok: { type: 'boolean', description: 'Check pass korse kina' },
    ms: { type: 'integer', description: 'Response time (milliseconds)', examples: [42] },
    error: { type: 'string', description: 'Fail hole karon' },
    ...extra,
  },
});

const sampleUser = {
  id: '3f1c2b9e-6d41-4f0a-9d0b-5a3f0f6c1a11',
  publicId: '4829175036',
  username: 'rahim_uddin',
  mobile: '+8801712345678',
  role: 'USER',
  status: 'ACTIVE',
  createdAt: '2026-11-12T10:00:00.000Z',
  kycStatus: 'not_started',
  twoFactorEnabled: false,
  accountStatus: 'active',
  platformNotice: null,
  actingAs: null,
};

const sampleSession = {
  tokenType: 'Bearer',
  accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  expiresIn: 900,
  refreshToken: 'q3Vn0k...long-random-string',
  user: sampleUser,
};

/* --------------------------------- spec --------------------------------- */

export function buildOpenApi(serverUrl: string) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Backend API',
      version: '1.0.0',
      description: [
        'Express + Prisma + Supabase backend.',
        '',
        '## Roles',
        '| Role | Kivabe banay | Kaj |',
        '|---|---|---|',
        '| `USER` | Public register | Normal user |',
        '| `COMPANY` | Public register (`role: "COMPANY"`) | Company account |',
        '| `MODERATOR` | Shudhu ADMIN banay (`POST /api/legacy/admin/staff`) | User list dekhte pare |',
        '| `ADMIN` | Prothom admin: `npm run admin:create`, pore ADMIN banay | Shob kichu, staff banano, suspend |',
        '',
        '## Registration flow',
        '1. `POST /api/auth/register` -> user toiri hoy (`PENDING_OTP`), **ID backend generate kore**, OTP jay',
        '2. `POST /api/auth/otp/verify` -> OTP thik hole account `ACTIVE` ar **sathe sathe login** (token pabe)',
        '3. Pore `POST /api/auth/login` (username + password)',
        '',
        '> Development mode-e OTP response-e `devOtp` field-e ashe (onno shomoy `null`) ar server log-eo print hoy. Production-e SMS provider lagbe.',
        '',
        '## Investor website (public page)',
        '`/api/opportunities`, `/api/opportunities/{slug}`, `/api/opportunities/{slug}/documents/{id}` (Bearer + approved KYC), `/api/live`, `/api/stats`, `/api/platform`, `POST /api/companies/applications`. ' +
          'Shape upor-er selector-er **Vestora API v1** document-er moto (cookie-r bodole Bearer token). Spec: `docs/backend-docs/10-auth-public.md` (website repo).',
        '',
        '## Errors',
        '`{ error: { code, message, details?, fields?, retryAfterSeconds?, attemptsLeft? } }`. Validation: `422 VALIDATION_FAILED`, `details` = `{ field: [message] }`.',
        '',
        '## Authentication',
        'Login-er por `accessToken` ta **Authorization** header-e dao: `Bearer <accessToken>`. Scalar-e **Authentication** section-e token boshaile "Test Request" shob protected API-te kaj korbe.',
        '',
        'Access token **15 minute**. Shesh hole `POST /api/auth/refresh` diye notun token nao (refresh token ekbar-i use kora jay, protibar notun ekta pabe).',
      ].join('\n'),
    },
    servers: [{ url: serverUrl, description: 'Current server' }],
    tags: [
      { name: 'Health', description: 'Service ar dependency status check' },
      { name: 'Auth', description: 'Register, OTP, login, token' },
      { name: 'Profile', description: 'Login kora user-er nijer data' },
      { name: 'Admin', description: 'ADMIN / MODERATOR-er jonno' },
      ...moneyTags,
      ...productTags,
      ...investorTags,
      ...marketTags,
    ],
    paths: {
      ...investorPaths,
      ...marketPaths,

      /* ------------------------------- Health ------------------------------- */
      '/live': {
        get: {
          tags: ['Health'],
          operationId: 'getLiveness',
          summary: 'Liveness probe',
          description: 'Process cholche kina. Database ba external service chhuye na, tai khub fast.',
          responses: { '200': { description: 'Server alive', content: json(ref('Liveness'), { status: 'alive' }) } },
        },
      },
      '/health': {
        get: {
          tags: ['Health'],
          operationId: 'getHealth',
          summary: 'Full health check',
          description:
            'Server, Supabase API, Postgres database, cache ar socket, protita-r status ar response time return kore. Kono ekta fail korle `503` dey.',
          responses: {
            '200': {
              description: 'Sob service healthy',
              content: json(ref('Health'), {
                status: 'ok',
                env: 'development',
                uptimeSec: 128,
                memoryMB: 109,
                checks: {
                  server: { ok: true },
                  supabaseApi: { ok: true, ms: 350 },
                  database: { ok: true, ms: 48 },
                  cache: { mode: 'memory', ok: true, ms: 0 },
                  socket: { ok: true, clients: 0 },
                },
              }),
            },
            '503': { description: 'Kono dependency fail korse (degraded)', content: json(ref('Health')) },
          },
        },
      },

      /* -------------------------------- Auth -------------------------------- */
      '/api/auth/register': {
        post: {
          tags: ['Auth'],
          operationId: 'register',
          summary: 'Register (Step 1)',
          description:
            'Notun account banay (`PENDING_OTP`). **ID (`publicId`) backend nije generate kore.** Mobile-e OTP pathay.\n\n' +
            '- `role`: `USER` (default) ba `COMPANY`. MODERATOR/ADMIN ekhane banano jay na.\n' +
            '- Username: 3-30 char, letter/number/`_`/`.` (lowercase hoye save hoy)\n' +
            '- Password: min 8 char, letter + number\n' +
            '- Mobile: `01712345678`, `8801712345678` ba `+8801712345678`\n' +
            '- OTP verify na kora purono registration same username/mobile-e abar register korle replace hoy.',
          requestBody: body(ref('RegisterRequest'), {
            username: 'rahim_uddin',
            password: 'MyPass1234',
            confirmPassword: 'MyPass1234',
            mobile: '01712345678',
            role: 'USER',
          }),
          responses: {
            '201': {
              description: 'Account toiri, OTP pathano hoyeche',
              content: json(ref('RegisterResponse'), {
                publicId: '4829175036',
                username: 'rahim_uddin',
                role: 'USER',
                mobile: '+880*******678',
                otpExpiresInSec: 300,
                resendAfterSec: 60,
                devOtp: '482913',
              }),
            },
            '422': err('Validation error (password mismatch, bhul mobile etc.)', 'VALIDATION_FAILED', 'Please check the highlighted fields.'),
            '409': err('Username ba mobile already ache (USERNAME_TAKEN, MOBILE_TAKEN)', 'USERNAME_TAKEN', 'That username is taken. Try another one.'),
            '429': err('Beshi request (per IP 10/ghonta, per number 5/ghonta)', 'RATE_LIMITED', 'Too many sign-ups. Try again later.'),
          },
        },
      },
      '/api/auth/otp/verify': {
        post: {
          tags: ['Auth'],
          operationId: 'verifyOtp',
          summary: 'OTP verify (Step 2)',
          description:
            'OTP thik hole account `ACTIVE` hoy ar **auto-login** hoy (token return kore), tai user sorasori website-e dhukte pare.\n\n' +
            'OTP 5 minute valid, max 5 bar bhul kora jay.',
          requestBody: body(ref('OtpVerifyRequest'), { mobile: '01712345678', code: '482913' }),
          responses: {
            '200': { description: 'Verified + logged in', content: json(ref('Session'), sampleSession) },
            '404': err('Ei number-e pending registration nai', 'REGISTRATION_NOT_FOUND', 'This sign-up has expired. Start again from the registration form.'),
            '422': err('Code bhul (INVALID_OTP, `attemptsLeft` shoho) ba meyad shesh (OTP_EXPIRED)', 'INVALID_OTP', "That code isn't right. Check the text message and try again."),
            '429': err('5 bar bhul, ba beshi request (`retryAfterSeconds` shoho)', 'RATE_LIMITED', 'Too many wrong codes. Ask for a new one.'),
          },
        },
      },
      '/api/auth/otp/resend': {
        post: {
          tags: ['Auth'],
          operationId: 'resendOtp',
          summary: 'OTP abar pathao',
          description: 'Cooldown **60 second**, ghonta-y max **5** ta. Account ache kina ta response theke bojha jay na (security).',
          requestBody: body(ref('OtpResendRequest'), { mobile: '01712345678' }),
          responses: {
            '200': {
              description: 'Request accepted',
              content: json(ref('MessageResponse'), {
                message: 'If the number is waiting for verification, a new code has been sent.',
                otpExpiresInSec: 300,
                resendAfterSec: 60,
                devOtp: '115820',
              }),
            },
            '429': err('Cooldown / ghonta-r limit (`retryAfterSeconds` shoho)', 'RATE_LIMITED', 'Wait 42 seconds before asking for another code.'),
          },
        },
      },
      '/api/auth/login': {
        post: {
          tags: ['Auth'],
          operationId: 'login',
          summary: 'Login (username ba mobile + password)',
          description:
            'Shob role (USER, COMPANY, MODERATOR, ADMIN) ek-i endpoint diye login kore. Response-e `user.role` dekhe frontend nijer dashboard-e pathabe.\n\n' +
            '**`role` field (optional):** kon portal theke login korche. Jemon admin panel `role: "ADMIN"` pathale, USER-er credentials thik hole-o login hobe na ' +
            '(same `INVALID_CREDENTIALS` error, role leak hoy na).\n\n' +
            '**`identifier`:** username ba mobile number (`01712345678`, `+8801712345678`). Purono `username` field-o chole, tate-o mobile deya jay.\n\n' +
            'Rate limit: ek IP + username/mobile-e **10 bar/minute**.',
          requestBody: body(ref('LoginRequest'), { identifier: '01712345678', password: 'MyPass1234', role: 'USER' }),
          responses: {
            '200': { description: 'Login successful', content: json(ref('Session'), sampleSession) },
            '401': err('Username/mobile, password (ba role) bhul', 'INVALID_CREDENTIALS', "Those sign-in details don't match."),
            '403': err('Mobile verify hoy nai (OTP_REQUIRED) / ACCOUNT_SUSPENDED', 'OTP_REQUIRED', 'Confirm your phone number first.'),
            '429': err('Beshi login attempt', 'RATE_LIMITED', 'Too many sign-in attempts. Try again in a minute.'),
          },
        },
      },
      '/api/auth/refresh': {
        post: {
          tags: ['Auth'],
          operationId: 'refreshToken',
          summary: 'Notun access token nao',
          description:
            'Refresh token diye notun `accessToken` + notun `refreshToken` pabe. **Purono refresh token bonti hoye jay (rotation).** ' +
            'Bonti token abar use korle sob session bondho hoye jay (chori thekate).',
          requestBody: body(ref('RefreshRequest'), { refreshToken: 'q3Vn0k...long-random-string' }),
          responses: {
            '200': { description: 'New token pair', content: json(ref('Session'), sampleSession) },
            '401': err('Token invalid/expired (REFRESH_INVALID) ba abar use (REFRESH_REUSED)', 'REFRESH_INVALID', 'Your session has ended. Please sign in again.'),
          },
        },
      },
      '/api/auth/logout': {
        post: {
          tags: ['Auth'],
          operationId: 'logout',
          summary: 'Logout',
          description: 'Refresh token bondho kore. Access token max 15 minute-er moddhe nijei expire hoy.',
          requestBody: body(ref('RefreshRequest'), { refreshToken: 'q3Vn0k...long-random-string' }),
          responses: { '204': { description: 'Logged out' } },
        },
      },

      /* ------------------------------- Profile ------------------------------- */
      '/api/me': {
        get: {
          tags: ['Profile'],
          operationId: 'getMe',
          summary: 'Amar profile',
          description: 'Login kora user-er nijer data. Shob role-er jonno.',
          security: bearer,
          responses: {
            '200': { description: 'Current user', content: json(ref('Me'), { ...sampleUser, mobileVerifiedAt: '2026-11-12T10:02:00.000Z', lastLoginAt: '2026-11-12T10:02:00.000Z' }) },
            '401': err('Token nai/invalid', 'UNAUTHORIZED', 'Please sign in to continue.'),
            '403': err('Account suspended', 'ACCOUNT_SUSPENDED', 'This account is suspended. Please contact support.'),
          },
        },
      },

      /* -------------------------------- Admin -------------------------------- */
      '/api/legacy/admin/users': {
        get: {
          tags: ['Admin'],
          operationId: 'adminListUsers',
          summary: 'User list (ADMIN, MODERATOR)',
          description: 'Role/status/search diye filter kora jay. Cursor pagination: response-er `nextCursor` porer request-e `cursor` hishebe dao.',
          security: bearer,
          parameters: [
            { name: 'role', in: 'query', schema: { $ref: '#/components/schemas/Role' } },
            { name: 'status', in: 'query', schema: { $ref: '#/components/schemas/UserStatus' } },
            { name: 'q', in: 'query', description: 'Username (part) ba publicId', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
            { name: 'cursor', in: 'query', schema: { type: 'string' } },
          ],
          responses: {
            '200': { description: 'User list', content: json(ref('UserList'), { items: [sampleUser], nextCursor: null }) },
            '401': err('Login lage', 'UNAUTHORIZED', 'Missing bearer token'),
            '403': err('Role-er permission nai', 'FORBIDDEN', 'You do not have permission to do this'),
          },
        },
      },
      '/api/legacy/admin/stats': {
        get: {
          tags: ['Admin'],
          operationId: 'adminStats',
          summary: 'Dashboard stats (ADMIN, MODERATOR)',
          description: 'Total user, role onujayi ar status onujayi count. 15 second cache kora.',
          security: bearer,
          responses: {
            '200': {
              description: 'Counts',
              content: json(ref('Stats'), {
                total: 26,
                byRole: { USER: 15, COMPANY: 8, MODERATOR: 2, ADMIN: 1 },
                byStatus: { PENDING_OTP: 3, ACTIVE: 20, SUSPENDED: 3 },
              }),
            },
            '403': err('Permission nai', 'FORBIDDEN', 'You do not have permission to do this'),
          },
        },
      },
      '/api/legacy/admin/staff': {
        post: {
          tags: ['Admin'],
          operationId: 'adminCreateStaff',
          summary: 'Moderator / Admin account banao (shudhu ADMIN)',
          description: 'Staff-er OTP verify lage na, sathe sathe `ACTIVE`. Staff `POST /api/auth/login` diye login kore.',
          security: bearer,
          requestBody: body(ref('StaffRequest'), { username: 'mod_karim', password: 'ModPass1234', mobile: '01811111111', role: 'MODERATOR' }),
          responses: {
            '201': { description: 'Created', content: json(ref('User'), { ...sampleUser, username: 'mod_karim', role: 'MODERATOR' }) },
            '403': err('Shudhu ADMIN', 'FORBIDDEN', 'You do not have permission to do this'),
            '409': err('Already ache', 'USERNAME_TAKEN', 'Username or mobile already in use'),
          },
        },
      },
      '/api/legacy/admin/users/{id}/status': {
        patch: {
          tags: ['Admin'],
          operationId: 'adminSetUserStatus',
          summary: 'User suspend / re-activate (shudhu ADMIN)',
          description:
            'Suspend korle user-er **sob login session shathe shathe bondho** hoy. Nijeke ba onno ADMIN-ke suspend kora jay na.',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, description: 'User `id` (UUID, publicId na)', schema: { type: 'string' } }],
          requestBody: body({ type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['ACTIVE', 'SUSPENDED'] } } }, { status: 'SUSPENDED' }),
          responses: {
            '200': { description: 'Updated', content: json(ref('User'), { ...sampleUser, status: 'SUSPENDED' }) },
            '403': err('Permission nai', 'FORBIDDEN', 'Admin account cannot be suspended'),
            '404': err('User nai', 'NOT_FOUND', 'User not found'),
          },
        },
      },
      '/api/legacy/admin/users/{id}': {
        get: {
          tags: ['Admin'],
          operationId: 'adminGetUserDetails',
          summary: 'User full details (ADMIN, MODERATOR)',
          description: 'User profile, wallet balance, company details (thakle), deposit/withdraw/investment statistics ar latest 10 ledger transactions return kore.',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, description: 'User `id` (UUID)', schema: { type: 'string' } }],
          responses: {
            '200': { description: 'User full details' },
            '403': err('Permission nai', 'FORBIDDEN', 'You do not have permission to do this'),
            '404': err('User nai', 'NOT_FOUND', 'User not found'),
          },
        },
        patch: {
          tags: ['Admin'],
          operationId: 'adminUpdateUserDetails',
          summary: 'User profile / company info edit (shudhu ADMIN)',
          description: 'Username, mobile, role, mobileVerified, status ba company details edit kora jay. Username/mobile/role/status change hole purono login sessions revoke hoy.',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, description: 'User `id` (UUID)', schema: { type: 'string' } }],
          requestBody: body(
            {
              type: 'object',
              properties: {
                username: { type: 'string', example: 'rahim_new' },
                mobile: { type: 'string', example: '01799999999' },
                role: { type: 'string', enum: ['USER', 'COMPANY', 'MODERATOR', 'ADMIN'] },
                status: { type: 'string', enum: ['ACTIVE', 'SUSPENDED'] },
                mobileVerified: { type: 'boolean', example: true },
                companyName: { type: 'string', example: 'Rahim Agro Ltd' },
                registrationNo: { type: 'string', example: 'REG-12345' },
                companyAddress: { type: 'string', example: 'Gulshan 2, Dhaka' },
                companyPhone: { type: 'string', example: '01711111111' },
                companyDescription: { type: 'string', example: 'Agro export & dairy' },
              },
            },
            { username: 'rahim_new', mobileVerified: true }
          ),
          responses: {
            '200': { description: 'Updated user & company profile' },
            '400': err('Invalid input / self-demote', 'INVALID', 'You cannot change your own ADMIN role'),
            '403': err('Permission nai', 'FORBIDDEN', 'You do not have permission to do this'),
            '404': err('User nai', 'NOT_FOUND', 'User not found'),
            '409': err('Username/mobile already ache', 'USERNAME_TAKEN', 'Username already in use'),
          },
        },
      },
      '/api/legacy/admin/users/{id}/reset-password': {
        post: {
          tags: ['Admin'],
          operationId: 'adminResetUserPassword',
          summary: 'User password reset (shudhu ADMIN)',
          description: 'User password vule gele admin notun password set kore dite pare, ba empty pathale auto-generated temporary password set hobe. User-er shob active session revoked hobe.',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, description: 'User `id` (UUID)', schema: { type: 'string' } }],
          requestBody: {
            required: false,
            content: json(
              {
                type: 'object',
                properties: {
                  newPassword: { type: 'string', minLength: 8, example: 'NewPass1234' },
                },
              },
              { newPassword: 'NewPass1234' }
            ),
          },
          responses: {
            '200': {
              description: 'Password reset successful',
              content: json({
                type: 'object',
                properties: {
                  success: { type: 'boolean' },
                  message: { type: 'string' },
                  username: { type: 'string' },
                  newPassword: { type: 'string' },
                },
              }, { success: true, message: 'Password reset successfully. The user must log in again with the new password.', username: 'rahim', newPassword: 'Reset@482910' }),
            },
            '403': err('Permission nai', 'FORBIDDEN', 'You do not have permission to do this'),
            '404': err('User nai', 'NOT_FOUND', 'User not found'),
          },
        },
      },
      '/api/legacy/admin/users/{id}/adjust-balance': {
        post: {
          tags: ['Admin'],
          operationId: 'adminAdjustUserBalance',
          summary: 'User wallet balance adjust / update (shudhu ADMIN)',
          description: 'User report/problem solve korar jonno wallet available balance CREDIT (jog), DEBIT (kata) ba SET (direct balance set) kora jay. Double-entry ledger entry create hobe.',
          security: bearer,
          parameters: [{ name: 'id', in: 'path', required: true, description: 'User `id` (UUID)', schema: { type: 'string' } }],
          requestBody: body(
            {
              type: 'object',
              required: ['action', 'amount', 'reason'],
              properties: {
                action: { type: 'string', enum: ['CREDIT', 'DEBIT', 'SET'], description: 'CREDIT (jog), DEBIT (kata), SET (fixed)' },
                amount: { type: 'number', minimum: 0, description: 'Amount in Taka (2 decimal max)' },
                reason: { type: 'string', minLength: 3, description: 'Adjustment reason for audit log' },
              },
            },
            { action: 'CREDIT', amount: 500, reason: 'Manual dispute compensation refund' }
          ),
          responses: {
            '200': {
              description: 'Balance adjusted successfully',
              content: json({
                type: 'object',
                properties: {
                  success: { type: 'boolean' },
                  message: { type: 'string' },
                  wallet: ref('WalletSummary'),
                },
              }),
            },
            '400': err('Insufficient funds / invalid amount', 'INSUFFICIENT_FUNDS', 'Insufficient balance'),
            '403': err('Permission nai', 'FORBIDDEN', 'You do not have permission to do this'),
            '404': err('User nai', 'NOT_FOUND', 'User not found'),
          },
        },
      },
      ...moneyPaths,
      ...productPaths,
    },
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Login/OTP verify-er `accessToken`' },
      },
      schemas: {
        ...moneySchemas,
        ...productSchemas,
        Error: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string', description: 'Machine-readable code (frontend eta dekhe decision nibe)' },
                message: { type: 'string' },
                details: { type: 'object', description: 'Validation error-e field-wise message list' },
                fields: { type: 'object', description: 'Public site route-e field-wise ekta message' },
                retryAfterSeconds: { type: 'integer' },
                attemptsLeft: { type: 'integer' },
              },
            },
          },
        },
        Role: { type: 'string', enum: ['USER', 'COMPANY', 'MODERATOR', 'ADMIN'] },
        UserStatus: { type: 'string', enum: ['PENDING_OTP', 'ACTIVE', 'SUSPENDED'] },
        User: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Internal UUID' },
            publicId: { type: 'string', description: 'Backend generate kora 10 digit ID (user-ke dekhano hoy)' },
            username: { type: 'string' },
            mobile: { type: 'string' },
            role: ref('Role'),
            status: ref('UserStatus'),
            createdAt: { type: 'string', format: 'date-time' },
            kycStatus: { type: 'string', enum: ['not_started', 'pending', 'approved', 'rejected'] },
            twoFactorEnabled: { type: 'boolean' },
            accountStatus: { type: 'string', enum: ['active', 'frozen'] },
            platformNotice: { type: ['string', 'null'] },
            actingAs: { type: ['object', 'null'] },
          },
        },
        Me: {
          allOf: [
            ref('User'),
            {
              type: 'object',
              properties: {
                mobileVerifiedAt: { type: ['string', 'null'], format: 'date-time' },
                lastLoginAt: { type: ['string', 'null'], format: 'date-time' },
              },
            },
          ],
        },
        Stats: {
          type: 'object',
          properties: {
            total: { type: 'integer' },
            byRole: { type: 'object', additionalProperties: { type: 'integer' } },
            byStatus: { type: 'object', additionalProperties: { type: 'integer' } },
          },
        },
        UserList: {
          type: 'object',
          properties: {
            items: { type: 'array', items: ref('User') },
            nextCursor: { type: ['string', 'null'] },
          },
        },
        RegisterRequest: {
          type: 'object',
          required: ['username', 'password', 'confirmPassword', 'mobile'],
          properties: {
            username: { type: 'string', minLength: 3, maxLength: 30 },
            password: { type: 'string', minLength: 8, format: 'password' },
            confirmPassword: { type: 'string', format: 'password' },
            mobile: { type: 'string' },
            role: { type: 'string', enum: ['USER', 'COMPANY'], default: 'USER' },
          },
        },
        RegisterResponse: {
          type: 'object',
          properties: {
            publicId: { type: 'string' },
            username: { type: 'string' },
            role: ref('Role'),
            mobile: { type: 'string', description: 'Masked' },
            otpExpiresInSec: { type: 'integer' },
            resendAfterSec: { type: 'integer' },
            devOtp: { type: ['string', 'null'], description: 'SHUDHU development e code; onno shomoy null.' },
          },
        },
        OtpVerifyRequest: {
          type: 'object',
          required: ['mobile', 'code'],
          properties: { mobile: { type: 'string' }, code: { type: 'string', pattern: '^\\d{6}$' } },
        },
        OtpResendRequest: { type: 'object', required: ['mobile'], properties: { mobile: { type: 'string' } } },
        MessageResponse: {
          type: 'object',
          properties: {
            message: { type: 'string' },
            otpExpiresInSec: { type: 'integer' },
            resendAfterSec: { type: 'integer' },
            devOtp: { type: ['string', 'null'] },
          },
        },
        LoginRequest: {
          type: 'object',
          required: ['password'],
          properties: {
            identifier: { type: 'string', description: 'Username ba mobile number. identifier ba username, ekta lagbe.' },
            username: { type: 'string', description: 'Purono naam; username ba mobile duto-i chole.' },
            password: { type: 'string', format: 'password' },
            role: { ...ref('Role'), description: 'Optional: portal-er role. Na mille credentials bhul dhora hoy.' },
          },
        },
        RefreshRequest: { type: 'object', required: ['refreshToken'], properties: { refreshToken: { type: 'string' } } },
        Session: {
          type: 'object',
          properties: {
            tokenType: { type: 'string', enum: ['Bearer'] },
            accessToken: { type: 'string', description: 'Authorization header-e dao (15 min)' },
            expiresIn: { type: 'integer', description: 'accessToken koto second valid' },
            refreshToken: { type: 'string', description: 'Safe jaygay rakho. Ekbar use kora jay.' },
            user: ref('User'),
          },
        },
        StaffRequest: {
          type: 'object',
          required: ['username', 'password', 'mobile', 'role'],
          properties: {
            username: { type: 'string' },
            password: { type: 'string', format: 'password' },
            mobile: { type: 'string' },
            role: { type: 'string', enum: ['MODERATOR', 'ADMIN'] },
          },
        },
        Liveness: {
          type: 'object',
          required: ['status'],
          properties: { status: { type: 'string', enum: ['alive'] } },
        },
        Health: {
          type: 'object',
          required: ['status', 'checks'],
          properties: {
            status: { type: 'string', enum: ['ok', 'degraded'], description: 'Overall status' },
            env: { type: 'string', enum: ['development', 'production', 'test'] },
            uptimeSec: { type: 'integer', description: 'Server koto second dhore cholche' },
            memoryMB: { type: 'integer', description: 'Process memory (RSS) MB te' },
            checks: {
              type: 'object',
              required: ['server', 'supabaseApi', 'database', 'cache', 'socket'],
              properties: {
                server: check('API server'),
                supabaseApi: check('Supabase Auth/API reachability'),
                database: check('Postgres (Prisma) query: SELECT 1'),
                cache: check('Cache layer', {
                  mode: { type: 'string', enum: ['memory', 'redis'], description: 'Cache backend' },
                }),
                socket: check('Socket.IO realtime server', {
                  clients: { type: 'integer', description: 'Ekhon koyjon connected' },
                }),
              },
            },
          },
        },
      },
    },
  };
}
