"""Customer events for the news feed.

Found events are written to `account_event_customer`, one row per company, site and event type,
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

TABLE = "account_event_customer"
CATEGORY = "Customer"

EVENTS = {
    'New customer win detector': {
        'number': 6,
        'key': 'customer-win',
        'scope': 'account',
        'event_types': ['New customer win detector'],
        'site_rubric': None,
        'account_rubric': (
            'Find an explicit announcement that {name} won, signed, or was selected by a new customer or '
            'client. The customer must be a United States-based organization or a U.S. federal, state, or '
            'local government entity, and must be named in the article. Exclude anonymous references such as '
            '"a leading retailer" or "nationally recognized customer". Exclude international customers, '
            'foreign government contracts, and wins attributed only to non-U.S. subsidiaries or regional '
            'affiliates unless the end customer is explicitly U.S.-based. Exclude case studies or install '
            'stories that describe past product use without win, selection, or contract language; strategic '
            'or technology partnerships and sponsorship designations; suppliers selected by {name}; and '
            'announcements where another company selected {name} as a distributor, reseller, warehouse '
            "partner, or sales channel for that company's products."
        ),
        'rules': (
            '- {name} must be the one that won the customer. A customer that {name} buys from is not found.'
        ),
        'mention': ['customer_name', 'contract_scope', 'contract_value', 'facility'],
        'status': (
            'planned = signed or selected but work not started; present = the work is running.'
        ),
        'value': '"category_value": the name of the new customer, as the article gives it.',
        'vendor': None,
    },
}
