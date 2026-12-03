/** Admin + company app (admin docs 00-04, A1-A124). Chhoto row; field-er shesh kotha docs/admin/backend-docs. */
import type { Row } from './openapi.market';

type Where = 'path' | 'query' | 'header';
const stepUp: [string, Where] = ['Step-Up-Token', 'header'];
const reason = { reason: 'Checked.' };

const AUTH = 'Staff: sign-in';
const ADMIN = 'Admin app';
const COMPANY = 'Company app (admin hole Act-As-Company)';

function r(method: Row[0], path: string, summary: string, body?: unknown, extra: [string, Where][] = []): Row {
  const params = [...[...path.matchAll(/\{(\w+)\}/g)].map((m): [string, Where] => [m[1]!, 'path']), ...extra];
  return [method, path, summary, '', { body, ...(params.length ? { params } : {}) }];
}
const open = (row: Row): Row => [row[0], row[1], row[2], row[3], { ...row[4], public: true }];
const c = (method: Row[0], path: string, summary: string, body?: unknown) =>
  r(method, `/api/company${path}`, summary, body, [['Act-As-Company', 'header']]);
const a = (method: Row[0], path: string, summary: string, body?: unknown, extra: [string, Where][] = []) =>
  r(method, `/api/admin${path}`, summary, body, extra);

const auth: Row[] = [
  open(r('post', '/api/auth/act-as/exchange', 'A81. Investor API: act-as link', { token: 'ast_…' })),
  open(r('post', '/api/staff/auth/login', 'A1. Password', { portal: 'admin', email: 'arif@example.com', password: '…' })),
  open(r('post', '/api/staff/auth/2fa', 'A2. Authenticator code', { challengeToken: '…', code: '123456' })),
  open(r('post', '/api/staff/auth/refresh', 'A3', { refreshToken: '…' })),
  r('post', '/api/staff/auth/logout', 'A4'),
  r('get', '/api/staff/me', 'A5'),
  r('post', '/api/staff/auth/step-up', 'A6', { code: '123456' }),
  open(r('get', '/api/staff/invites/{token}', 'A7')),
  open(r('post', '/api/staff/invites/{token}/accept', 'A8', { password: '…' })),
  open(r('post', '/api/staff/auth/password-reset', 'A9', { portal: 'admin', email: 'arif@example.com' })),
  open(r('post', '/api/staff/auth/password-reset/confirm', 'A9', { token: '…', password: '…', code: '123456' })),
];

const admin: Row[] = [
  a('get', '/admins', 'A10'),
  a('post', '/admins/invites', 'A11 (step-up)', { email: 'rina@example.com', name: 'Rina' }, [stepUp]),
  a('patch', '/admins/{id}', 'A12 (step-up)', { status: 'suspended', ...reason }, [stepUp]),
  a('post', '/admins/{id}/reset-2fa', 'A13 (step-up)', reason, [stepUp]),
  a('get', '/audit-log', 'A14 (?format=csv)'),
  a('get', '/applications', 'A16'),
  a('get', '/applications/{id}', 'A17'),
  a('post', '/applications/{id}/approve', 'A18', { ownerEmail: 'nadia@example.com', ownerName: 'Nadia' }),
  a('post', '/applications/{id}/request-info', 'A19', { message: 'Please send your website.' }),
  a('post', '/applications/{id}/reject', 'A20', reason),
  a('post', '/applications/{id}/mark-duplicate', 'A21', { duplicateOfId: '…' }),
  a('get', '/companies', 'A22'),
  a('post', '/companies', 'A23', { name: 'Dhaka Tea Co', category: 'food_and_drink', ownerEmail: 'o@example.com', ownerName: 'Owner' }),
  a('get', '/companies/{id}', 'A24'),
  a('patch', '/companies/{id}', 'A25', { verified: true }),
  a('post', '/companies/{id}/suspend', 'A26', reason),
  a('post', '/companies/{id}/reactivate', 'A26', reason),
  a('post', '/companies/{id}/owner', 'A27', { email: 'new@example.com', name: 'New', ...reason }),
  a('get', '/products', 'A39'),
  a('post', '/products/{id}/approve', 'A40', {}),
  a('post', '/products/{id}/request-changes', 'A41', { comments: [{ field: 'description', message: 'Say more.' }] }),
  a('get', '/requests', 'A46'),
  a('get', '/requests/{id}', 'Request + settlement'),
  a('get', '/requests/{id}/preview', 'A56. Correction preview'),
  a('post', '/requests/{id}/approve', 'A47 (change_terms, close, correction: step-up)', {}, [stepUp]),
  a('post', '/requests/{id}/reject', 'A48', reason),
  a('post', '/products/{id}/unit-value-formula/preview', 'A58', { type: 'revenue_based', interval: '1h' }),
  a('put', '/products/{id}/unit-value-formula', 'A59 (step-up)', { type: 'profit_based', interval: '1h', ...reason }, [stepUp]),
  a('put', '/products/{id}/candles/{t}', 'A61 (step-up)', { o: 100, h: 101, l: 99, c: 100, settlePayouts: false, dryRun: true, ...reason }, [stepUp]),
  a('post', '/products/{id}/unit-value/recalculate', 'A62 (step-up)', { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z', dryRun: true, ...reason }, [stepUp]),
  a('post', '/content/{kind}/{id}/hide', 'A66', reason),
  a('post', '/content/{kind}/{id}/unhide', 'A66', reason),
  a('post', '/test/products/{id}/generate-sales', 'A106 (test)', { days: 7, averageRevenueCents: 5000 }),
  a('get', '/investors', 'A67'),
  a('get', '/investors/{id}', 'A68'),
  a('patch', '/investors/{id}', 'A69'),
  a('post', '/investors/{id}/freeze', 'A70'),
  a('post', '/investors/{id}/unfreeze', 'A70'),
  a('post', '/investors/{id}/close', 'A71'),
  a('post', '/investors/{id}/reset-2fa', 'A72'),
  a('post', '/investors/{id}/send-password-reset', 'A72'),
  a('get', '/investors/{id}/devices', 'A73'),
  a('delete', '/investors/{id}/devices/{deviceId}', 'A73'),
  a('get', '/investors/{id}/notes', 'A74'),
  a('post', '/investors/{id}/notes', 'A74'),
  a('post', '/kyc/{investorId}/revoke', 'A79'),
  a('post', '/investors/{id}/act-as', 'A80 (step-up)', undefined, [stepUp]),
  a('get', '/act-as', 'A82'),
  a('delete', '/act-as/{sessionId}', 'A82'),
  a('get', '/deposits', 'A83'),
  a('get', '/deposits/{id}', 'A84'),
  a('post', '/deposits/match', 'A85 (step-up, Idempotency-Key)', undefined, [stepUp]),
  a('post', '/deposits/{id}/reverse', 'A86 (step-up, Idempotency-Key)', undefined, [stepUp]),
  a('post', '/withdrawals/approve-batch', 'A90 (step-up)', undefined, [stepUp]),
  a('post', '/investors/{id}/adjustments', 'A93 (step-up, Idempotency-Key)', undefined, [stepUp]),
  a('delete', '/investors/{id}/addresses/{addressId}/cooling-off', 'A96'),
  a('get', '/investments', 'A97'),
  a('get', '/investments/{id}', 'A98'),
  a('patch', '/investments/{id}', 'A102'),
  a('post', '/test/kyc/{id}/approve', 'A107 (test)'),
  a('get', '/settings/fees', 'A108'),
  a('put', '/settings/fees', 'A108 (step-up)', undefined, [stepUp]),
  a('get', '/settings/rules', 'A109'),
  a('put', '/settings/rules', 'A109 (step-up)', undefined, [stepUp]),
  a('get', '/emergency', 'A110'),
  a('put', '/emergency', 'A110 (step-up)', undefined, [stepUp]),
  a('get', '/dashboard', 'A112'),
  a('get', '/inbox', 'A113'),
  a('post', '/inbox/company_pause/{productId}/seen', 'A113'),
  a('get', '/treasury', 'A115'),
  a('get', '/treasury/ledger', 'A116'),
  a('post', '/treasury/reserve/top-up', 'A117 (step-up, Idempotency-Key)', undefined, [stepUp]),
  a('post', '/treasury/reserve/withdraw', 'A118 (step-up, Idempotency-Key)', undefined, [stepUp]),
  a('post', '/treasury/revenue/transfer', 'A119 (step-up, Idempotency-Key)', undefined, [stepUp]),
  a('get', '/companies/{id}/funding', 'A120'),
  a('post', '/companies/{id}/funding/sent', 'A121 (step-up, Idempotency-Key)', undefined, [stepUp]),
  a('post', '/companies/{id}/funding/received', 'A122 (step-up, Idempotency-Key)', undefined, [stepUp]),
  a('post', '/treasury/entries/{id}/reverse', 'A123 (step-up, Idempotency-Key)', undefined, [stepUp]),
];

const companyApp: Row[] = [
  c('get', '/dashboard', 'A114'),
  c('get', '/funding', 'A124'),
  c('get', '/audit-log', 'A15'),
  c('get', '/profile', 'A28'),
  c('patch', '/profile', 'A28', { about: 'We grow tea.' }),
  c('post', '/files', 'A29 (multipart: file, purpose)'),
  c('get', '/team', 'A30'),
  c('post', '/team/invites', 'A31', { email: 'rahim@example.com', name: 'Rahim', role: 'member' }),
  c('patch', '/team/{userId}', 'A32', { role: 'owner' }),
  c('delete', '/team/{userId}', 'A33'),
  c('get', '/products', 'A34'),
  c('post', '/products', 'A35', { name: 'Premium tea' }),
  c('get', '/products/{id}', 'A36'),
  c('patch', '/products/{id}', 'A37', { description: 'Black tea.' }),
  c('post', '/products/{id}/submit', 'A38'),
  c('post', '/products/{id}/campaign/pause', 'A42', reason),
  c('post', '/products/{id}/campaign/resume', 'A43', reason),
  c('post', '/products/{id}/campaign/close', 'A49', { confirmName: 'Premium tea', ...reason }),
  c('post', '/products/{id}/requests', 'A44, A55', { type: 'change_terms', changes: { 'limits.maxInvestmentCents': 800000 }, ...reason }),
  c('get', '/requests', 'A45'),
  c('delete', '/requests/{id}', 'A45. Cancel'),
  c('get', '/products/{id}/sales', 'A50'),
  c('put', '/products/{id}/sales/{period}', 'A51', { unitsSold: 12, revenueCents: 6000, profitCents: 1080 }),
  c('post', '/products/{id}/sales/import', 'A52 (multipart CSV)'),
  c('post', '/products/{id}/sales/import/{importId}/commit', 'A53'),
  c('get', '/products/{id}/unit-value-formula', 'A57'),
  c('get', '/products/{id}/candles', 'A60'),
  c('get', '/products/{id}/updates', 'A63'),
  c('post', '/products/{id}/updates', 'A63', { title: 'New shop', body: 'We opened a new shop.' }),
  c('patch', '/products/{id}/updates/{updateId}', 'A63', { title: 'New shop in Sylhet' }),
  c('get', '/questions', 'A64'),
  c('post', '/questions/{id}/answer', 'A65', { body: 'In our Sylhet factory.' }),
  c('patch', '/questions/{id}/answer', 'A65', { body: 'In Sylhet.' }),
];

export const staffTags = [
  { name: AUTH, description: 'A1-A9' },
  { name: ADMIN, description: 'Staff (admin) session. A10-A123-er admin ongsho' },
  { name: COMPANY, description: 'Company user ba admin session. A15, A28-A65, A114, A124' },
];
export const staffGroups: [string, Row[]][] = [[AUTH, auth], [ADMIN, admin], [COMPANY, companyApp]];
