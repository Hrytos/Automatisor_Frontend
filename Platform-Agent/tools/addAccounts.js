import { addAccounts } from '../../frontend/src/api/accounts.js'
import { listTeamAccounts } from '../../frontend/src/api/portfolio.js'
import { normalizeDomain } from './common.js'

function sameAccount(left, right) {
  const leftDomain = normalizeDomain(left.domain)
  const rightDomain = normalizeDomain(right.domain)
  return (
    (leftDomain && rightDomain && leftDomain === rightDomain) ||
    (left.name && right.name && left.name.trim().toLowerCase() === right.name.trim().toLowerCase())
  )
}

async function existingAccounts(input, teamId) {
  const current = await listTeamAccounts(teamId)
  return current.filter((existing) =>
    input.accounts.some((account) => sameAccount(account, existing)),
  )
}

export const addAccountsTool = Object.freeze({
  name: 'add_accounts',
  description: 'Add target accounts to the current team portfolio or check whether specified accounts are already present.',
  risk: 'write',
  approval: 'required',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['accounts'],
    properties: {
      operation: {
        type: 'string',
        enum: ['add', 'check'],
        description: 'Use check for a read-only portfolio existence question; use add to propose an addition.',
      },
      accounts: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string' },
            domain: { type: 'string' },
          },
        },
      },
      projectId: { type: 'string' },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string' },
      added: { type: 'array' },
      alreadyPresent: { type: 'array' },
      teamId: { type: 'string' },
      userId: { type: 'string' },
    },
    required: ['status', 'added', 'alreadyPresent', 'teamId', 'userId'],
  },
  async preview(input, context) {
    const alreadyPresent = await existingAccounts(input, context.teamId)
    const existingKeys = new Set(alreadyPresent.map((account) => account.accountId || account.id))
    const accountsToAdd = input.accounts.filter(
      (account) =>
        !alreadyPresent.some((existing) => sameAccount(account, existing)) &&
        !existingKeys.has(account.accountId),
    )
    return { operation: input.operation || 'add', accountsToAdd, alreadyPresent }
  },
  async execute(input, context) {
    const alreadyPresent = await existingAccounts(input, context.teamId)
    const accountsToAdd = input.accounts.filter(
      (account) => !alreadyPresent.some((existing) => sameAccount(account, existing)),
    )
    const added = accountsToAdd.length
      ? await addAccounts(accountsToAdd, { projectId: input.projectId })
      : []

    return {
      status: added.length ? 'completed' : 'already_present',
      added,
      alreadyPresent,
      teamId: context.teamId,
      userId: context.userId,
    }
  },
})
