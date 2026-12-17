"""Finance events for the news feed.

Found events are written to `account_event_finance`, one row per company, site and event type,
the same way the event manager writes its detector results.

Each entry:
  number          the category number (1-19) used in the docs
  key             a short name for the command line
  scope           account, site or both: which rubric can run
  event_types     the event manager event types this event is written under
  site_rubric     used for a site article ({name}, {site_address})
  account_rubric  used for an account article ({name})
  rules           cases the migration review settled
  mention         the facts to put in category_value_text
  status / value / vendor   how to fill category_status, category_value, category_vendor

The lists the prompts use (status_values, allowed_values) are in spec.json in this folder.
The live category table is automatisor_category_spec (vendors: its allowed_values).
"""

TABLE = "account_event_finance"
CATEGORY = "Finance"

EVENTS = {
    'Government incentive detector': {
        'number': 3,
        'key': 'incentive',
        'scope': 'both',
        'event_types': ['Government incentive detector'],
        'site_rubric': (
            'Find an explicit grant, tax credit, subsidy, or government incentive awarded or approved for '
            '{name} in connection with the facility at "{site_address}" or its city, county, or state. '
            'Exclude tax refunds from disputes, ordinary deductions, public contracts, incentives tied to '
            'another location, and incentives awarded to another company.'
        ),
        'account_rubric': (
            'Find an explicit grant, tax credit, subsidy, or government incentive awarded or approved for '
            '{name}. Exclude tax refunds from disputes, ordinary deductions, public contracts, and incentives'
            ' awarded to another company.'
        ),
        'rules': (
            '- An incentive that is only requested or proposed, and not approved or awarded, is found only '
            'when the article names the amount and the government body.'
        ),
        'mention': ['incentive_type', 'incentive_amount', 'granting_body', 'purpose', 'jobs'],
        'status': (
            'planned = proposed or pending a vote or approval; present = approved or awarded; cancelled = '
            'withdrawn or clawed back.'
        ),
        'value': (
            '"category_value": one of "tax_abatement", "tax_credit", "grant", "training_grant", "loan", "ftz"'
            ' (foreign-trade zone), "other" (a named kind not in this list), or "unknown" (the article does '
            'not say the kind). In "category_value_text", give the amount, the government body, the purpose '
            'and the jobs when stated.'
        ),
        'vendor': None,
    },
    'Investments more than $100k': {
        'number': 4,
        'key': 'investment',
        'scope': 'account',
        'event_types': ['Investments more than $100k (last 3 years)'],
        'site_rubric': None,
        'account_rubric': (
            'Find an explicit investment or capital expenditure by {name} exceeding $100,000, such as an '
            'investment in a facility, equipment, or technology. Exclude funding received, transaction '
            'valuations, routine operating costs, and investments made by another company.'
        ),
        'rules': (
            '- The article must state the amount in money. An acquisition price, a funding round, equity '
            'raised, revenue, a wage increase or a charitable gift is not found.\n'
            '- Share buybacks, financial investments, research budgets, and spending on education, training, '
            'benefits, community or supplier programs are not found.\n'
            '- The investment must be in the United States.\n'
            '- A developer or landlord building a facility for {name} counts only when the article says '
            '{name} invests the money.'
        ),
        'mention': ['investment_amount', 'purpose', 'facility', 'city', 'state'],
        'status': (
            'the stage of the project the money is for: planned = announced; in_progress = being built or '
            'installed; present = finished.'
        ),
        'value': (
            '"category_value": the amount in US dollars, digits only. "$1.2 billion" is "1200000000". When '
            'the article gives several investments, use the largest one by {name}, and name the others in '
            '"category_value_text".'
        ),
        'vendor': None,
    },
    'Recent ownership change detector': {
        'number': 8,
        'key': 'ownership',
        'scope': 'account',
        'event_types': ['Recent ownership change detector'],
        'site_rubric': None,
        'account_rubric': (
            'Find an explicit change in the owner, parent, controlling shareholder, or ownership structure of'
            ' {name}, stated as an announcement or transaction with a named buyer, seller, or new parent '
            '(acquisition, sale, merger, or buyout). Exclude leadership or management changes, minority '
            'investments without control, review pages that mention "ownership" without transaction details, '
            'and ownership changes at another company.'
        ),
        'rules': (
            '- The owner of {name} itself (or of the brand or unit of {name} that the article is about) must '
            'change. {name} buying another company is not found.\n'
            '- A mention of a past ownership change as background is not found. The article must report the '
            'change as news. A deal that already closed and is named only as the reason for other news (cost '
            'cuts, consolidation, layoffs after "its merger with X") is background.\n'
            '- In a merger, the company that keeps its name and leads the combined company has no ownership '
            'change. When the article does not say which side was bought, it is not found.'
        ),
        'mention': ['new_owner', 'previous_owner', 'deal_type', 'deal_value'],
        'status': 'planned = announced or pending; present = completed; cancelled = terminated.',
        'value': (
            '"category_value": "acquired" (another company bought {name}), "sold" (the owner or parent of '
            '{name} sold it, or {name} sold one of its units), "merger" (a combination of equals), "spin_off"'
            ' (the parent made it a separate company), "ipo" (a public listing), "recapitalization" (a '
            'private-equity recapitalization or a new controlling stake), "management_buyout", or "other". In'
            ' "category_value_text", name the new and the previous owner.'
        ),
        'vendor': None,
    },
}
