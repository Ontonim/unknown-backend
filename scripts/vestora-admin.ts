/**
 * Vestora analyst command (DATABASE_URL er database-e chole):
 *
 *   npm run vestora:admin -- invite --reference=APP-2026-0001 --analyst-name="Farhan Rahman" --analyst-email=farhan@vestora.example
 *   npm run vestora:admin -- kyc --email=test.investor@example.com --status=approved
 *   npm run vestora:admin -- document --reference=APP-2026-0001 --type=audited_accounts --status=needs_changes --note="Signature page nai"
 *   npm run vestora:admin -- application --reference=APP-2026-0001 --stage=diligence --note="Financial review in progress"
 *   npm run vestora:admin -- application --reference=APP-2026-0001 --status=declined --decline-stage=financial_review --decline-reason="..."
 *   npm run vestora:admin -- application --reference=APP-2026-0001 --status=approved --opportunity=northwind-agritech
 */
import 'dotenv/config';
import { parseArgs } from 'node:util';
import {
  PrismaClient,
  VApplicationStatus,
  VCompanyDocType,
  VKycStatus,
  VTrackerStage,
} from '@prisma/client';
import { inviteCompany, reviewDocument, setKycStatus, updateApplication } from '../src/modules/vestora/analyst';

const { values: v, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    reference: { type: 'string' },
    email: { type: 'string' },
    status: { type: 'string' },
    type: { type: 'string' },
    note: { type: 'string' },
    stage: { type: 'string' },
    opportunity: { type: 'string' },
    'analyst-name': { type: 'string' },
    'analyst-email': { type: 'string' },
    'decline-stage': { type: 'string' },
    'decline-reason': { type: 'string' },
  },
});

function need(name: keyof typeof v): string {
  const value = v[name];
  if (!value) throw new Error(`--${name} lagbe`);
  return value;
}
function pick<T extends string>(values: Record<string, T>, value: string, name: string): T {
  if (!Object.values(values).includes(value as T)) {
    throw new Error(`--${name} er allowed value: ${Object.values(values).join(', ')}`);
  }
  return value as T;
}

async function main() {
  const db = new PrismaClient();
  try {
    switch (positionals[0]) {
      case 'invite': {
        const r = await inviteCompany(db, need('reference'), {
          analystName: v['analyst-name'],
          analystEmail: v['analyst-email'],
        });
        console.log(`Invite (${r.email}), expires ${r.expiresAt.toISOString()}\n${r.link}`);
        break;
      }
      case 'kyc':
        await setKycStatus(db, need('email'), pick(VKycStatus, need('status'), 'status'));
        console.log('KYC status updated');
        break;
      case 'document': {
        const status = need('status');
        if (status !== 'accepted' && status !== 'needs_changes') throw new Error('--status: accepted ba needs_changes');
        await reviewDocument(db, need('reference'), pick(VCompanyDocType, need('type'), 'type'), status, v.note);
        console.log('Document reviewed');
        break;
      }
      case 'application': {
        const a = await updateApplication(db, need('reference'), {
          status: v.status ? pick(VApplicationStatus, v.status, 'status') : undefined,
          stage: v.stage ? pick(VTrackerStage, v.stage, 'stage') : undefined,
          note: v.note,
          analystName: v['analyst-name'],
          analystEmail: v['analyst-email'],
          declineStage: v['decline-stage'],
          declineReason: v['decline-reason'],
          opportunitySlug: v.opportunity,
        });
        console.log(`${a.reference}: status=${a.status}, stage=${a.currentStage}`);
        break;
      }
      default:
        throw new Error('Command: invite | kyc | document | application');
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
