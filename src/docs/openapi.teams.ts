/**
 * Investor team (TEAM_FEATURE_PLAN.md). Chhoto row; field-er shesh kotha unkown-client/docs/backend-docs/12-teams.md.
 * Investor screen-e team-er dollar nai (shudhu %); nijer reward /api/teams/rewards/mine-e dollar-e.
 */
import type { Row } from './openapi.market';

type Param = [string, 'path' | 'query' | 'header', string?];
const slug: Param = ['slug', 'path', 'demo-tigers'];
const username: Param = ['username', 'path', 'demo_team_sakib'];
const id: Param = ['id', 'path'];
const stepUp: Param = ['Step-Up-Token', 'header'];
const reason = { reason: 'Checked.' };

const TEAMS = 'Investor: team';
const ADMIN = 'Admin: investor team';

const investor: Row[] = [
  ['get', '/api/teams/me', 'Amar team (cycle, rank, shubidha shoho) ar khola invite / request', ''],
  ['get', '/api/teams/check-slug', 'Team username khali kina', '422', { params: [['slug', 'query', 'tigers']] }],
  ['post', '/api/teams', 'Team khola (KYC lage, ek jon ek team)', '409 already_in_team, slug_taken; 422', { body: { name: 'Tigers', slug: 'tigers', description: '' } }],
  ['post', '/api/teams/leave', 'Team chhara (204). Leader gele moderator / purono member leader', '404'],
  ['get', '/api/teams/{slug}', 'Team page: member (privacy onujayi), benefits, features (referrals, milestones), rank, moderatorLimit', '404', { params: [slug] }],
  ['patch', '/api/teams/{slug}', 'Leader: name, slug, description, memberVisibility, hideOnBoard', '403, 409 slug_taken, 422', { params: [slug], body: { hideOnBoard: true } }],
  ['put', '/api/teams/{slug}/logo', 'Leader: logo (PNG / JPEG / WebP, 2 MB)', '403, 413, 422', { params: [slug] }],
  ['post', '/api/teams/{slug}/close', 'Leader: team bondho (204)', '403', { params: [slug] }],
  ['get', '/api/teams/{slug}/queue', 'Leader / moderator: khola invite ar join request', '403', { params: [slug] }],
  ['post', '/api/teams/{slug}/search', 'Leader / moderator: puro mobile number ba username diye khoja', '403, 429', { params: [slug], body: { q: 'demo_team_ali' } }],
  ['post', '/api/teams/{slug}/invites', 'Leader / moderator: invite (Team rules-er meyad, default 24 ghonta)', '403, 409 investor_in_team, already_invited, already_requested', { params: [slug], body: { username: 'demo_team_ali' } }],
  ['post', '/api/teams/{slug}/join-requests', 'Investor: join chawa (age invite thakle shathe shathe join)', '409 already_requested, already_in_team; 429', { params: [slug] }],
  ['post', '/api/teams/join-requests/{id}/approve', 'Leader / moderator: request approve', '403, 409 request_gone', { params: [id] }],
  ['post', '/api/teams/join-requests/{id}/reject', 'Leader / moderator: request reject', '403, 409 request_gone', { params: [id] }],
  ['post', '/api/teams/join-requests/{id}/accept', 'Investor: invite accept', '409 request_gone, already_in_team', { params: [id] }],
  ['post', '/api/teams/join-requests/{id}/decline', 'Investor: invite na', '409 request_gone', { params: [id] }],
  ['post', '/api/teams/join-requests/{id}/cancel', 'Je pathiyeche: invite ba request ferot', '409 request_gone', { params: [id] }],
  ['delete', '/api/teams/{slug}/members/{username}', 'Leader / moderator: member remove', '403, 404', { params: [slug, username] }],
  ['patch', '/api/teams/{slug}/members/{username}', 'Leader: moderator banano ba sorano', '403, 409 moderator_limit', { params: [slug, username], body: { role: 'moderator' } }],
  ['post', '/api/teams/{slug}/leader', 'Leader: leadership onno member-ke', '403, 404', { params: [slug], body: { username: 'demo_team_mod' } }],
  // Dhap 2
  ['get', '/api/teams/{slug}/cycle', 'Cholte thaka cycle: % (dollar na). Leader / moderator: protyeker %, needPercent, canRemind', '403', { params: [slug] }],
  ['get', '/api/teams/{slug}/cycles', 'Puron hoye jawa cycle: myPercent, reward { status, ratePercent }', '403', { params: [slug] }],
  ['post', '/api/teams/{slug}/members/{username}/remind', 'Leader / moderator: pichhiye thaka member-ke Remind (din-e ekbar)', '403, 409 no_cycle, minimum_met, reminded_recently; 429', { params: [slug, username] }],
  ['get', '/api/teams/leaderboard', 'Live leaderboard (cycle puron, tarpor %). Hidden team "Hidden team"', '', { params: [['limit', 'query', '50']] }],
  ['get', '/api/teams/credit-preview', 'Invest screen: ei invest team-e koto gona hobe', '422', { params: [['amountCents', 'query', '100000'], ['lockHours', 'query', '720']] }],
  // Dhap 3
  ['get', '/api/teams/benefits', 'Amar team shubidha: feeWaiver (10+ active), active howar niyom', ''],
  ['get', '/api/teams/notification-settings', 'Team-er chhoto khobor (progress, rank, shubidha) on/off', ''],
  ['put', '/api/teams/notification-settings', 'Team-er chhoto khobor switch. Invite, role, reward-er khobor shob shomoy ashe', '422', { body: { teams: false } }],
  // Dhap 4, 5
  ['get', '/api/teams/rewards/mine', 'Amar reward-er bhag: pendingCents, paidCents, protita (kind cycle / milestone)', ''],
  ['get', '/api/teams/{slug}/milestones', 'Leader / moderator: milestone tab. Bondho thakle { enabled: false }; amount shudhu leader dekhe', '403', { params: [slug] }],
  ['get', '/api/teams/referrals', 'Amar referral link ar ke ke amar maddhome elo, koto commission pelam. Bondho thakle code ar link null', ''],
  ['get', '/api/teams/commissions/mine', 'Amar protita commission (leader: member-er labh-er 5%, member team-e thakle; recruiter default-e bondho), paid ba pending', ''],
];

const admin: Row[] = [
  ['get', '/api/admin/teams', 'Team list: khoja, filter, sort (cyclesCompleted, activeMembers ...)', '', { params: [['q', 'query', 'tigers'], ['sort', 'query', '-cyclesCompleted']] }],
  ['get', '/api/admin/teams/summary', 'Mot: active team, member, cycle, shubidha, ei mashe fee maaf', ''],
  ['get', '/api/admin/teams/{id}', 'Team detail: member, cycle (dollar shoho), benefits, rewards, khola request', '404', { params: [id] }],
  ['get', '/api/admin/teams/{id}/cycles', 'Cycle list (dollar, reward)', '', { params: [id] }],
  ['get', '/api/admin/teams/{id}/events', 'Team-er itihash', '', { params: [id] }],
  ['patch', '/api/admin/teams/{id}', 'Name, slug, description, privacy, hideOnBoard (karon shoho)', '409 slug_taken, 422', { params: [id], body: { name: 'Tigers', ...reason } }],
  ['post', '/api/admin/teams/{id}/remove-logo', 'Logo sorano', '', { params: [id], body: reason }],
  ['post', '/api/admin/teams/{id}/close', 'Team bondho (authenticator code)', '403 step_up_required', { params: [id, stepUp], body: reason }],
  ['post', '/api/admin/teams/{id}/members/{userId}/role', 'Moderator / member', '409 moderator_limit, is_leader', { params: [id, ['userId', 'path']], body: { role: 'moderator', ...reason } }],
  ['post', '/api/admin/teams/{id}/members/{userId}/make-leader', 'Notun leader', '409', { params: [id, ['userId', 'path']], body: reason }],
  ['post', '/api/admin/teams/{id}/members/{userId}/remove', 'Member remove', '', { params: [id, ['userId', 'path']], body: reason }],
  ['post', '/api/admin/teams/{id}/invites', 'Invite (investor nije accept kore)', '409', { params: [id], body: { username: 'demo_team_ali', ...reason } }],
  ['post', '/api/admin/teams/{id}/requests/{requestId}/approve', 'Join request approve', '409 request_gone', { params: [id, ['requestId', 'path']], body: reason }],
  ['post', '/api/admin/teams/{id}/requests/{requestId}/reject', 'Join request reject', '409 request_gone', { params: [id, ['requestId', 'path']], body: reason }],
  ['post', '/api/admin/teams/{id}/requests/{requestId}/cancel', 'Invite ba request cancel', '409 request_gone', { params: [id, ['requestId', 'path']], body: reason }],
  // Dhap 4: reward queue
  ['get', '/api/admin/teams/rewards', 'Reward queue (default pending): protyeker bhag, summary { reserveCents, pendingCents, reserveCoversAll }', '', { params: [['status', 'query', 'pending'], ['teamId', 'query']] }],
  ['get', '/api/admin/teams/rewards/{rewardId}', 'Ekta reward: canApprove (reserve jothesto kina)', '404', { params: [['rewardId', 'path']] }],
  ['post', '/api/admin/teams/rewards/{rewardId}/approve', 'Approve: protyeker bhag wallet-e (profit), ledger team_reward', '403 step_up_required, 409 reserve_low, already_decided', { params: [['rewardId', 'path'], stepUp], body: reason }],
  ['post', '/api/admin/teams/rewards/approve', 'Ekshathe onekgulo (<= 50): results[] protitar', '403 step_up_required, 422', { params: [stepUp], body: { ids: ['<rewardId>'], ...reason } }],
  ['post', '/api/admin/teams/rewards/{rewardId}/reject', 'Reject: karon investor-ra pay; cycle puron-i thake', '409 already_decided, 422', { params: [['rewardId', 'path']], body: { reason: 'The same money was moved around.' } }],
  // Dhap 6: Team rules
  ['get', '/api/admin/settings/team-rules', 'Team rules: { rules, defaults, appliesTo: new_cycles }', ''],
  ['put', '/api/admin/settings/team-rules', 'Team rules bodol: shudhu pathano field bodlay, karon AuditLog-e. Notun cycle theke khate', '403 step_up_required, 422', { params: [stepUp], body: { commissionEnabled: true, recruiterPercent: 5, leaderPercent: 2, ...reason } }],
  ['get', '/api/admin/teams/commissions', 'Commission list (status, kind, userId, fromUserId), sameName flag (eki KYC naam), summary: ei mash, held, reserve, top 5', ''],
  ['post', '/api/admin/teams/commissions/release', 'Reserve kom thakay atke thaka (held) commission chhara: { ids } ba { all: true }. Code ar karon lage', '403 step_up_required', { params: [stepUp], body: { all: true, ...reason } }],
];

export const teamTags = [
  { name: TEAMS, description: 'Investor team: team, cycle, shubidha, reward, commission (TEAM_FEATURE_PLAN.md, TEAM_COMMISSION_PLAN.md)' },
  { name: ADMIN, description: 'Admin: team, reward queue, Team rules. ADMIN role' },
];
export const teamGroups: [string, Row[]][] = [[TEAMS, investor], [ADMIN, admin]];
