/**
 * Phase 1-3 endpoint-er OpenAPI part (wallet, deposit, cash-out, company, admin finance).
 * openapi.ts e merge kora ache.
 */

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
const idParam = (what: string) => [{ name: 'id', in: 'path', required: true, description: `${what} id (UUID)`, schema: { type: 'string' } }];
const page = (statuses: string[]) => [
  { name: 'status', in: 'query', schema: { type: 'string', enum: statuses } },
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
  { name: 'cursor', in: 'query', description: 'Ager response-er `nextCursor`', schema: { type: 'string' } },
];
const paged = (item: string) => ({
  type: 'object',
  properties: { items: { type: 'array', items: ref(item) }, nextCursor: { type: ['string', 'null'] } },
});
const unauth = { '401': err('Login nai', 'UNAUTHORIZED', 'Missing bearer token'), '403': err('Role-er permission nai', 'FORBIDDEN', 'You do not have permission to do this') };

const sampleDeposit = {
  id: 'a1b2c3d4-0000-4000-8000-000000000001',
  amount: 500,
  method: 'BKASH',
  trxId: 'ABC123XYZ9',
  senderNumber: '+8801712345678',
  status: 'PENDING',
  rejectReason: null,
  note: null,
  reviewedAt: null,
  createdAt: '2026-11-14T10:00:00.000Z',
};
const sampleWithdraw = {
  id: 'a1b2c3d4-0000-4000-8000-000000000002',
  amount: 300,
  method: 'NAGAD',
  accountNumber: '01712345678',
  status: 'PENDING',
  payoutTrxId: null,
  rejectReason: null,
  reviewedAt: null,
  createdAt: '2026-11-14T11:00:00.000Z',
};
const sampleCompany = {
  id: 'a1b2c3d4-0000-4000-8000-000000000003',
  name: 'Apple Fresh Ltd',
  registrationNo: 'REG-12345',
  address: 'Mirpur 10, Dhaka',
  phone: '+8801712345678',
  description: 'Fresh fruit supplier',
  documents: ['https://example.com/trade-license.pdf'],
  status: 'PENDING',
  rejectReason: null,
  reviewedAt: null,
  createdAt: '2026-11-14T09:00:00.000Z',
  updatedAt: '2026-11-14T09:00:00.000Z',
};

export const moneyTags = [
  { name: 'Wallet', description: 'USER / COMPANY: balance ar taka-r hisab. Taka shob BDT (Taka), max 2 decimal.' },
  { name: 'Deposit', description: 'Cash in request (demo). Admin approve korle Available-e jog hoy.' },
  { name: 'Cash Out', description: 'Cash out request. Admin pay korle taka ber hoy.' },
  { name: 'Company', description: 'COMPANY apply kore, admin approve/reject kore' },
  { name: 'Admin Finance', description: 'Deposit/cash-out/company review, taka-r summary ar audit log' },
];

export const moneyPaths = {
  '/api/wallet': {
    get: {
      tags: ['Wallet'],
      operationId: 'getWallet',
      summary: 'Amar wallet',
      description:
        '- `available`: ekhon khoroch ba cash-out korar moto taka\n- `pendingCashOut`: cash-out request dewa, admin ekhono dey ni (lock)\n- `total`: duto-r jog',
      security: bearer,
      responses: {
        '200': { description: 'Wallet', content: json(ref('Wallet'), { available: 4000, pendingCashOut: 300, total: 4300, currency: 'BDT' }) },
        ...unauth,
      },
    },
  },
  '/api/wallet/ledger': {
    get: {
      tags: ['Wallet'],
      operationId: 'getLedger',
      summary: 'Amar taka-r hisab (notun age)',
      security: bearer,
      parameters: page([]).slice(1),
      responses: { '200': { description: 'Ledger', content: json(paged('LedgerEntry')) }, ...unauth },
    },
  },

  '/api/deposits': {
    post: {
      tags: ['Deposit'],
      operationId: 'createDeposit',
      summary: 'Cash in request',
      description:
        'User joto khushi (min 1 tk) deposit request korte pare. Kono company-r sathe connected na.\n\n`trxId` demo transaction id (6-40 letter/number), **ekbar use hole abar use kora jay na**. Admin approve korle `Available` balance-e jog hoy.',
      security: bearer,
      requestBody: body(ref('DepositRequestBody'), { amount: 500, method: 'BKASH', trxId: 'ABC123XYZ9', senderNumber: '01712345678' }),
      responses: {
        '201': { description: 'Request joma holo (PENDING)', content: json(ref('Deposit'), sampleDeposit) },
        '422': err('Validation', 'VALIDATION_FAILED', 'Please check the highlighted fields.'),
        '409': err('trxId age use hoyeche', 'TRX_ID_USED', 'This transaction ID was already submitted'),
        ...unauth,
      },
    },
    get: {
      tags: ['Deposit'],
      operationId: 'listMyDeposits',
      summary: 'Amar deposit request list',
      security: bearer,
      parameters: page(['PENDING', 'APPROVED', 'REJECTED']),
      responses: { '200': { description: 'List', content: json(paged('Deposit')) }, ...unauth },
    },
  },

  '/api/withdrawals': {
    post: {
      tags: ['Cash Out'],
      operationId: 'createWithdrawal',
      summary: 'Cash out request',
      description:
        'Min 100 tk. Taka **Available theke Pending cash out-e lock** hoy (tai double-spend hoy na). Ekshathe max 1 ta pending.\n\n' +
        'Running investment-er hold taka cash out kora jay na (shesh hole auto Available-e ashe).',
      security: bearer,
      requestBody: body(ref('WithdrawRequestBody'), { amount: 300, method: 'NAGAD', accountNumber: '01712345678' }),
      responses: {
        '201': { description: 'Request holo (PENDING)', content: json(ref('Withdrawal'), sampleWithdraw) },
        '400': err('Balance kom / validation', 'INSUFFICIENT_FUNDS', 'Insufficient balance'),
        '409': err('Ager pending ache', 'PENDING_EXISTS', 'You already have a pending cash-out request.'),
        ...unauth,
      },
    },
    get: {
      tags: ['Cash Out'],
      operationId: 'listMyWithdrawals',
      summary: 'Amar cash-out list',
      security: bearer,
      parameters: page(['PENDING', 'PAID', 'REJECTED', 'CANCELLED']),
      responses: { '200': { description: 'List', content: json(paged('Withdrawal')) }, ...unauth },
    },
  },
  '/api/withdrawals/{id}/cancel': {
    post: {
      tags: ['Cash Out'],
      operationId: 'cancelWithdrawal',
      summary: 'Pending cash-out cancel (taka Available-e fire ashe)',
      security: bearer,
      parameters: idParam('Cash-out request'),
      responses: {
        '200': { description: 'Cancelled', content: json(ref('Withdrawal'), { ...sampleWithdraw, status: 'CANCELLED' }) },
        '404': err('Nai / onner request', 'NOT_FOUND', 'Cash-out request not found'),
        '409': err('Ager-i review hoye geche', 'ALREADY_REVIEWED', 'Cash-out request is already PAID'),
        ...unauth,
      },
    },
  },

  '/api/legacy/company/apply': {
    post: {
      tags: ['Company'],
      operationId: 'applyCompany',
      summary: 'Company hoyar jonno apply (COMPANY role)',
      description: 'Admin approve korle company listing korte parbe. `REJECTED` hole abar apply (update) kora jay.',
      security: bearer,
      requestBody: body(ref('CompanyApplyBody'), {
        name: 'Apple Fresh Ltd',
        registrationNo: 'REG-12345',
        address: 'Mirpur 10, Dhaka',
        phone: '01712345678',
        description: 'Fresh fruit supplier',
        documents: ['https://example.com/trade-license.pdf'],
      }),
      responses: {
        '201': { description: 'Apply holo (PENDING)', content: json(ref('Company'), sampleCompany) },
        '409': err('Ager-i approved', 'ALREADY_APPROVED', 'Your company is already APPROVED'),
        ...unauth,
      },
    },
  },
  '/api/legacy/company/me': {
    get: {
      tags: ['Company'],
      operationId: 'getMyCompany',
      summary: 'Amar company status',
      security: bearer,
      responses: { '200': { description: '`profile` null hole apply kori ni', content: json({ type: 'object', properties: { profile: { oneOf: [ref('Company'), { type: 'null' }] } } }, { profile: sampleCompany }) }, ...unauth },
    },
  },

  /* -------------------------------- admin -------------------------------- */
  '/api/legacy/admin/deposits': {
    get: {
      tags: ['Admin Finance'],
      operationId: 'adminListDeposits',
      summary: 'Deposit request queue (ADMIN, MODERATOR)',
      security: bearer,
      parameters: [...page(['PENDING', 'APPROVED', 'REJECTED']), { name: 'q', in: 'query', description: 'trxId / username / publicId', schema: { type: 'string' } }],
      responses: { '200': { description: 'List', content: json(paged('Deposit')) }, ...unauth },
    },
  },
  '/api/legacy/admin/deposits/{id}/approve': {
    post: {
      tags: ['Admin Finance'],
      operationId: 'adminApproveDeposit',
      summary: 'Deposit approve: user-er Available balance barbe (ADMIN)',
      security: bearer,
      parameters: idParam('Deposit'),
      requestBody: { required: false, content: json({ type: 'object', properties: { note: { type: 'string' } } }, { note: 'Verified' }) },
      responses: {
        '200': { description: 'Approved', content: json(ref('Deposit'), { ...sampleDeposit, status: 'APPROVED' }) },
        '404': err('Nai', 'NOT_FOUND', 'Deposit request not found'),
        '409': err('Ager-i review', 'ALREADY_REVIEWED', 'Deposit is already APPROVED'),
        ...unauth,
      },
    },
  },
  '/api/legacy/admin/deposits/{id}/reject': {
    post: {
      tags: ['Admin Finance'],
      operationId: 'adminRejectDeposit',
      summary: 'Deposit reject (ADMIN)',
      security: bearer,
      parameters: idParam('Deposit'),
      requestBody: body({ type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } }, { reason: 'Transaction ID not found' }),
      responses: { '200': { description: 'Rejected', content: json(ref('Deposit'), { ...sampleDeposit, status: 'REJECTED', rejectReason: 'Transaction ID not found' }) }, ...unauth },
    },
  },
  '/api/legacy/admin/withdrawals': {
    get: {
      tags: ['Admin Finance'],
      operationId: 'adminListWithdrawals',
      summary: 'Cash-out request queue (ADMIN, MODERATOR)',
      security: bearer,
      parameters: [...page(['PENDING', 'PAID', 'REJECTED', 'CANCELLED']), { name: 'q', in: 'query', description: 'username / publicId', schema: { type: 'string' } }],
      responses: { '200': { description: 'List', content: json(paged('Withdrawal')) }, ...unauth },
    },
  },
  '/api/legacy/admin/withdrawals/{id}/pay': {
    post: {
      tags: ['Admin Finance'],
      operationId: 'adminPayWithdrawal',
      summary: 'Cash-out paid (demo-te taka dilo) (ADMIN)',
      description: 'User-er locked taka system theke ber hoye jay. `trxId` = admin-er payout transaction id.',
      security: bearer,
      parameters: idParam('Cash-out request'),
      requestBody: body({ type: 'object', required: ['trxId'], properties: { trxId: { type: 'string' } } }, { trxId: 'PAYOUT12345' }),
      responses: { '200': { description: 'Paid', content: json(ref('Withdrawal'), { ...sampleWithdraw, status: 'PAID', payoutTrxId: 'PAYOUT12345' }) }, '409': err('Ager-i review', 'ALREADY_REVIEWED', 'Cash-out request is already PAID'), ...unauth },
    },
  },
  '/api/legacy/admin/withdrawals/{id}/reject': {
    post: {
      tags: ['Admin Finance'],
      operationId: 'adminRejectWithdrawal',
      summary: 'Cash-out reject: taka user-er Available-e fire jay (ADMIN)',
      security: bearer,
      parameters: idParam('Cash-out request'),
      requestBody: body({ type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } }, { reason: 'Wrong account number' }),
      responses: { '200': { description: 'Rejected', content: json(ref('Withdrawal'), { ...sampleWithdraw, status: 'REJECTED', rejectReason: 'Wrong account number' }) }, ...unauth },
    },
  },
  '/api/legacy/admin/companies': {
    get: {
      tags: ['Admin Finance'],
      operationId: 'adminListCompanies',
      summary: 'Company application list (ADMIN, MODERATOR)',
      security: bearer,
      parameters: [...page(['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED']), { name: 'q', in: 'query', description: 'company name / username', schema: { type: 'string' } }],
      responses: { '200': { description: 'List', content: json(paged('Company')) }, ...unauth },
    },
  },
  '/api/legacy/admin/companies/{id}': {
    get: {
      tags: ['Admin Finance'],
      operationId: 'adminGetCompany',
      summary: 'Company-r puro info (ADMIN, MODERATOR)',
      security: bearer,
      parameters: idParam('Company'),
      responses: { '200': { description: 'Company', content: json(ref('Company'), sampleCompany) }, '404': err('Nai', 'NOT_FOUND', 'Company not found'), ...unauth },
    },
    patch: {
      tags: ['Admin Finance'],
      operationId: 'adminUpdateCompany',
      summary: 'Company profile & owner account edit (shudhu ADMIN)',
      description: 'Company name, registrationNo, address, phone, description, documents, status ba owner user credentials edit kora jay.',
      security: bearer,
      parameters: idParam('Company'),
      requestBody: body(
        {
          type: 'object',
          properties: {
            name: { type: 'string', example: 'Green Agro Ltd' },
            registrationNo: { type: 'string', example: 'REG-99999' },
            address: { type: 'string', example: 'Banani, Dhaka' },
            phone: { type: 'string', example: '01712000000' },
            description: { type: 'string', example: 'Updated company description' },
            documents: { type: 'array', items: { type: 'string' } },
            status: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'] },
            rejectReason: { type: 'string' },
            ownerUsername: { type: 'string', example: 'green_agro_owner' },
            ownerMobile: { type: 'string', example: '01712000000' },
            ownerStatus: { type: 'string', enum: ['ACTIVE', 'SUSPENDED'] },
          },
        },
        { name: 'Green Agro Ltd', address: 'Banani, Dhaka' }
      ),
      responses: {
        '200': { description: 'Updated company profile' },
        '403': err('Permission nai', 'FORBIDDEN', 'You do not have permission to do this'),
        '404': err('Company nai', 'NOT_FOUND', 'Company not found'),
        '409': err('Conflict', 'REGISTRATION_NO_TAKEN', 'Registration number or username already in use'),
      },
    },
  },
  '/api/legacy/admin/companies/{id}/reset-password': {
    post: {
      tags: ['Admin Finance'],
      operationId: 'adminResetCompanyPassword',
      summary: 'Company password reset (shudhu ADMIN)',
      description: 'Company owner credentials vule gele admin notun password set kore dite pare, ba empty pathale auto-generated temporary password set hobe.',
      security: bearer,
      parameters: idParam('Company'),
      requestBody: {
        required: false,
        content: json(
          {
            type: 'object',
            properties: {
              newPassword: { type: 'string', minLength: 8, example: 'CompanyPass123' },
            },
          },
          { newPassword: 'CompanyPass123' }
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
              companyName: { type: 'string' },
              username: { type: 'string' },
              newPassword: { type: 'string' },
            },
          }, { success: true, message: 'Company password reset successfully.', companyName: 'Green Agro Ltd', username: 'green_agro', newPassword: 'Reset@918234' }),
        },
        '403': err('Permission nai', 'FORBIDDEN', 'You do not have permission to do this'),
        '404': err('Company nai', 'NOT_FOUND', 'Company not found'),
      },
    },
  },
  '/api/legacy/admin/companies/{id}/adjust-balance': {
    post: {
      tags: ['Admin Finance'],
      operationId: 'adminAdjustCompanyBalance',
      summary: 'Company wallet balance adjust / update (shudhu ADMIN)',
      description: 'Company report/problem solve korar jonno wallet available balance CREDIT (jog), DEBIT (kata) ba SET (direct balance set) kora jay. Double-entry ledger entry create hobe.',
      security: bearer,
      parameters: idParam('Company'),
      requestBody: body(
        {
          type: 'object',
          required: ['action', 'amount', 'reason'],
          properties: {
            action: { type: 'string', enum: ['CREDIT', 'DEBIT', 'SET'], description: 'CREDIT, DEBIT, or SET' },
            amount: { type: 'number', minimum: 0, description: 'Amount in Taka (2 decimal max)' },
            reason: { type: 'string', minLength: 3, description: 'Adjustment reason for audit log' },
          },
        },
        { action: 'CREDIT', amount: 5000, reason: 'Special project grant compensation' }
      ),
      responses: {
        '200': {
          description: 'Balance adjusted successfully',
          content: json({
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              message: { type: 'string' },
              companyName: { type: 'string' },
              wallet: ref('WalletSummary'),
            },
          }),
        },
        '400': err('Insufficient funds / invalid amount', 'INSUFFICIENT_FUNDS', 'Insufficient balance'),
        '403': err('Permission nai', 'FORBIDDEN', 'You do not have permission to do this'),
        '404': err('Company nai', 'NOT_FOUND', 'Company not found'),
      },
    },
  },
  '/api/legacy/admin/companies/{id}/approve': {
    post: {
      tags: ['Admin Finance'],
      operationId: 'adminApproveCompany',
      summary: 'Company approve (ADMIN)',
      security: bearer,
      parameters: idParam('Company'),
      responses: { '200': { description: 'Approved', content: json(ref('Company'), { ...sampleCompany, status: 'APPROVED' }) }, '409': err('PENDING na', 'INVALID_STATE', 'Company is APPROVED, cannot approved'), ...unauth },
    },
  },
  '/api/legacy/admin/companies/{id}/reject': {
    post: {
      tags: ['Admin Finance'],
      operationId: 'adminRejectCompany',
      summary: 'Company reject (ADMIN)',
      security: bearer,
      parameters: idParam('Company'),
      requestBody: body({ type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } }, { reason: 'Documents unclear' }),
      responses: { '200': { description: 'Rejected', content: json(ref('Company'), { ...sampleCompany, status: 'REJECTED', rejectReason: 'Documents unclear' }) }, ...unauth },
    },
  },
  '/api/legacy/admin/companies/{id}/suspend': {
    post: {
      tags: ['Admin Finance'],
      operationId: 'adminSuspendCompany',
      summary: 'Approved company suspend (ADMIN)',
      security: bearer,
      parameters: idParam('Company'),
      requestBody: body({ type: 'object', required: ['reason'], properties: { reason: { type: 'string' } } }, { reason: 'Suspicious activity' }),
      responses: { '200': { description: 'Suspended', content: json(ref('Company'), { ...sampleCompany, status: 'SUSPENDED' }) }, ...unauth },
    },
  },
  '/api/legacy/admin/companies/{id}/reactivate': {
    post: {
      tags: ['Admin Finance'],
      operationId: 'adminReactivateCompany',
      summary: 'Suspended company abar approved (ADMIN)',
      security: bearer,
      parameters: idParam('Company'),
      responses: { '200': { description: 'Approved', content: json(ref('Company'), { ...sampleCompany, status: 'APPROVED' }) }, ...unauth },
    },
  },
  '/api/legacy/admin/finance/summary': {
    get: {
      tags: ['Admin Finance'],
      operationId: 'adminFinanceSummary',
      summary: 'Shob taka-r hisab + `balanced` check (ADMIN, MODERATOR)',
      description: '`balanced: true` mane (shob approved deposit) - (shob paid cash-out) = (shob wallet-er available + pending cash out + shob product escrow).',
      security: bearer,
      responses: {
        '200': {
          description: 'Summary',
          content: json(ref('FinanceSummary'), {
            totalDeposited: 5000,
            totalPaidOut: 300,
            inWalletsAvailable: 4400,
            inWalletsPendingCashOut: 300,
            wallets: 3,
            pending: { deposits: { count: 2, amount: 800 }, cashOuts: { count: 1, amount: 300 }, companies: 1 },
            balanced: true,
          }),
        },
        ...unauth,
      },
    },
  },
  '/api/legacy/admin/finance/users/{id}/wallet': {
    get: {
      tags: ['Admin Finance'],
      operationId: 'adminUserWallet',
      summary: 'Je-kono user/company-er wallet + ledger (ADMIN, MODERATOR)',
      security: bearer,
      parameters: [...idParam('User'), ...page([]).slice(1)],
      responses: { '200': { description: 'Wallet + ledger' }, '404': err('Nai', 'NOT_FOUND', 'User not found'), ...unauth },
    },
  },
  '/api/legacy/admin/finance/audit': {
    get: {
      tags: ['Admin Finance'],
      operationId: 'adminAuditLog',
      summary: 'Audit log: kon admin ki korse (ADMIN)',
      security: bearer,
      parameters: [
        { name: 'action', in: 'query', description: 'e.g. DEPOSIT_APPROVED', schema: { type: 'string' } },
        { name: 'entity', in: 'query', description: 'e.g. DepositRequest', schema: { type: 'string' } },
        ...page([]).slice(1),
      ],
      responses: { '200': { description: 'Audit entries' }, ...unauth },
    },
  },
};

const method = { type: 'string', enum: ['BKASH', 'NAGAD', 'ROCKET', 'BANK'] };

export const moneySchemas = {
  Wallet: {
    type: 'object',
    properties: {
      available: { type: 'number', description: 'Khoroch / cash-out korar moto taka' },
      pendingCashOut: { type: 'number', description: 'Cash-out request-e atka taka' },
      total: { type: 'number' },
      currency: { type: 'string', enum: ['BDT'] },
    },
  },
  LedgerEntry: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      type: { type: 'string', enum: ['DEPOSIT', 'WITHDRAW_LOCK', 'WITHDRAW_RELEASE', 'WITHDRAW_PAID', 'INVEST', 'INVEST_PAYOUT', 'INVEST_REFUND', 'RESERVE_LOCK', 'RESERVE_RETURN', 'REPAYMENT_FUND', 'FUND_RELEASE', 'ESCROW_RETURN'] },
      productId: { type: ['string', 'null'] },
      amount: { type: 'number' },
      from: { type: 'string', enum: ['EXTERNAL', 'AVAILABLE', 'PENDING_CASH_OUT', 'ESCROW'] },
      to: { type: 'string', enum: ['EXTERNAL', 'AVAILABLE', 'PENDING_CASH_OUT', 'ESCROW'] },
      refType: { type: ['string', 'null'] },
      refId: { type: ['string', 'null'] },
      memo: { type: ['string', 'null'] },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },
  DepositRequestBody: {
    type: 'object',
    required: ['amount', 'method', 'trxId'],
    properties: {
      amount: { type: 'number', minimum: 1, description: 'Taka, max 2 decimal' },
      method,
      trxId: { type: 'string', minLength: 6, maxLength: 40 },
      senderNumber: { type: 'string' },
    },
  },
  Deposit: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      amount: { type: 'number' },
      method,
      trxId: { type: 'string' },
      senderNumber: { type: ['string', 'null'] },
      status: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED'] },
      rejectReason: { type: ['string', 'null'] },
      note: { type: ['string', 'null'] },
      reviewedAt: { type: ['string', 'null'], format: 'date-time' },
      createdAt: { type: 'string', format: 'date-time' },
      user: { type: 'object', description: 'Shudhu admin list-e', properties: { id: { type: 'string' }, publicId: { type: 'string' }, username: { type: 'string' }, role: ref('Role') } },
    },
  },
  WithdrawRequestBody: {
    type: 'object',
    required: ['amount', 'method', 'accountNumber'],
    properties: { amount: { type: 'number', minimum: 100 }, method, accountNumber: { type: 'string' } },
  },
  Withdrawal: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      amount: { type: 'number' },
      method,
      accountNumber: { type: 'string' },
      status: { type: 'string', enum: ['PENDING', 'PAID', 'REJECTED', 'CANCELLED'] },
      payoutTrxId: { type: ['string', 'null'] },
      rejectReason: { type: ['string', 'null'] },
      reviewedAt: { type: ['string', 'null'], format: 'date-time' },
      createdAt: { type: 'string', format: 'date-time' },
      user: { type: 'object', description: 'Shudhu admin list-e', properties: { id: { type: 'string' }, publicId: { type: 'string' }, username: { type: 'string' }, role: ref('Role') } },
    },
  },
  CompanyApplyBody: {
    type: 'object',
    required: ['name', 'address'],
    properties: {
      name: { type: 'string' },
      registrationNo: { type: 'string' },
      address: { type: 'string' },
      phone: { type: 'string' },
      description: { type: 'string' },
      documents: { type: 'array', maxItems: 5, items: { type: 'string', format: 'uri' } },
    },
  },
  Company: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      registrationNo: { type: ['string', 'null'] },
      address: { type: 'string' },
      phone: { type: ['string', 'null'] },
      description: { type: ['string', 'null'] },
      documents: { type: 'array', items: { type: 'string' } },
      status: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'] },
      rejectReason: { type: ['string', 'null'] },
      reviewedAt: { type: ['string', 'null'], format: 'date-time' },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    },
  },
  FinanceSummary: {
    type: 'object',
    properties: {
      totalDeposited: { type: 'number' },
      totalPaidOut: { type: 'number' },
      inWalletsAvailable: { type: 'number' },
      inWalletsPendingCashOut: { type: 'number' },
      inEscrow: { type: 'number', description: 'Admin-er kache hold kora (product escrow)' },
      wallets: { type: 'integer' },
      pending: { type: 'object' },
      balanced: { type: 'boolean', description: 'false hole taka-r hisab-e gorbor' },
    },
  },
};
