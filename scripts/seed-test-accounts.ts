/**
 * Test er jonno 4 role-er 4 ta account banay (ADMIN, MODERATOR, COMPANY, USER).
 * Random password ekbar-i print hoy. Already thakle skip kore.
 *
 *   npm run seed:test
 *
 * Production e chalaio na ba kaj shesh hole ei account gulo delete koro.
 */
import 'dotenv/config';
import { randomBytes, randomInt } from 'node:crypto';
import { PrismaClient, type Role } from '@prisma/client';
import { hashPassword } from '../src/lib/password';

const accounts: { username: string; mobile: string; role: Role }[] = [
  { username: 'test_admin', mobile: '+8801700000001', role: 'ADMIN' },
  { username: 'test_moderator', mobile: '+8801700000002', role: 'MODERATOR' },
  { username: 'test_company', mobile: '+8801700000003', role: 'COMPANY' },
  { username: 'test_user', mobile: '+8801700000004', role: 'USER' },
];

const newPassword = () => `${randomBytes(7).toString('base64url')}${randomInt(10, 99)}`;

async function main() {
  const prisma = new PrismaClient();
  try {
    const rows: Record<string, string>[] = [];
    for (const a of accounts) {
      const exists = await prisma.user.findFirst({ where: { OR: [{ username: a.username }, { mobile: a.mobile }] } });
      if (exists) {
        rows.push({ role: a.role, username: a.username, password: '(already exists, skipped)' });
        continue;
      }
      const password = newPassword();
      await prisma.user.create({
        data: {
          publicId: String(randomInt(1_000_000_000, 10_000_000_000)),
          username: a.username,
          mobile: a.mobile,
          passwordHash: await hashPassword(password),
          role: a.role,
          status: 'ACTIVE',
          mobileVerifiedAt: new Date(),
        },
      });
      rows.push({ role: a.role, username: a.username, password });
    }
    console.table(rows);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
