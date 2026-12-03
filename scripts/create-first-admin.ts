/**
 * Prothom admin (admin docs 01). Shudhu jokhon kono admin nei.
 *   npm run admin:create-first -- --email arif@example.com --name Arif
 */
import 'dotenv/config';
import { prisma } from '../src/lib/prisma';
import { createInvite } from '../src/modules/staff/auth';
import { appUrl, record, systemActor } from '../src/modules/staff/core';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
};

async function main() {
  const email = arg('email')?.trim().toLowerCase();
  const name = arg('name')?.trim();
  if (!email?.includes('@') || !name) throw new Error('Usage: npm run admin:create-first -- --email <email> --name <name>');
  const { token } = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('staff:admins'))`;
    if (await tx.staffUser.count({ where: { kind: 'admin' } })) throw new Error('An admin already exists. Nothing changed.');
    const staff = await tx.staffUser.create({ data: { kind: 'admin', name, email } });
    const invite = await createInvite(tx, staff.id, null, 24 * 3_600_000);
    await record(tx, null, { action: 'admin.bootstrap', entity: 'StaffUser', entityId: staff.id, label: name }, systemActor('admin.bootstrap'));
    return invite;
  });
  console.log(`Invite link (24 hours):\n${appUrl('admin')}/invite/${token}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit();
  });
