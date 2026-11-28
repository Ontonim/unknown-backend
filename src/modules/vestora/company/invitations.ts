/** Endpoint 16-17: one-time company invite */
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../../lib/prisma';
import { hashPassword } from '../../../lib/password';
import { createRegistration } from '../auth/registration';
import { ApiError, parse } from '../core/errors';
import { iso, sha256 } from '../core/format';
import { limit, noStore } from '../core/http';
import { mustAccept, newPasswordField, phoneField, requiredText } from '../core/validators';

const acceptSchema = z.object({
  fullName: requiredText('Full name', 120, 2),
  phone: phoneField,
  password: newPasswordField,
  acceptedTerms: mustAccept('Please accept the terms.'),
});

async function usableInvitation(token: string) {
  const invite = await prisma.vInvitation.findUnique({
    where: { tokenHash: sha256(token) },
    include: { application: true },
  });
  if (!invite) throw new ApiError(404, 'invite_invalid', 'This invitation link is not valid.');
  if (invite.usedAt) throw new ApiError(409, 'invite_used', 'This invitation has already been used. Please sign in.');
  if (invite.expiresAt <= new Date()) {
    throw new ApiError(410, 'invite_expired', 'This invitation has expired. Ask your analyst for a new one.');
  }
  return invite;
}

export const invitationsRouter = Router();
invitationsRouter.use(noStore, limit('invite', 30, 600));

// 16. GET /company-invitations/{token}
invitationsRouter.get('/:token', async (req, res) => {
  const invite = await usableInvitation(String(req.params.token));
  res.json({ companyName: invite.application.companyName, email: invite.email, expiresAt: iso(invite.expiresAt) });
});

// 17. POST /company-invitations/{token}/accept  (er por endpoint 2 ar 3)
invitationsRouter.post('/:token/accept', async (req, res) => {
  const invite = await usableInvitation(String(req.params.token));
  const body = parse(acceptSchema, req.body);
  res.status(201).json(
    await createRegistration({
      accountType: 'company',
      fullName: body.fullName,
      entityName: invite.application.companyName,
      country: invite.application.country,
      email: invite.email,
      phone: body.phone,
      passwordHash: await hashPassword(body.password),
      acceptedRiskWarning: false,
      invitationId: invite.id,
    }),
  );
});
