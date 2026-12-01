/**
 * Investor browse (doc 04), wallet (05), invest (06) ar portfolio (07) API, shathe choto admin route. openapi.ts eta merge kore.
 * Field-er shesh kotha website repo-r docs/backend-docs; ekhane "Test Request" korar moto choto reference.
 */
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Param = [name: string, where: 'path' | 'query' | 'header', example?: string];
/** [method, path, summary, errors, { auth, body, params }] */
type Row = [Method, string, string, string, { public?: boolean; body?: unknown; params?: Param[] }?];

const BROWSE = 'Investor: browse';
const WALLET = 'Investor: wallet';
const ADMIN = 'Admin: crypto wallet';
const INVEST = 'Investor: invest ar portfolio';
const PAYOUT = 'Admin: investor payout';

const slug: Param = ['slug', 'path', 'dhaka-tea-co-premium-blend'];
const id: Param = ['id', 'path'];
const cursor: Param = ['cursor', 'query'];
const idem: Param = ['Idempotency-Key', 'header', '7f1c9a52-3d4e-4b8a-9c11-2f6e5d4c3b2a'];
const code = { code: '123456' };

const browse: Row[] = [
  ['get', '/api/products', '24. Product list + facets', '400 INVALID_CURSOR, 422', {
    public: true,
    params: [['q', 'query'], ['category', 'query'], ['country', 'query', 'BD'], ['plan', 'query', 'low_risk'], ['sort', 'query', 'ending_soon'], cursor, ['limit', 'query', '20']],
  }],
  ['get', '/api/products/{slug}', '25. Product detail', '404 not_found', { public: true, params: [slug] }],
  ['get', '/api/products/{slug}/documents/{id}', '25a. Signed download link', '404', { params: [slug, id] }],
  ['get', '/api/products/{slug}/unit-value', '26. Candle (1D, 7D, 1M, 6M, ALL)', '404, 422', { public: true, params: [slug, ['range', 'query', '1M']] }],
  ['get', '/api/products/{slug}/sales', '27. Sales (30D, 6M, 12M)', '404, 422', { public: true, params: [slug, ['range', 'query', '30D']] }],
  ['get', '/api/products/{slug}/updates', '29. Company update', '404', { public: true, params: [slug, cursor] }],
  ['get', '/api/products/{slug}/questions', '30. Prosno-uttor', '404', { public: true, params: [slug, cursor] }],
  ['post', '/api/products/{slug}/questions', '30a. Prosno koro (approved KYC)', '403 kyc_required, 422', { params: [slug], body: { body: 'Where is the tea packed?' } }],
  ['get', '/api/companies/{slug}', '31. Company detail', '404', { public: true, params: [['slug', 'path', 'dhaka-tea-co']] }],
  ['put', '/api/watchlist/{slug}', '32. Save (204)', '404', { params: [slug] }],
  ['delete', '/api/watchlist/{slug}', '32. Remove (204)', '404', { params: [slug] }],
  ['get', '/api/watchlist', '32a. Watchlist', '400 INVALID_CURSOR', { params: [cursor] }],
  ['get', '/api/home', '33. Home', ''],
];

const wallet: Row[] = [
  ['get', '/api/wallet/transactions', '34. History', '', { params: [['type', 'query', 'deposit'], cursor, ['limit', 'query', '5']] }],
  ['get', '/api/wallet/transactions/{id}', '35. Ekta transaction', '404', { params: [id] }],
  ['get', '/api/wallet/deposit-options', '36. Coin + network', ''],
  ['get', '/api/wallet/deposit-address', '37. Nijer deposit address', '403 kyc_required / account_frozen, 409 deposits_paused', { params: [['asset', 'query', 'USDT'], ['network', 'query', 'TRC20']] }],
  ['get', '/api/wallet/withdrawals/quote', '38. Fee ar koto pabe', '409 address_cooling_off / withdrawals_paused, 422 below_minimum / insufficient_funds', { params: [['amountCents', 'query', '101990'], ['addressId', 'query']] }],
  ['post', '/api/wallet/withdrawals', '39. Withdraw chao (SMS code jay)', '409 quote_expired, 422, 429', { params: [idem], body: { amountCents: 101990, addressId: '…', quoteId: '…' } }],
  ['post', '/api/wallet/withdrawals/{id}/confirm', '40. SMS code', '422 invalid_otp / otp_expired', { params: [id], body: code }],
  ['get', '/api/withdrawal-addresses', '41. Saved address', ''],
  ['post', '/api/withdrawal-addresses', '42. Notun address (SMS code jay)', '409 duplicate_address, 422 invalid_address', { params: [idem], body: { label: 'My Trust Wallet', asset: 'USDT', network: 'TRC20', address: 'T…' } }],
  ['post', '/api/withdrawal-addresses/{id}/confirm', '42a. SMS code', '422 invalid_otp / otp_expired', { params: [id], body: code }],
  ['delete', '/api/withdrawal-addresses/{id}', '43. Muche felo (204)', '404', { params: [id] }],
];

const admin: Row[] = [
  ['get', '/api/admin/crypto/withdrawals', 'A87. Review queue', '', { params: [['reviewStatus', 'query', 'awaiting_review'], cursor] }],
  ['get', '/api/admin/crypto/withdrawals/{id}', 'A88. Review', '404', { params: [id] }],
  ['post', '/api/admin/crypto/withdrawals/{id}/approve', 'A89. Approve ar pathao', '409 not_awaiting_review / investor_frozen / provider_not_configured', { params: [id, idem], body: { reason: 'Checked.' } }],
  ['post', '/api/admin/crypto/withdrawals/{id}/reject', 'A91. Reject (reason investor dekhe)', '409, 422', { params: [id, idem], body: { reason: "We couldn't confirm this address belongs to you." } }],
  ['post', '/api/admin/crypto/withdrawals/{id}/hold', 'A92. Hold', '409', { params: [id], body: { note: 'Checking.' } }],
  ['post', '/api/admin/crypto/withdrawals/{id}/release-hold', 'A92. Hold chharo', '409', { params: [id] }],
  ['get', '/api/admin/settings/networks', 'A94. Coin + network setting', ''],
  ['put', '/api/admin/settings/networks/{asset}/{network}', 'A95. Pair khola/bondho, fee, minimum', '422', {
    params: [['asset', 'path', 'USDT'], ['network', 'path', 'TRC20']],
    body: { reason: 'Provider is ready.', depositsOpen: true, withdrawalsOpen: true, networkFeeCents: 100 },
  }],
];

const investBody = { productSlug: 'dhaka-tea-co-premium-blend', plan: 'low_risk', lockDays: 15, amountCents: 100000, autoRenew: false, acceptedRisk: true };

const invest: Row[] = [
  ['get', '/api/products/{slug}/estimate', '28. Tin ta obostha, fee-r por (approved KYC)', '403 kyc_required, 409 campaign_closed, 422', {
    params: [slug, ['plan', 'query', 'low_risk'], ['lockDays', 'query', '15'], ['amountCents', 'query', '100000']],
  }],
  ['post', '/api/investments', '44. Invest (201)', '403 kyc_required / account_frozen, 409 not_enough_space / campaign_closed / campaign_paused, 422 insufficient_funds / below_minimum / above_maximum', { params: [idem], body: investBody }],
  ['post', '/api/investments/{id}/cancel', '45. 15 minute-er moddhe cancel', '404, 409 cancel_window_passed', { params: [id, idem] }],
  ['patch', '/api/investments/{id}', '46. Auto-renew on/off', '404, 422', { params: [id], body: { autoRenew: true } }],
  ['get', '/api/portfolio/summary', '47. Invested now, current value, all-time profit', ''],
  ['get', '/api/investments', '48. Tab: active, completed, cancelled', '400 INVALID_CURSOR, 422', { params: [['status', 'query', 'active'], cursor, ['limit', 'query', '20']] }],
  ['get', '/api/investments/{id}', '49. Ekta investment', '404 not_found', { params: [id] }],
  ['get', '/api/investments/{id}/events', '50. Timeline (puraton age)', '404 not_found', { params: [id] }],
];

const period: Param = ['period', 'path', '2026-12-01T14:00:00Z'];
const payoutAdmin: Row[] = [
  ['get', '/api/admin/payouts/stuck', 'A99. 2 ghontar beshi "calculating"', '', { params: [cursor] }],
  ['post', '/api/admin/investments/{id}/payout', 'A100. Hate payout (dryRun = preview)', '409 not_calculating / data_missing / data_flagged', {
    params: [id, idem], body: { reason: 'Company confirmed no sales.', useLatestData: true, dryRun: true },
  }],
  ['post', '/api/admin/investments/{id}/cancel', 'A101. Jekono somoy cancel', '409 not_active', { params: [id], body: { reason: 'Asked by phone.' } }],
  ['post', '/api/admin/investments/{id}/adjust', 'Pay howa investment shothik kora (payout_adjustment)', '409 not_paid_out', {
    params: [id, idem], body: { endUnitValue: 102.4, reason: 'Sales correction.', dryRun: true },
  }],
  ['post', '/api/admin/products/{id}/sales/{period}/release', 'A54. Flag kora sales period chharo', '404', { params: [id, period], body: { reason: 'Checked.' } }],
  ['post', '/api/admin/test/investments/{id}/mature', 'A103. Test: timer ekhuni shesh', '404 (production)', { params: [id] }],
  ['post', '/api/admin/test/investments/{id}/pay-out-now', 'A104. Test: ekhuni pay', '404 (production)', { params: [id], body: { endUnitValue: 102.4 } }],
];

const ACCOUNT = 'Investor: notification ar account';

const account: Row[] = [
  ['get', '/api/notifications', '51. Notification list (notun age)', '400 INVALID_CURSOR', { params: [cursor, ['limit', 'query', '20']] }],
  ['post', '/api/notifications/read', '52. Porha mark (204): ids (<= 100) ba all', '422', { body: { all: true } }],
  ['get', '/api/me/notification-settings', '53. Email switch', ''],
  ['put', '/api/me/notification-settings', '53. Email switch save (charta-i pathao)', '422', { body: { email: { investments: true, wallet: true, watchlist: false, companyUpdates: true } } }],
  ['get', '/api/statements', '54. Ready statement list', ''],
  ['get', '/api/statements/{id}/download', '55. 5 minute-er signed PDF link', '404 not_found', { params: [['id', 'path', 'st_2026_11']] }],
  ['get', '/api/me/devices', '56. Sign-in kora device', ''],
  ['delete', '/api/me/devices/{id}', '56. Device sign out (204)', '404 not_found, 409 current_device', { params: [id] }],
  ['post', '/api/me/2fa/setup', '57. Two-step chalu korar SMS code', '429'],
  ['post', '/api/me/2fa/disable', '57. Two-step bondho korar SMS code', '429'],
  ['post', '/api/me/2fa/confirm', '57. Code confirm', '404 not_found, 422 invalid_otp / otp_expired', { body: { id: '…', code: '123456' } }],
  ['put', '/api/me/password', '58. Password bodol (204). Baki session bondho hoy', '422 wrong_password / VALIDATION', { body: { currentPassword: 'MyPass1234', newPassword: 'NewPass5678' } }],
  ['post', '/api/auth/login/2fa', '59. Two-step sign-in-er code', '410 challenge_expired, 422 invalid_otp / otp_expired, 429', { public: true, body: { challengeId: '…', code: '123456' } }],
  ['post', '/api/admin/products/{id}/updates', 'A63. Company update post (investor + watcher notification) (ADMIN)', '404, 422', { params: [slug], body: { title: 'New shop in Chattogram', body: 'We opened a new shop this month.' } }],
];

const DEMO = 'Demo ar admin (notun)';

const demo: Row[] = [
  ['post', '/api/auth/password/forgot', '7. Password reset-er SMS code (204). Docs-er email shape-er bodole mobile', '422, 429', { public: true, body: { mobile: '01712345678' } }],
  ['post', '/api/auth/password/reset', '8. Code diye notun password (204). Shob device sign out', '422 invalid_otp / otp_expired, 429', { public: true, body: { mobile: '01712345678', code: '123456', password: 'NewPass5678' } }],
  ['post', '/api/admin/test/networks/open', 'Test: shob coin + network khola (ADMIN)', '404 (production), 409 provider_not_configured'],
  ['post', '/api/admin/test/investors/{id}/fake-deposit', 'A105. Test: nokol deposit, pending -> completed (ADMIN)', '404, 409, 422', { params: [id], body: { asset: 'USDT', network: 'BEP20', amountCents: 50000 } }],
  ['post', '/api/admin/test/withdrawals/{id}/complete', 'Test: approve kora withdraw shesh (completed / failed) (ADMIN)', '409 not_approved', { params: [id], body: { status: 'completed' } }],
  ['post', '/api/admin/products/{id}/campaign/pause', 'A42. Campaign pause (ADMIN)', '409 invalid_campaign_status', { params: [slug], body: { reason: 'Factory repair.' } }],
  ['post', '/api/admin/products/{id}/campaign/resume', 'A43. Resume, watcher-ra campaign_resumed (ADMIN)', '409 invalid_campaign_status / campaign_ended', { params: [slug], body: { reason: 'Factory is open.' } }],
  ['get', '/api/admin/messages', 'A111. Pathano message list (ADMIN)', '', { params: [cursor] }],
  ['post', '/api/admin/messages', 'A111. Investor-der message (dryRun = koyjon) (ADMIN)', '422', {
    params: [idem], body: { audience: { type: 'all' }, title: 'Factory update', body: 'The factory is open again.', link: { kind: 'none' }, dryRun: true },
  }],
];

export const marketTags = [
  { name: BROWSE, description: 'Endpoint 24-33 (company, product, watchlist, Home)' },
  { name: WALLET, description: 'Endpoint 34-43. USDT / USDC, taka USD cents' },
  { name: ADMIN, description: 'A87-A95 (admin docs draft). ADMIN role' },
  { name: INVEST, description: 'Endpoint 28, 44-50. Taka USD cents' },
  { name: PAYOUT, description: 'A54, A99-A104 (admin docs draft). ADMIN role' },
  { name: ACCOUNT, description: 'Endpoint 51-59' },
  { name: DEMO, description: 'Password reset, test coin, campaign pause, message' },
];

export const marketPaths: Record<string, Record<string, unknown>> = {};
for (const [tag, rows] of [[BROWSE, browse], [WALLET, wallet], [ADMIN, admin], [INVEST, invest], [PAYOUT, payoutAdmin], [ACCOUNT, account], [DEMO, demo]] as const) {
  for (const [method, path, summary, errors, extra = {}] of rows) {
    (marketPaths[path] ??= {})[method] = {
      tags: [tag],
      operationId: `${method}${path.replace(/[^a-zA-Z]+(.)?/g, (_m, c: string | undefined) => (c ?? '').toUpperCase())}`,
      summary,
      ...(errors ? { description: `Error: ${errors}` } : {}),
      ...(extra.public ? {} : { security: [{ bearerAuth: [] }] }),
      ...(extra.params
        ? {
            parameters: extra.params.map(([name, where, example]) => ({
              name,
              in: where,
              required: where !== 'query',
              schema: { type: 'string', ...(example ? { examples: [example] } : {}) },
              ...(example ? { example } : {}),
            })),
          }
        : {}),
      ...(extra.body ? { requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' }, example: extra.body } } } } : {}),
      responses: { '200': { description: 'OK' } },
    };
  }
}
