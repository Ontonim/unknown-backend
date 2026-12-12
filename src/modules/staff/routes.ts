/** `/api/admin` ar `/api/company` (staff session) */
import { Router } from 'express';
import { adminPayoutsRouter, adminPlanInvestmentsRouter, adminSalesRouter, adminTestRouter } from '../invest/admin';
import { adminCryptoWithdrawalsRouter, adminNetworksRouter } from '../investor-wallet/admin';
import { adminKycRouter } from '../kyc/admin';
import { adminMessagesRouter } from '../notifications/admin';
import { adminsRouter, sendAuditLog } from './admins';
import { adminApplicationsRouter, adminCompaniesStaffRouter, companyProfileRouter, companyTeamRouter } from './companies';
import { companyFilesRouter } from './files';
import { adminContentRouter, companyQuestionsRouter, companyUpdatesRouter } from './content';
import { adminUnitValueRouter, salesRouter, testSalesRouter } from './sales';
import { adminProductsStaffRouter, companyProductsStaffRouter } from './products';
import { adminRoundsRouter } from './rounds';
import { adminRequestsRouter, campaignRouter, companyRequestsRouter } from './requests';
import { adminOnly, companyContext, permit, staffAuth } from './core';
import { adminDepositsRouter } from './deposits';
import { adminInvestmentsRouter } from './investments';
import { adminActAsRouter, adminInvestorsRouter, testKycRouter } from './investors';
import { adminDashboardRouter, adminEmergencyRouter, adminInboxRouter, adminSettingsRouter, companyDashboardRouter } from './settings';
import { adminFundingRouter, adminTreasuryRouter, companyFundingRouter } from './treasury';
import { companyNotificationsRouter } from '../notifications/company';
import { adminOverviewRouter } from './overview';
import { adminTeamsRouter } from '../teams/admin';
import { adminTreasuryWalletsRouter } from '../tron/admin';

export const staffAdminRouter = Router(); // /api/admin
staffAdminRouter.use(staffAuth, adminOnly);
staffAdminRouter.use('/admins', adminsRouter);
staffAdminRouter.get('/audit-log', permit('audit.read'), (req, res) => sendAuditLog(req, res, null));
staffAdminRouter.use('/applications', adminApplicationsRouter);
staffAdminRouter.use('/companies', adminCompaniesStaffRouter);
staffAdminRouter.use('/companies', adminFundingRouter);
staffAdminRouter.use('/investors', adminInvestorsRouter);
staffAdminRouter.use('/teams', adminTeamsRouter); // investor team
staffAdminRouter.use('/act-as', adminActAsRouter);
staffAdminRouter.use('/deposits', adminDepositsRouter);
staffAdminRouter.use('/treasury', adminTreasuryRouter);
staffAdminRouter.use('/treasury-wallets', adminTreasuryWalletsRouter);
staffAdminRouter.use('/settings', adminSettingsRouter);
staffAdminRouter.use('/emergency', adminEmergencyRouter);
staffAdminRouter.use('/dashboard', adminDashboardRouter);
staffAdminRouter.use('/overview', adminOverviewRouter);
staffAdminRouter.use('/inbox', adminInboxRouter);
staffAdminRouter.use('/kyc', adminKycRouter);
staffAdminRouter.use('/withdrawals', adminCryptoWithdrawalsRouter);
staffAdminRouter.use('/settings/networks', adminNetworksRouter);
staffAdminRouter.use('/investments', adminInvestmentsRouter);
staffAdminRouter.use('/investments', adminPlanInvestmentsRouter);
staffAdminRouter.use('/payouts', adminPayoutsRouter);
staffAdminRouter.use('/products', adminProductsStaffRouter);
staffAdminRouter.use('/products', adminRoundsRouter); // A125, A126 funding round
staffAdminRouter.use('/products', adminSalesRouter);
staffAdminRouter.use('/products', adminUnitValueRouter);
staffAdminRouter.use('/content', adminContentRouter);
staffAdminRouter.use('/requests', adminRequestsRouter);
staffAdminRouter.use('/messages', adminMessagesRouter);
staffAdminRouter.use('/test', adminTestRouter);
staffAdminRouter.use('/test/products', testSalesRouter); // A106 (test na hole adminTestRouter-e 404)
staffAdminRouter.use('/test/kyc', testKycRouter); // A107

export const staffCompanyRouter = Router(); // /api/company
staffCompanyRouter.use(staffAuth, companyContext);
staffCompanyRouter.use('/dashboard', companyDashboardRouter);
staffCompanyRouter.use('/funding', companyFundingRouter);
staffCompanyRouter.use('/notifications', companyNotificationsRouter); // 0016: bell
staffCompanyRouter.use('/profile', companyProfileRouter);
staffCompanyRouter.use('/team', companyTeamRouter);
staffCompanyRouter.use('/files', companyFilesRouter);
staffCompanyRouter.use('/products', companyProductsStaffRouter);
staffCompanyRouter.use('/products', campaignRouter);
staffCompanyRouter.use('/requests', companyRequestsRouter);
staffCompanyRouter.use('/products', salesRouter);
staffCompanyRouter.use('/products', companyUpdatesRouter);
staffCompanyRouter.use('/questions', companyQuestionsRouter);
staffCompanyRouter.get('/audit-log', permit('company.audit.read'), (req, res) => sendAuditLog(req, res, req.company!.id));
