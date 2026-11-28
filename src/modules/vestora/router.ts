/**
 * Vestora API: base URL /v1 (spec: https://api.vestora.example/v1).
 * Purono /api route theke puro alada: nijer CORS, cookie session, error shape.
 */
import { Router } from 'express';
import { vAuthRouter, vMeRouter } from './auth/routes';
import { companyAccountRouter } from './company/account';
import { applicationsRouter } from './company/applications';
import { invitationsRouter } from './company/invitations';
import { v1ErrorHandler, v1NotFound } from './core/errors';
import { generalLimit, originGuard } from './core/http';
import { filesRouter } from './core/storage';
import { homeRouter } from './home/routes';
import { opportunitiesRouter } from './opportunities/routes';

export const v1Router = Router();

v1Router.use(generalLimit, originGuard);
v1Router.use('/auth', vAuthRouter);
v1Router.use('/me', vMeRouter);
v1Router.use('/opportunities', opportunitiesRouter);
v1Router.use(homeRouter); // /live, /stats, /platform
v1Router.use('/companies/applications', applicationsRouter);
v1Router.use('/company-invitations', invitationsRouter);
v1Router.use('/company', companyAccountRouter);
v1Router.use('/files', filesRouter); // signed download link
v1Router.use(v1NotFound);

export { v1ErrorHandler };
