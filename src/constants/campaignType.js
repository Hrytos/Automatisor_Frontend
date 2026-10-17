/** Accounts linked to the campaign project — not personalisation or outreach strategy. */

export const CAMPAIGN_TYPE = Object.freeze({
  ONE_TO_ONE: 'one_to_one',
  ONE_TO_MANY: 'one_to_many',
})

export const CAMPAIGN_TYPE_LABEL = Object.freeze({
  [CAMPAIGN_TYPE.ONE_TO_ONE]: '1:1',
  [CAMPAIGN_TYPE.ONE_TO_MANY]: '1:many',
})

export const CAMPAIGN_TYPE_TOOLTIP = Object.freeze({
  [CAMPAIGN_TYPE.ONE_TO_ONE]: 'This campaign targets one account.',
  [CAMPAIGN_TYPE.ONE_TO_MANY]: 'This campaign targets multiple accounts in one project.',
})

/** Derived from linked account count; updates when accounts are added or removed. */
export function inferCampaignTypeFromAccountCount(accountCount) {
  const n = Number(accountCount) || 0
  return n > 1 ? CAMPAIGN_TYPE.ONE_TO_MANY : CAMPAIGN_TYPE.ONE_TO_ONE
}

export function campaignTypeLabel(type) {
  return CAMPAIGN_TYPE_LABEL[type] || CAMPAIGN_TYPE_LABEL[CAMPAIGN_TYPE.ONE_TO_ONE]
}
