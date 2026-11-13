/**
 * Prothom ADMIN account banay (database e direct).
 *
 * Usage:
 *   npm run admin:create -- --username=superadmin --mobile=01700000000
 *   npm run admin:create -- --username=superadmin --mobile=01700000000 --password='MyStrongPass1'
 *
 * --password na dile random password banay ar ekbar-i print kore. Seta save kore rakho.
 */
import 'dotenv/config';
import { randomBytes, randomInt } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/lib/password';
import { mobileField, passwordField, usernameField } from '../src/modules/auth/schema';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

async function main() {
  const rawUsername = arg('username');
  const rawMobile = arg('mobile');
  if (!rawUsername || !rawMobile) {
    console.error('Usage: npm run admin:create -- --username=<name> --mobile=<01XXXXXXXXX> [--password=<pass>]');
    process.exit(1);
  }
  const username = usernameField.parse(rawUsername);
  const mobile = mobileField.parse(rawMobile);
  const generated = !arg('password');
  const password = arg('password') ?? `${randomBytes(9).toString('base64url')}${randomInt(10, 99)}`;
  passwordField.parse(password);

  const prisma = new PrismaClient();
  try {
    const exists = await prisma.user.findFirst({ where: { OR: [{ username }, { mobile }] } });
    if (exists) {
      console.error('Username ba mobile already ache.');
      process.exit(1);
    }
    const user = await prisma.user.create({
      data: {
        publicId: String(randomInt(1_000_000_000, 10_000_000_000)),
        username,
        mobile,
        passwordHash: await hashPassword(password),
        role: 'ADMIN',
        status: 'ACTIVE',
        mobileVerifiedAt: new Date(),
      },
    });
    console.log('Admin created:', { id: user.id, publicId: user.publicId, username, mobile });
    if (generated) console.log('Password (ekbar-i dekhano hocche, save koro):', password);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
