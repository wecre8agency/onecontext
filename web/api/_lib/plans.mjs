// The single source of truth for what each plan costs and unlocks. The pricing page, the API and the CLI
// all read these definitions (the CLI gets them from /api/v1/config and /api/v1/license/verify).

export const PLANS = Object.freeze({
  free: Object.freeze({
    id: 'free', name: 'Free', priceUsd: 0, unit: 'month', perSeat: false,
    features: Object.freeze([]),
  }),
  pro: Object.freeze({
    id: 'pro', name: 'Pro', priceUsd: 9, unit: 'month', perSeat: false, minSeats: 1, maxSeats: 1,
    features: Object.freeze(['cloud_sync', 'skill_packs', 'savings_history', 'priority_support']),
  }),
  team: Object.freeze({
    id: 'team', name: 'Team', priceUsd: 20, unit: 'seat / month', perSeat: true, minSeats: 2, maxSeats: 500,
    features: Object.freeze(['cloud_sync', 'skill_packs', 'savings_history', 'priority_support',
      'team_vaults', 'team_playbooks', 'strict_redaction', 'access_controls']),
  }),
});

/** Human labels for every paid feature, shown by `onecontext plan` and in errors. */
export const FEATURE_LABELS = Object.freeze({
  cloud_sync: 'Managed encrypted multi-device vault sync',
  skill_packs: 'Curated auto-skill packs & updates',
  savings_history: 'Long-term token savings history',
  priority_support: 'Priority support',
  team_vaults: 'Shared repo knowledge vaults',
  team_playbooks: 'Team playbooks synced across every member',
  strict_redaction: 'Strict secret-redaction guardrails',
  access_controls: 'Role & vault access controls',
});

export const ROLES = Object.freeze(['owner', 'admin', 'member', 'viewer']);
/** Storage cap for encrypted sync objects, per seat. Generous: vault pages are small Markdown files. */
export const STORAGE_BYTES_PER_SEAT = 2 * 1024 ** 3;
/** Days a subscription in on_hold / past_due (failed renewal being retried) keeps its features. */
export const PAYMENT_GRACE_DAYS = 7;

export function productIdFor(plan, env = process.env) {
  return plan === 'pro' ? env.DODO_PRODUCT_PRO : plan === 'team' ? env.DODO_PRODUCT_TEAM : undefined;
}
export function planForProduct(productId, env = process.env) {
  if (productId && productId === env.DODO_PRODUCT_TEAM) return 'team';
  if (productId && productId === env.DODO_PRODUCT_PRO) return 'pro';
  return null;
}

/**
 * Does this account currently get its plan's features? Dodo statuses: pending, active, on_hold, paused,
 * cancelled, failed, expired, past_due. A cancelled subscription keeps access until the period it paid
 * for ends; a failed renewal (on_hold / past_due) keeps access for a short grace period.
 */
export function isEntitled(account, now = Date.now()) {
  if (!account || !PLANS[account.plan] || account.plan === 'free') return false;
  const end = account.current_period_end ? Date.parse(account.current_period_end) : NaN;
  switch (account.status) {
    case 'active': return true;
    case 'on_hold':
    case 'past_due': return Number.isFinite(end) ? now < end + PAYMENT_GRACE_DAYS * 864e5 : true;
    case 'cancelled': return Number.isFinite(end) && now < end;
    default: return false; // pending, paused, failed, expired
  }
}

export function entitlementFor(account, member, now = Date.now()) {
  const entitled = isEntitled(account, now);
  const plan = entitled ? account.plan : 'free';
  return {
    plan,
    subscribedPlan: account?.plan || 'free',
    status: account?.status || 'none',
    entitled,
    features: [...PLANS[plan].features],
    seats: account?.seats || 1,
    currentPeriodEnd: account?.current_period_end || null,
    cancelAtPeriodEnd: !!account?.cancel_at_period_end,
    role: member?.role || null,
    email: member?.email || null,
    accountId: account?.id || null,
    memberId: member?.id || null,
    policy: account?.policy || {},
  };
}

/** Public catalog for the pricing page and `onecontext plan`. */
export function publicCatalog() {
  return Object.values(PLANS).map((p) => ({
    id: p.id, name: p.name, priceUsd: p.priceUsd, unit: p.unit, perSeat: p.perSeat,
    minSeats: p.minSeats ?? null, maxSeats: p.maxSeats ?? null,
    features: p.features.map((f) => ({ id: f, label: FEATURE_LABELS[f] })),
  }));
}
