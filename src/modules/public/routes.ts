/**
 * Investor website-er public page, `/api`-er niche (docs/backend-docs/10-auth-public.md, endpoint 9-15).
 * Data ar logic `modules/vestora/`-er (/v1-er sathe ek-i); alada shudhu:
 *  - data room-er login cookie noy, `Authorization: Bearer` (auth module-er User)
 *  - /live-e na-thaka field `null` (rule 4)
 * Ei router-er ApiError global errorHandler dhore, tai error shape doc-er moto.
 */
import { Router } from 'express';
import { authenticate, findUser, type AuthUser } from '../../middleware/auth';
import { applicationsRouter } from '../vestora/company/applications';
import { publicCache } from '../vestora/core/http';
import { homeRouter, liveSnapshot } from '../vestora/home/routes';
import { createOpportunitiesRouter } from '../vestora/opportunities/routes';

const viewer = (user: AuthUser) => ({ id: user.id, kycApproved: user.kycStatus === 'approved' });

const opportunitiesRouter = createOpportunitiesRouter({
  find: async (req) => {
    const user = await findUser(req);
    return user && viewer(user);
  },
  required: authenticate,
  current: (req) => viewer(req.auth!),
  vary: 'Origin, Authorization',
});

export const publicSiteRouter = Router();

// 12. GET /live  (homeRouter-er /live-er AGE, tai eta-i chole)
publicSiteRouter.get('/live', publicCache(5), async (_req, res) => {
  const live = await liveSnapshot();
  res.json({ ...live, events: live.events.map((event) => ({ investorCity: null, amountCents: null, text: null, ...event })) });
});

publicSiteRouter.use('/opportunities', opportunitiesRouter); // 9-11
publicSiteRouter.use(homeRouter); // 13 /stats, 14 /platform
publicSiteRouter.use('/companies/applications', applicationsRouter); // 15
