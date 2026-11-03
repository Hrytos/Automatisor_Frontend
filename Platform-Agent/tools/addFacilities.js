import { addFacilityForCustomer } from '../../frontend/src/api/facilities.js'
import { listTeamAccounts, listTeamFacilities } from '../../frontend/src/api/portfolio.js'
import { normalizeDomain } from './common.js'
import { resolveAccountCompanyName } from '../../frontend/src/utils/domain.js'
import { validateFacilityAddress } from '../services/facilityValidation.js'

function resolvedAccountName(input) {
  return resolveAccountCompanyName({ name: input.accountName, domain: input.accountDomain })
}

function sameAddress(left, right) {
  return String(left || '').trim().toLowerCase() === String(right || '').trim().toLowerCase()
}

async function previewFacilities(input, teamId) {
  const validations = await Promise.all(
    input.facilities.map((facility) =>
      validateFacilityAddress({
        accountName: input.accountName,
        accountDomain: input.accountDomain,
        address: facility.address,
        overrideReason: input.validationOverride,
      }),
    ),
  )
  const warnings = validations
    .filter((validation) => validation.status === 'unavailable' || validation.status === 'overridden')
    .map((validation) => validation.warning || `Address validation: ${validation.reason}`)
  const accounts = await listTeamAccounts(teamId)
  const account = accounts.find(
    (row) =>
      normalizeDomain(row.domain) === normalizeDomain(input.accountDomain) ||
      String(row.name || '').trim().toLowerCase() ===
        String(input.accountName || '').trim().toLowerCase(),
  )

  if (!account) {
    return { accountPresent: false, facilitiesToAdd: input.facilities, alreadyPresent: [], validations, warnings }
  }

  const currentFacilities = await listTeamFacilities(teamId, { accountId: account.accountId })
  const alreadyPresent = currentFacilities.filter((existing) =>
    input.facilities.some((facility) => sameAddress(facility.address, existing.address)),
  )
  const facilitiesToAdd = input.facilities.filter(
    (facility) => !alreadyPresent.some((existing) => sameAddress(facility.address, existing.address)),
  )
  return { accountPresent: true, facilitiesToAdd, alreadyPresent, validations, warnings }
}

export const addFacilitiesTool = Object.freeze({
  name: 'add_facilities',
  description: 'Add facilities to a target account.',
  risk: 'write',
  approval: 'required',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['accountDomain', 'facilities'],
    properties: {
      accountName: { type: 'string' },
      accountDomain: { type: 'string' },
      validationOverride: {
        type: 'string',
        description: 'Optional user-provided reason to continue when address verification is inconclusive.',
      },
      facilities: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['address'],
          properties: {
            name: { type: 'string', description: 'Optional human-friendly facility label.' },
            address: { type: 'string' },
            placeId: { type: 'string' },
          },
        },
      },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      status: { type: 'string' },
      account: { type: 'object' },
      validations: { type: 'array' },
      added: { type: 'array' },
      alreadyPresent: { type: 'array' },
      teamId: { type: 'string' },
      userId: { type: 'string' },
    },
    required: ['status', 'account', 'added', 'alreadyPresent', 'teamId', 'userId'],
  },
  async preview(input, context) {
    const preview = await previewFacilities(input, context.teamId)
    return {
      ...preview,
      account: {
        name: resolvedAccountName(input),
        domain: normalizeDomain(input.accountDomain),
        action: preview.accountPresent ? 'already_in_portfolio' : 'add_to_portfolio',
      },
      validations: preview.validations,
    }
  },
  async execute(input, context) {
    const preview = await previewFacilities(input, context.teamId)
    const added = []
    const accountName = resolvedAccountName(input)

    for (const facility of preview.facilitiesToAdd) {
      added.push(
        await addFacilityForCustomer({
          accountName,
          domain: input.accountDomain,
          address: facility.address,
          placeId: facility.placeId,
        }),
      )
    }

    return {
      status: added.length ? 'completed' : 'already_present',
      account: {
        name: accountName,
        domain: normalizeDomain(input.accountDomain),
        status: preview.accountPresent ? 'already_in_portfolio' : 'added_to_portfolio',
      },
      validations: preview.validations,
      added,
      alreadyPresent: preview.alreadyPresent,
      teamId: context.teamId,
      userId: context.userId,
    }
  },
})
