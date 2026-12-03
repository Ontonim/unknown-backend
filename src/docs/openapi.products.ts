/**
 * Phase 4-8 OpenAPI: product, marketplace, invest, portfolio, settlement, demo clock.
 * openapi.ts e merge kora ache.
 */

const json = (schema: unknown, example?: unknown) => ({
  'application/json': { schema, ...(example !== undefined ? { example } : {}) },
});
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const err = (description: string, code: string, message: string) => ({ description, content: json(ref('Error'), { error: { code, message } }) });
const body = (schema: unknown, example: unknown) => ({ required: true, content: json(schema, example) });
const bearer = [{ bearerAuth: [] }];
const idParam = (what: string) => [{ name: 'id', in: 'path', required: true, description: `${what} id (UUID)`, schema: { type: 'string' } }];
const paging = [
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
  { name: 'cursor', in: 'query', description: 'Ager response-er `nextCursor`', schema: { type: 'string' } },
];
const statusQ = (vals: string[]) => ({ name: 'status', in: 'query', schema: { type: 'string', enum: vals } });
const paged = (item: string) => ({ type: 'object', properties: { items: { type: 'array', items: ref(item) }, nextCursor: { type: ['string', 'null'] } } });
const unauth = { '401': err('Login nai', 'UNAUTHORIZED', 'Missing bearer token'), '403': err('Role-er permission nai', 'FORBIDDEN', 'You do not have permission to do this') };
const PRODUCT_STATUS = ['DRAFT', 'PENDING_REVIEW', 'OPEN', 'FUNDED', 'CLOSED', 'REJECTED', 'CANCELLED', 'SETTLED'];
const money = { type: 'number' };
const dt = { type: 'string', format: 'date-time' };

const productBodyExample = {
  title: 'Red Apple',
  description: 'Fresh red apples from our own orchard.',
  images: ['https://example.com/apple.jpg'],
  minInvest: 100,
  maxInvest: 1200,
  targetAmount: 100000,
  profitPercent: 5,
  durationDays: 7,
  fundingEndsAt: '2026-12-31T00:00:00.000Z',
};
const investmentExample = {
  id: 'c1000000-0000-4000-8000-000000000001',
  product: { id: 'b1000000-0000-4000-8000-000000000001', title: 'Red Apple', image: null, company: 'Apple Fresh Ltd' },
  amount: 1000,
  profitAmount: 50,
  payableAmount: 1050,
  profitPercent: 5,
  durationDays: 7,
  status: 'ACTIVE',
  startedAt: '2026-11-14T10:00:00.000Z',
  maturesAt: '2026-11-21T10:00:00.000Z',
  paidAt: null,
  dayIndex: 3,
  progressPercent: 43,
  dailyAmount: 150,
  accruedSoFar: 450,
  remaining: 600,
  next: { amount: 150, at: '2026-11-18T10:00:00.000Z' },
  secondsToMaturity: 345600,
};

export const productTags = [
  { name: 'Marketplace', description: 'Public: product list/detail. USER: invest kora (joto khushi, joto product-e, bar bar).' },
  { name: 'Portfolio', description: 'USER: nijer investment, protidin koto jomeche, account-e total koto' },
  { name: 'Company Products', description: 'COMPANY: product banano, submit (reserve lock), investor list, repayment joma' },
  { name: 'Admin Products', description: 'Product review, taka release, freeze, cancel, settlement, demo clock' },
];

const q = (name: string, description: string) => ({ name, in: 'query', description, schema: { type: 'string' } });

export const productPaths = {
  '/api/legacy/products': {
    get: {
      tags: ['Marketplace'],
      operationId: 'listProducts',
      summary: 'Product list (login lage na)',
      description: 'Shudhu `OPEN` / `FUNDED`, frozen na, company approved. `sort`: `newest` (default), `profit`, `ending`.',
      parameters: [...paging, q('q', 'title / company name'), { name: 'sort', in: 'query', schema: { type: 'string', enum: ['newest', 'profit', 'ending'] } }],
      responses: { '200': { description: 'List', content: json(paged('Product')) } },
    },
  },
  '/api/legacy/products/{id}': {
    get: {
      tags: ['Marketplace'],
      operationId: 'getProduct',
      summary: 'Product detail (login lage na)',
      parameters: idParam('Product'),
      responses: { '200': { description: 'Product', content: json(ref('Product')) }, '404': err('Nai', 'NOT_FOUND', 'Product not found') },
    },
  },
  '/api/legacy/products/{id}/invest': {
    post: {
      tags: ['Marketplace'],
      operationId: 'invest',
      summary: 'Invest (USER)',
      description:
        'Je-kono USER, joto khushi (min..max **per investment**), onek product-e, bar bar. Protita investment alada, alada 7 din (durationDays)-er timer.\n\n' +
        'Taka Available theke product escrow-te jay. Maturity-te principal + profit auto Available-e ashe.\n\n' +
        'Remaining min-er cheye kom hole shudhu exact remaining invest kora jay.',
      security: bearer,
      parameters: idParam('Product'),
      requestBody: body({ type: 'object', required: ['amount'], properties: { amount: { type: 'number', description: 'Taka, max 2 decimal' } } }, { amount: 1000 }),
      responses: {
        '201': { description: 'Invested', content: json(ref('Investment'), { ...investmentExample, dayIndex: 0, accruedSoFar: 0, remaining: 1050, progressPercent: 0 }) },
        '400': err('Rule bhonge', 'BELOW_MIN', 'Minimum per investment is 100 Taka'),
        '409': err('Race (remaining change)', 'PRODUCT_CHANGED', 'Remaining amount changed, please retry'),
        ...unauth,
      },
    },
  },

  '/api/legacy/portfolio/summary': {
    get: {
      tags: ['Portfolio'],
      operationId: 'portfolioSummary',
      summary: 'Amar account-er pura chhobi (USER)',
      description:
        '- `hold.accruedSoFar`: running investment-e ekhon porjonto jomeche (payable ÷ durationDays protidin). **Cash out kora jay na**, maturity-te Available-e jay.\n' +
        '- `accountTotal` = available + pendingCashOut + hold.accruedSoFar\n- `projectedTotal` = maturity-te shob pele koto hobe',
      security: bearer,
      responses: {
        '200': {
          description: 'Summary',
          content: json(ref('PortfolioSummary'), {
            wallet: { available: 1000, pendingCashOut: 0 },
            hold: { runningInvestments: 1, principal: 1000, accruedSoFar: 450, payableAtMaturity: 1050, remaining: 600, dailyIncrease: 150, nextMaturityAt: '2026-11-21T10:00:00.000Z' },
            accountTotal: 1450,
            projectedTotal: 2050,
            lifetime: { investments: 1, completed: 0, totalReturned: 0, profitEarned: 0 },
            currency: 'BDT',
            serverTime: '2026-11-17T10:00:00.000Z',
          }),
        },
        ...unauth,
      },
    },
  },
  '/api/legacy/investments': {
    get: {
      tags: ['Portfolio'],
      operationId: 'listInvestments',
      summary: 'Amar investment list (USER)',
      security: bearer,
      parameters: [...paging, statusQ(['ACTIVE', 'PAID', 'REFUNDED'])],
      responses: { '200': { description: 'List (notun age)', content: json(paged('Investment')) }, ...unauth },
    },
  },
  '/api/legacy/investments/{id}': {
    get: {
      tags: ['Portfolio'],
      operationId: 'getInvestment',
      summary: 'Investment detail: Day x/7, jomeche, baki, countdown',
      security: bearer,
      parameters: idParam('Investment'),
      responses: { '200': { description: 'Investment', content: json(ref('Investment'), investmentExample) }, '404': err('Nai', 'NOT_FOUND', 'Investment not found'), ...unauth },
    },
  },
  '/api/legacy/investments/{id}/schedule': {
    get: {
      tags: ['Portfolio'],
      operationId: 'investmentSchedule',
      summary: 'Din-ba-din schedule (1050 ÷ 7 = protidin 150)',
      security: bearer,
      parameters: idParam('Investment'),
      responses: {
        '200': {
          description: 'Schedule',
          content: json(
            { type: 'object', properties: { investmentId: { type: 'string' }, payableAmount: { type: 'number' }, days: { type: 'array', items: { type: 'object', properties: { day: { type: 'integer' }, amount: { type: 'number' }, cumulative: { type: 'number' }, dueAt: { type: 'string', format: 'date-time' }, earned: { type: 'boolean' } } } } } },
            { investmentId: 'c1000000', payableAmount: 1050, days: [{ day: 1, amount: 150, cumulative: 150, dueAt: '2026-11-15T10:00:00.000Z', earned: true }] },
          ),
        },
        ...unauth,
      },
    },
  },

  '/api/legacy/company/products': {
    post: {
      tags: ['Company Products'],
      operationId: 'createProduct',
      summary: 'Product banano (DRAFT) (approved COMPANY)',
      description: '`minInvest` / `maxInvest` proti investment-e. `profitPercent` (max 2 decimal) ar `durationDays` (1-365) company set kore. Taka max 2 decimal.',
      security: bearer,
      requestBody: body(ref('ProductBody'), productBodyExample),
      responses: { '201': { description: 'DRAFT product', content: json(ref('OwnerProduct')) }, '400': err('Rule', 'INVALID_PRODUCT', 'minInvest cannot be greater than maxInvest'), ...unauth },
    },
    get: {
      tags: ['Company Products'],
      operationId: 'listMyProducts',
      summary: 'Amar product list',
      security: bearer,
      parameters: [...paging, statusQ(PRODUCT_STATUS)],
      responses: { '200': { description: 'List', content: json(paged('OwnerProduct')) }, ...unauth },
    },
  },
  '/api/legacy/company/products/{id}': {
    get: {
      tags: ['Company Products'],
      operationId: 'getMyProduct',
      summary: 'Product + finance (investor, raised, released, escrow, shortfall)',
      description: '`finance.shortfall` = maturity-te user-der dite koto taka escrow-te kom. `fund-repayment` diye eta bhorte hobe.',
      security: bearer,
      parameters: idParam('Product'),
      responses: { '200': { description: 'Product', content: json(ref('OwnerProduct')) }, '404': err('Nai', 'NOT_FOUND', 'Product not found'), ...unauth },
    },
    patch: {
      tags: ['Company Products'],
      operationId: 'editProduct',
      summary: 'Edit (shudhu DRAFT / REJECTED)',
      security: bearer,
      parameters: idParam('Product'),
      requestBody: body(ref('ProductBody'), { title: 'Red Apple Premium' }),
      responses: { '200': { description: 'Updated', content: json(ref('OwnerProduct')) }, '409': err('Edit kora jay na', 'NOT_EDITABLE', 'Product is OPEN; only DRAFT or REJECTED can be edited'), ...unauth },
    },
  },
  '/api/legacy/company/products/{id}/submit': {
    post: {
      tags: ['Company Products'],
      operationId: 'submitProduct',
      summary: 'Admin review-er jonno submit (reserve lock)',
      description: 'Target-er total profit-er soman **reserve** company wallet theke escrow-te lock hoy (target 3000 tk @5% -> 150 tk). Wallet-e na thakle `INSUFFICIENT_FUNDS` (age deposit koro). Reject hole reserve ferot ashe.',
      security: bearer,
      parameters: idParam('Product'),
      responses: { '200': { description: 'PENDING_REVIEW', content: json(ref('OwnerProduct')) }, '400': err('Balance kom', 'INSUFFICIENT_FUNDS', 'Insufficient balance'), ...unauth },
    },
  },
  '/api/legacy/company/products/{id}/cancel-submission': {
    post: { tags: ['Company Products'], operationId: 'cancelSubmission', summary: 'Review-er age submit uthiye newa (reserve ferot)', security: bearer, parameters: idParam('Product'), responses: { '200': { description: 'DRAFT', content: json(ref('OwnerProduct')) }, ...unauth } },
  },
  '/api/legacy/company/products/{id}/investors': {
    get: { tags: ['Company Products'], operationId: 'productInvestors', summary: 'Kon user koto invest korse', security: bearer, parameters: [...idParam('Product'), ...paging], responses: { '200': { description: 'List', content: json(paged('ProductInvestor')) }, ...unauth } },
  },
  '/api/legacy/company/products/{id}/fund-repayment': {
    post: {
      tags: ['Company Products'],
      operationId: 'fundRepayment',
      summary: 'Repayment joma: company wallet -> product escrow',
      description: 'Maturity-r age escrow-te payout-er taka (principal + profit) thaka lagbe, na hole product `atRisk` hoy ar auto payout atke thake. Taka ashle porer tick-e nijei pay hoy.',
      security: bearer,
      parameters: idParam('Product'),
      requestBody: body({ type: 'object', required: ['amount'], properties: { amount: { type: 'number' } } }, { amount: 1425 }),
      responses: { '200': { description: 'Product + finance', content: json(ref('OwnerProduct')) }, '400': err('Balance kom', 'INSUFFICIENT_FUNDS', 'Insufficient balance'), ...unauth },
    },
  },

  '/api/legacy/admin/products': {
    get: {
      tags: ['Admin Products'],
      operationId: 'adminListProducts',
      summary: 'Product list (ADMIN, MODERATOR)',
      parameters: [...paging, statusQ(PRODUCT_STATUS), q('atRisk', 'true / false'), q('q', 'title / company')],
      security: bearer,
      responses: { '200': { description: 'List', content: json(paged('OwnerProduct')) }, ...unauth },
    },
  },
  '/api/legacy/admin/products/{id}': {
    get: { tags: ['Admin Products'], operationId: 'adminGetProduct', summary: 'Product-er puro hisab (ADMIN, MODERATOR)', security: bearer, parameters: idParam('Product'), responses: { '200': { description: 'Product + finance', content: json(ref('OwnerProduct')) }, ...unauth } },
    patch: {
      tags: ['Admin Products'],
      operationId: 'adminUpdateProduct',
      summary: 'Product edit / update (shudhu ADMIN)',
      description: 'Admin je-kono product-er title, description, images, minInvest, maxInvest, targetAmount, profitPercent, durationDays, status, frozen edit korte pare.',
      security: bearer,
      parameters: idParam('Product'),
      requestBody: body(
        {
          type: 'object',
          properties: {
            title: { type: 'string' },
            description: { type: 'string' },
            minInvest: { type: 'number' },
            maxInvest: { type: 'number' },
            targetAmount: { type: 'number' },
            profitPercent: { type: 'number' },
            durationDays: { type: 'integer' },
            status: { type: 'string', enum: ['DRAFT', 'PENDING_REVIEW', 'OPEN', 'FUNDED', 'CLOSED', 'REJECTED', 'CANCELLED', 'SETTLED'] },
            frozen: { type: 'boolean' },
          },
        },
        { title: 'Updated Farm Dairy Batch 2', profitPercent: 6 }
      ),
      responses: {
        '200': { description: 'Updated Product', content: json(ref('OwnerProduct')) },
        '400': err('Invalid input', 'INVALID_PRODUCT', 'minInvest cannot be greater than maxInvest'),
        ...unauth,
      },
    },
  },
  '/api/legacy/admin/products/{id}/investors': {
    get: { tags: ['Admin Products'], operationId: 'adminProductInvestors', summary: 'Kon user koto invest korlo', security: bearer, parameters: [...idParam('Product'), ...paging], responses: { '200': { description: 'List', content: json(paged('ProductInvestor')) }, ...unauth } },
  },
  '/api/legacy/admin/products/{id}/approve': {
    post: { tags: ['Admin Products'], operationId: 'adminApproveProduct', summary: 'Approve: PENDING_REVIEW -> OPEN (ADMIN)', security: bearer, parameters: idParam('Product'), responses: { '200': { description: 'OPEN', content: json(ref('OwnerProduct')) }, '409': err('Review-er jonno na', 'INVALID_STATE', 'Product is DRAFT, cannot approve'), ...unauth } },
  },
  '/api/legacy/admin/products/{id}/reject': {
    post: { tags: ['Admin Products'], operationId: 'adminRejectProduct', summary: 'Reject: reserve company-ke ferot (ADMIN)', security: bearer, parameters: idParam('Product'), requestBody: body({ type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } }, { reason: 'Photos missing' }), responses: { '200': { description: 'REJECTED', content: json(ref('OwnerProduct')) }, ...unauth } },
  },
  '/api/legacy/admin/products/{id}/freeze': {
    post: { tags: ['Admin Products'], operationId: 'adminFreezeProduct', summary: 'Freeze: notun invest ar auto payout bondho (ADMIN)', security: bearer, parameters: idParam('Product'), requestBody: body({ type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } }, { reason: 'Checking documents' }), responses: { '200': { description: 'Frozen', content: json(ref('OwnerProduct')) }, ...unauth } },
  },
  '/api/legacy/admin/products/{id}/unfreeze': {
    post: { tags: ['Admin Products'], operationId: 'adminUnfreezeProduct', summary: 'Unfreeze (ADMIN)', security: bearer, parameters: idParam('Product'), requestBody: body({ type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } }, { reason: 'All good' }), responses: { '200': { description: 'Unfrozen', content: json(ref('OwnerProduct')) }, ...unauth } },
  },
  '/api/legacy/admin/products/{id}/close': {
    post: { tags: ['Admin Products'], operationId: 'adminCloseProduct', summary: 'Notun invest bondho: OPEN -> CLOSED (ADMIN)', security: bearer, parameters: idParam('Product'), responses: { '200': { description: 'CLOSED', content: json(ref('OwnerProduct')) }, ...unauth } },
  },
  '/api/legacy/admin/products/{id}/release': {
    post: {
      tags: ['Admin Products'],
      operationId: 'adminReleaseFunds',
      summary: 'Taka release: user-der invest kora taka company wallet-e (ADMIN)',
      description: '`amount` na dile `finance.releasable` (invested - ager release) shob. Release-er por company-ke `fund-repayment` korte hobe (response-er `finance.shortfall`).',
      security: bearer,
      parameters: idParam('Product'),
      requestBody: { required: false, content: json({ type: 'object', properties: { amount: { type: 'number' } } }, { amount: 1500 }) },
      responses: { '200': { description: 'Product + finance', content: json(ref('OwnerProduct')) }, '400': err('Beshi', 'EXCEEDS_RELEASABLE', 'Maximum releasable is 1500 Taka'), ...unauth },
    },
  },
  '/api/legacy/admin/products/{id}/cancel': {
    post: {
      tags: ['Admin Products'],
      operationId: 'adminCancelProduct',
      summary: 'Cancel + shob ACTIVE investment-er principal refund (ADMIN)',
      description: 'Escrow-te principal-er taka na thakle `409 ESCROW_SHORTFALL`: company age `fund-repayment` korbe.',
      security: bearer,
      parameters: idParam('Product'),
      requestBody: body({ type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } }, { reason: 'Company fraud' }),
      responses: { '200': { description: 'CANCELLED', content: json(ref('OwnerProduct')) }, '409': err('Escrow kom', 'ESCROW_SHORTFALL', 'Escrow is short by 900 Taka. Company must fund repayment first.'), ...unauth },
    },
  },
  '/api/legacy/admin/products/{id}/settle-investments-early': {
    post: {
      tags: ['Admin Products'],
      operationId: 'adminBulkSettleProductInvestments',
      summary: 'Product-er shob active investment early settle koro (ADMIN)',
      description: 'Admin oi product-er sob active investor-der ekshathe settlement kore dite pare (FULL 7 din-er taka, ACCRUED elapsed days-er taka, ba PRINCIPAL only).',
      security: bearer,
      parameters: idParam('Product'),
      requestBody: body(
        {
          type: 'object',
          required: ['mode', 'reason'],
          properties: {
            mode: { type: 'string', enum: ['FULL', 'ACCRUED', 'PRINCIPAL'] },
            days: { type: 'integer', description: 'ACCRUED mode-e koto diner taka dibe (optional override)' },
            reason: { type: 'string' },
          },
        },
        { mode: 'ACCRUED', reason: 'Project completed ahead of time' },
      ),
      responses: {
        '200': { description: 'Settled', content: json({ type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' }, settledCount: { type: 'integer' }, totalPayout: money, mode: { type: 'string' } } }) },
        ...unauth,
      },
    },
  },

  '/api/legacy/admin/investments': {
    get: {
      tags: ['Admin Products'],
      operationId: 'adminListAllInvestments',
      summary: 'Shob investment-er list (ADMIN, MODERATOR)',
      description: 'Platform-er shob user-er shob product investment list. Filter by status, productId, userId, search username/product.',
      security: bearer,
      parameters: [
        ...paging,
        statusQ(['ACTIVE', 'PAID', 'REFUNDED']),
        q('productId', 'Product ID'),
        q('userId', 'User ID'),
        q('q', 'Username, publicId, product title'),
      ],
      responses: { '200': { description: 'List of investments' }, ...unauth },
    },
  },
  '/api/legacy/admin/investments/{id}': {
    get: {
      tags: ['Admin Products'],
      operationId: 'adminGetInvestmentDetail',
      summary: 'Single investment detail & early payout preview (ADMIN, MODERATOR)',
      description: 'Investment full info, user info, product escrow status, ar Early Payout Preview options (FULL, ACCRUED, PRINCIPAL amounts).',
      security: bearer,
      parameters: idParam('Investment'),
      responses: { '200': { description: 'Investment detail with early payout preview' }, ...unauth },
    },
  },
  '/api/legacy/admin/investments/{id}/settle-early': {
    post: {
      tags: ['Admin Products'],
      operationId: 'adminSettleInvestmentEarly',
      summary: 'Investment early payout / settlement (shudhu ADMIN)',
      description: '7 din na howar agei admin caile user-ke FULL (pura 7 diner tk), ACCRUED (je koy din hoice oi koydin er tk), PRINCIPAL (shudhu ashol tk) ba CUSTOM amount ferot dite pare.',
      security: bearer,
      parameters: idParam('Investment'),
      requestBody: body(
        {
          type: 'object',
          required: ['mode', 'reason'],
          properties: {
            mode: { type: 'string', enum: ['FULL', 'ACCRUED', 'PRINCIPAL', 'CUSTOM'], description: 'FULL = 7 din er pura taka; ACCRUED = elapsed days pro-rated; PRINCIPAL = shudhu ashol; CUSTOM = custom amount' },
            days: { type: 'integer', description: 'ACCRUED mode-e koto diner tk dibe (optional, default: elapsed days)' },
            customAmount: { type: 'number', description: 'CUSTOM mode-e koto taka dibe (optional)' },
            reason: { type: 'string', description: 'Karon' },
          },
        },
        { mode: 'ACCRUED', days: 3, reason: 'Early settlement requested by user and approved' },
      ),
      responses: {
        '200': {
          description: 'Early settlement successful',
          content: json({
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              message: { type: 'string' },
              mode: { type: 'string' },
              daysPaid: { type: 'integer' },
              payoutAmount: money,
              profitPaid: money,
              principalReturned: money,
            },
          }),
        },
        '400': err('Escrow kom', 'ESCROW_INSUFFICIENT', 'Product escrow only has 500 Taka'),
        ...unauth,
      },
    },
  },
  '/api/legacy/admin/investments/{id}/reschedule': {
    patch: {
      tags: ['Admin Products'],
      operationId: 'adminRescheduleInvestment',
      summary: 'Investment date change / reschedule (shudhu ADMIN)',
      description: 'Admin investment-er maturesAt date egiye ba pichhiye dite pare, ba durationDays update korte pare.',
      security: bearer,
      parameters: idParam('Investment'),
      requestBody: body(
        {
          type: 'object',
          required: ['maturesAt', 'reason'],
          properties: {
            maturesAt: { type: 'string', format: 'date-time', example: '2026-11-20T10:00:00Z' },
            durationDays: { type: 'integer', example: 5 },
            reason: { type: 'string', example: 'Maturity date rescheduled upon user request' },
          },
        },
        { maturesAt: '2026-11-20T10:00:00Z', reason: 'Rescheduled maturity date' },
      ),
      responses: {
        '200': { description: 'Rescheduled investment', content: json(ref('Investment')) },
        '400': err('Invalid date', 'INVALID_DATE', 'maturesAt cannot be earlier than investment startedAt'),
        ...unauth,
      },
    },
  },
  '/api/legacy/admin/settlement/run': {
    post: {
      tags: ['Admin Products'],
      operationId: 'adminRunSettlement',
      summary: 'Auto-payout job ekhuni chalao (ADMIN)',
      description: 'Normally server nijei protibar `SCHEDULER_INTERVAL_SEC` (default 30s) e chalay ar chalu hoyei catch-up kore. Idempotent: double payout hoy na.',
      security: bearer,
      responses: { '200': { description: 'Result', content: json({ type: 'object', properties: { closedProducts: { type: 'integer' }, paid: { type: 'integer' }, shortfall: { type: 'integer' }, settledProducts: { type: 'integer' }, atRisk: { type: 'integer' } } }, { closedProducts: 0, paid: 2, shortfall: 0, settledProducts: 0, atRisk: 0 }) }, ...unauth },
    },
  },
  '/api/legacy/admin/demo/clock': {
    get: { tags: ['Admin Products'], operationId: 'demoClock', summary: 'Demo clock (ADMIN, DEMO_MODE)', security: bearer, responses: { '200': { description: 'Clock', content: json({ type: 'object', properties: { demoMode: { type: 'boolean' }, offsetDays: { type: 'number' }, now: { type: 'string', format: 'date-time' }, realNow: { type: 'string', format: 'date-time' } } }) }, '404': err('Demo mode off', 'NOT_FOUND', 'Demo mode is off'), ...unauth } },
  },
  '/api/legacy/admin/demo/advance-time': {
    post: {
      tags: ['Admin Products'],
      operationId: 'demoAdvanceTime',
      summary: 'Shomoy egiye dao (7 din na opekkha kore) (ADMIN, DEMO_MODE)',
      description: 'Business clock egiye jay, tarpor auto-payout ekhuni chole. Matured investment-er taka sathe sathe user-er Available-e jay. Production-e (`DEMO_MODE=false`) kaj kore na.',
      security: bearer,
      requestBody: body({ type: 'object', properties: { days: { type: 'number' }, hours: { type: 'number' } } }, { days: 7 }),
      responses: { '200': { description: 'Clock + settlement result' }, '404': err('Demo mode off', 'NOT_FOUND', 'Demo mode is off'), ...unauth },
    },
  },
  '/api/legacy/admin/demo/reset-time': {
    post: { tags: ['Admin Products'], operationId: 'demoResetTime', summary: 'Clock reset (shudhu notun demo shuru korar age)', security: bearer, responses: { '200': { description: 'Clock' }, ...unauth } },
  },
  '/api/legacy/admin/finance/dashboard': {
    get: {
      tags: ['Admin Finance'],
      operationId: 'adminDashboard',
      summary: 'Admin dashboard: investment, escrow, at-risk, top product (ADMIN, MODERATOR)',
      security: bearer,
      responses: { '200': { description: 'Dashboard' }, ...unauth },
    },
  },
};

export const productSchemas = {
  ProductBody: {
    type: 'object',
    required: ['title', 'description', 'minInvest', 'maxInvest', 'targetAmount', 'profitPercent', 'durationDays'],
    properties: {
      title: { type: 'string' },
      description: { type: 'string' },
      images: { type: 'array', maxItems: 8, items: { type: 'string', format: 'uri' } },
      minInvest: { ...money, description: 'Proti investment-e minimum' },
      maxInvest: { ...money, description: 'Proti investment-e maximum' },
      targetAmount: { ...money, description: 'Mot koto taka chai' },
      profitPercent: { ...money, description: 'e.g. 5 = 5%' },
      durationDays: { type: 'integer', minimum: 1, maximum: 365 },
      fundingEndsAt: { ...dt, description: 'Optional: er por notun invest bondho' },
    },
  },
  Product: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      title: { type: 'string' },
      description: { type: 'string' },
      images: { type: 'array', items: { type: 'string' } },
      company: { type: 'object', properties: { name: { type: 'string' } } },
      minInvest: money,
      maxInvest: money,
      targetAmount: money,
      raisedAmount: money,
      remainingAmount: money,
      fundedPercent: money,
      profitPercent: money,
      durationDays: { type: 'integer' },
      exampleReturn: { type: 'object', description: '100 tk invest korle koto pabe', properties: { invest: money, receive: money, afterDays: { type: 'integer' } } },
      status: { type: 'string', enum: PRODUCT_STATUS },
      fundingEndsAt: { ...dt, type: ['string', 'null'] },
      frozen: { type: 'boolean' },
      openedAt: { ...dt, type: ['string', 'null'] },
      createdAt: dt,
    },
  },
  OwnerProduct: {
    type: 'object',
    description: 'Product + company/admin-er jonno extra (reserve, escrow, finance)',
    properties: {
      id: { type: 'string' },
      title: { type: 'string' },
      status: { type: 'string', enum: PRODUCT_STATUS },
      rejectReason: { type: ['string', 'null'] },
      atRisk: { type: 'boolean', description: 'Escrow-te payout-er taka kom' },
      frozen: { type: 'boolean' },
      reserveRequired: money,
      reserveAmount: money,
      releasedAmount: money,
      escrow: { ...money, description: 'Ei product-er escrow-te (admin-er kache hold) ekhon koto' },
      finance: {
        type: 'object',
        properties: {
          investorCount: { type: 'integer' },
          activeInvestments: { type: 'integer' },
          activePrincipal: money,
          obligations: { ...money, description: 'ACTIVE investment-er total payable' },
          escrow: money,
          shortfall: { ...money, description: 'obligations - escrow (company ke fund-repayment korte hobe)' },
          releasable: money,
          released: money,
          paidToInvestors: money,
          paidInvestments: { type: 'integer' },
          nextMaturityAt: { ...dt, type: ['string', 'null'] },
        },
      },
    },
  },
  ProductInvestor: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      user: { type: 'object', properties: { publicId: { type: 'string' }, username: { type: 'string' } } },
      amount: money,
      payable: money,
      status: { type: 'string', enum: ['ACTIVE', 'PAID', 'REFUNDED'] },
      startedAt: dt,
      maturesAt: dt,
      paidAt: { ...dt, type: ['string', 'null'] },
    },
  },
  Investment: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      product: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, image: { type: ['string', 'null'] }, company: { type: ['string', 'null'] } } },
      amount: { ...money, description: 'Principal' },
      profitAmount: money,
      payableAmount: { ...money, description: 'Maturity-te pabe (principal + profit)' },
      profitPercent: money,
      durationDays: { type: 'integer' },
      status: { type: 'string', enum: ['ACTIVE', 'PAID', 'REFUNDED'] },
      startedAt: dt,
      maturesAt: dt,
      paidAt: { ...dt, type: ['string', 'null'] },
      dayIndex: { type: 'integer', description: 'Koto din hoye geche (Day x / durationDays)' },
      progressPercent: { type: 'integer' },
      dailyAmount: { ...money, description: 'payable ÷ durationDays' },
      accruedSoFar: { ...money, description: 'Ekhon porjonto jomeche (hold, cash out kora jay na)' },
      remaining: money,
      next: { type: ['object', 'null'], properties: { amount: money, at: dt } },
      secondsToMaturity: { type: 'integer' },
    },
  },
  PortfolioSummary: {
    type: 'object',
    properties: {
      wallet: { type: 'object', properties: { available: money, pendingCashOut: money } },
      hold: {
        type: 'object',
        properties: {
          runningInvestments: { type: 'integer' },
          principal: money,
          accruedSoFar: money,
          payableAtMaturity: money,
          remaining: money,
          dailyIncrease: money,
          nextMaturityAt: { ...dt, type: ['string', 'null'] },
        },
      },
      accountTotal: { ...money, description: 'available + pendingCashOut + hold.accruedSoFar' },
      projectedTotal: { ...money, description: 'Shob maturity hole koto hobe' },
      lifetime: { type: 'object', properties: { investments: { type: 'integer' }, completed: { type: 'integer' }, totalReturned: money, profitEarned: money } },
      currency: { type: 'string' },
      serverTime: dt,
    },
  },
};
