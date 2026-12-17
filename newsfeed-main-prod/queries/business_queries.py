"""Business events for the news feed.

Found events are written to `account_event_business`, one row per company, site and event type,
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

TABLE = "account_event_business"
CATEGORY = "Business"

EVENTS = {
    'New facility opening detector': {
        'number': 1,
        'key': 'new-facility',
        'scope': 'account',
        'event_types': ['New facility opening detector'],
        'site_rubric': None,
        'account_rubric': (
            'Find an explicit opening, launch, or planned opening of a new facility by {name}. The category '
            "is not found when the article describes an existing facility's opening history, renovation, "
            'anniversary, expansion, or current operations rather than a new opening. Exclude stores or '
            'facilities opened by partners, and vague plans without a distinct new facility at a named '
            'location. An expansion of an existing facility is a different category, not this one.'
        ),
        'rules': (
            '- Count only warehouses, distribution centers, fulfillment centers, cross-docks, cold storage, '
            'manufacturing plants and other logistics or production sites. Retail stores, offices, showrooms '
            'and headquarters are not found.\n'
            '- A move into a new building at a named location counts: a company that leases, buys or builds '
            'a site and relocates its plant or warehouse there opens a new facility (status planned until it '
            'opens). Signing the lease is enough when the article says the company will operate there.\n'
            '- The facility must be in the United States.'
        ),
        'mention': ['facility_type', 'city', 'state', 'square_feet', 'jobs', 'investment_amount', 'opening_date'],
        'status': (
            'planned = announced; in_progress = under construction or groundbreaking done; present = open; '
            'cancelled = called off.'
        ),
        'value': (
            '"category_value": the type of the new facility: "manufacturing" (a plant), '
            '"distribution_center", "fulfillment_center" (ships e-commerce or direct-to-consumer orders), '
            '"cross_dock", "storage_only" (cold storage or a warehouse that mainly stores), "returns_center",'
            ' "other" (a named kind not in this list), or "unknown" (the article does not say what the '
            'facility does).'
        ),
        'vendor': None,
    },
    'Economic development job creation announcement detector': {
        'number': 2,
        'key': 'jobs',
        'scope': 'both',
        'event_types': ['Economic development job creation announcement detector'],
        'site_rubric': (
            'Find an official or economic-development announcement that {name} will create a stated number of'
            ' jobs at or tied to the facility at "{site_address}". Exclude current employee counts, general '
            'hiring, indirect jobs, announcements for another location, and jobs created by another company.'
        ),
        'account_rubric': (
            'Find an official or economic-development announcement that {name} will create a stated number of'
            ' jobs. Exclude current employee counts, general hiring, indirect jobs, and jobs created by '
            'another company.'
        ),
        'rules': (
            '- The announcement must come from {name}, a government, or an economic-development group, and it'
            ' must be tied to a facility project. Seasonal or holiday hiring is not found.\n'
            '- The jobs must be in the United States.'
        ),
        'mention': ['jobs', 'investment_amount', 'city', 'state', 'announcing_agency', 'incentive_amount'],
        'status': 'planned = jobs to be created; present = jobs already filled.',
        'value': (
            '"category_value": the number of new jobs, digits only, no commas. "up to 1,000 jobs" is "1000". '
            'In "category_value_text", give the facility, the city, the investment and the agency when '
            'stated.'
        ),
        'vendor': None,
    },
    'Volume growth signal': {
        'number': 5,
        'key': 'volume',
        'scope': 'both',
        'event_types': ['Volume growth signal'],
        'site_rubric': (
            'Find explicit growth in orders, shipments, sales volume, demand, throughput, or capacity at the '
            '{name} facility at "{site_address}". Exclude price increases, revenue growth with no volume '
            'indication, broad market growth, growth reported only for another location, and growth of '
            'another company.'
        ),
        'account_rubric': (
            "Find explicit growth in {name}'s orders, shipments, sales volume, demand, throughput, or "
            'capacity. Exclude price increases, revenue growth with no volume indication, broad market '
            'growth, and growth of another company.'
        ),
        'rules': (
            '- An explicit fall or no change in volume is also found, with the value "down" or "flat".\n'
            '- Count only orders, units, shipments, deliveries, transactions, customer demand, pallets or '
            'throughput that the article says went up or down.\n'
            '- The article must give that volume measure with a number or a clear comparison, such as '
            '"orders rose 20%" or "shipments doubled". A general phrase such as "demand increased" or "the '
            'business is growing" is not found.\n'
            '- Sales, revenue or e-commerce sales growth is not found, in dollars or in percent, even when the '
            'article says transactions, demand or membership drove it.\n'
            '- Capacity added by a new facility, an expansion, an acquisition or a new lease is not found, '
            'because other categories hold it. Capacity counts only when the article says output or '
            'throughput rose.'
        ),
        'mention': ['metric', 'growth_amount', 'period'],
        'status': 'planned = a forecast or expected growth; present = growth already reported.',
        'value': (
            '"category_value": "up", "flat" or "down". In "category_value_text", give the measure, the amount'
            ' and the period.'
        ),
        'vendor': None,
    },
    'Operations / supply chain leadership appointment': {
        'number': 7,
        'key': 'leadership',
        'scope': 'account',
        'event_types': ['Operations leadership appointment detector', 'Supply chain leadership appointment detector'],
        'site_rubric': None,
        'account_rubric': (
            'Find an explicit appointment or hire into operations, supply-chain, logistics, distribution, or '
            "fulfillment leadership at {name}. Preserve the person's name and title. Exclude board members, "
            'general executives without operations or supply-chain responsibility, vendor executives, '
            'departures without a replacement, and appointments at another company.'
        ),
        'rules': (
            '- A chief operating officer counts. A CEO, CFO, sales, marketing, HR or IT leader is not found '
            'unless the title also gives operations or supply-chain responsibility.\n'
            '- The role must be a leader: vice president, director, head, chief, president of operations, or '
            'a general manager of a distribution or fulfillment center. A supervisor or a job posting is not '
            'found.\n'
            '- A store, merchandising or sourcing leader is not found. The person must be named.\n'
            '- A past appointment mentioned only as background is not found.'
        ),
        'mention': ['person_name', 'title', 'previous_employer', 'start_date'],
        'status': 'planned = announced with a later start date; present = in the role now.',
        'value': (
            '"category_value": the function of the role: "operations", "supply_chain", "logistics", '
            '"distribution", "fulfillment", or "other". When the leader leaves and the article names the '
            'replacement, describe the replacement. In "category_value_text", give the person\'s name, the new'
            ' title, the previous role or employer, and the start date when the article gives them.'
        ),
        'vendor': None,
    },
    'Acquisitions': {
        'number': 9,
        'key': 'acquisition',
        'scope': 'account',
        'event_types': ['Acquisitions'],
        'site_rubric': None,
        'account_rubric': (
            'Find a completed or announced acquisition in which {name} is explicitly the buyer or the '
            'acquired business. Preserve which party acquired which. Exclude partnerships, investments '
            'without control, and asset purchases by unrelated companies.'
        ),
        'rules': (
            '- The purchase of a business, company, brand or business unit counts. The purchase of operating '
            'facilities together with their operations, customers or workers from another company also '
            'counts. The purchase of only an empty building, land or real estate is not found.\n'
            '- Merger talks or rumors without an agreement are not found.\n'
            '- A mention of a past acquisition as background (for example "acquired by X in 2015") is not '
            'found. The article must report the deal as news.\n'
            '- The business, unit or facilities that were bought must be in the United States, or have '
            'operations there. A deal for a business only outside the United States is not found. The home '
            'country of the buyer does not matter. In "category_value_text", say where the bought business '
            'is.'
        ),
        'mention': ['acquirer', 'acquired', 'deal_value', 'facilities_included'],
        'status': (
            'planned = announced, agreed or pending; present = completed; cancelled = terminated.'
        ),
        'value': (
            '"category_value": what was bought: "company" (a whole company), "business_unit" (a division, '
            'brand or part of a company), "facility" (one or more buildings or sites), or "other". In '
            '"category_value_text", say which company bought which.'
        ),
        'vendor': None,
    },
    'layoffs/downsizing': {
        'number': 13,
        'key': 'layoffs',
        'scope': 'both',
        'event_types': ['layoffs/downsizing'],
        'site_rubric': (
            'Find explicit layoffs, furloughs, closures, or workforce reductions by {name} at the facility at'
            ' "{site_address}". Exclude hiring slowdowns, unrelated industry layoffs, ordinary turnover, '
            'reductions at another location, and job losses only projected by commentators.'
        ),
        'account_rubric': (
            'Find explicit layoffs, furloughs, closures, or workforce reductions by {name}. Exclude hiring '
            'slowdowns, unrelated industry layoffs, ordinary turnover, and job losses only projected by '
            'commentators.'
        ),
        'rules': (
            '- A closure counts for warehouses, distribution centers, plants and offices, and for store '
            'closures with a stated number of stores or jobs. A temporary closure is not found.\n'
            '- Past layoffs mentioned only as background, and plans only to "explore options" or "cut costs",'
            ' are not found.\n'
            '- A partner or another company closing its own sites, and the end of a service or delivery '
            'program, are not found unless the article says {name} cuts its own jobs or closes its own '
            'facility.''\n'
            '- The jobs cut or the sites closed must be in the United States, or the cuts must include US jobs or '
            'sites. Cuts or closures only outside the United States are not found, such as {name} leaving another '
            'country.'
        ),
        'mention': ['jobs_cut', 'facility_closed', 'reason', 'effective_date'],
        'status': (
            'planned = announced, not done yet; present = done; unknown = only a rumor or the stage is not '
            'stated.'
        ),
        'value': (
            '"category_value": the type: "layoff" (jobs cut), "facility_closure" (a site closes), "furlough",'
            ' or "other". In "category_value_text", give the jobs cut, the facility closed, the reason and '
            'the date.'
        ),
        'vendor': None,
    },
    'Facility expansion detector': {
        'number': 16,
        'key': 'expansion',
        'scope': 'both',
        'event_types': ['Facility expansion detector'],
        'site_rubric': (
            'Find an explicit announced, planned, or completed expansion of the {name} facility at '
            '{site_address}. Accept an addition to the building, an increase in square footage, a new '
            'building on the same campus, or a capacity build-out such as new racking, mezzanines, or dock '
            'doors. Exclude renovations or repairs that add no space or capacity, a new facility at another '
            'location, expansions at another location, and expansions by another company.'
        ),
        'account_rubric': (
            'Find an explicit announced, planned, or completed expansion of an existing facility of {name}. '
            'Accept an addition to a building, an increase in square footage, a new building on an existing '
            'campus, or a capacity build-out such as new racking, mezzanines, or dock doors. Exclude '
            'renovations or repairs that add no space or capacity, the opening of a new facility at a new '
            'location (category 1), vague growth plans without a named facility, and expansions by another '
            'company.'
        ),
        'rules': (
            '- The expansion must be by {name}, or by a landlord or developer for {name}. An expansion of '
            'another company named in the article is not found.\n'
            '- A new facility at a new location is not an expansion. A company "expanding into" a new market '
            'or city with a new building is not an expansion.\n'
            '- A general phrase such as "expanding operations" or "expanding its network" with no named '
            'facility is not found.'
        ),
        'mention': ['facility', 'city', 'state', 'square_feet_added', 'total_square_feet', 'investment_amount', 'jobs', 'completion_date'],
        'status': (
            'planned = announced; in_progress = under construction; present = finished; cancelled = called '
            'off.'
        ),
        'value': (
            '"category_value": the square feet added, digits only, no commas or units. "a 176k SF expansion" '
            'is "176000". Use null when the article does not state the square feet added. In '
            '"category_value_text", give the facility, the square feet added, the total size, the cost, the '
            'jobs and the dates that the article gives.'
        ),
        'vendor': None,
    },
}
