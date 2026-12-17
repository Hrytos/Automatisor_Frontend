"""Labor events for the news feed.

Found events are written to `account_event_labor`, one row per company, site and event type,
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

TABLE = "account_event_labor"
CATEGORY = "Labor"

EVENTS = {
    'Mentions about labor scarcity/challenges': {
        'number': 10,
        'key': 'labor-scarcity',
        'scope': 'both',
        'event_types': ['Mentions about labor scarcity/challenges'],
        'site_rubric': (
            'Find explicit labor shortages, hiring difficulty, retention problems, absenteeism, or turnover '
            'affecting the {name} facility at {site_address} or its immediate labor market. Exclude generic '
            'industry shortages and unrelated workforce incidents.'
        ),
        'account_rubric': (
            'Find explicit labor shortages, hiring difficulty, retention problems, absenteeism, or turnover '
            "affecting {name}'s warehouse or distribution workforce at any location. Exclude generic industry"
            ' shortages and unrelated workforce incidents.'
        ),
        'rules': (
            '- A statement that automation or a program was used to deal with the labor problem counts only '
            'when the article says {name} has the problem.'
        ),
        'mention': ['challenge_type', 'roles_affected', 'numbers'],
        'status': 'planned = an expected or future shortage; present = a current or past shortage.',
        'value': (
            '"category_value": the level: "low" (a small shortage, or one that is easing), "mild" (some '
            'difficulty in hiring or keeping workers), "high" (the shortage hurts operations, for example '
            'unfilled shifts, high turnover or large wage increases), or "severe" (the shortage stops or '
            'limits operations, for example closed lines, missed orders or a delayed opening). In '
            '"category_value_text", give the problem, the roles and the numbers.'
        ),
        'vendor': None,
    },
    'Peak season hiring spike detector': {
        'number': 11,
        'key': 'peak-hiring',
        'scope': 'both',
        'event_types': ['Peak season hiring spike detector'],
        'site_rubric': (
            'Find an explicit peak-season or holiday warehouse-hiring surge by {name} at the facility at '
            '"{site_address}". Exclude ordinary hiring, consumer promotions, seasonal demand without hiring, '
            'and hiring at another location.'
        ),
        'account_rubric': (
            'Find an explicit peak-season or holiday warehouse-hiring surge by {name}. Exclude ordinary '
            'hiring, consumer promotions, and seasonal demand without hiring.'
        ),
        'rules': '',
        'mention': ['hires', 'roles', 'pay_rate', 'season'],
        'status': 'planned = announced hiring; present = hires already made.',
        'value': (
            '"category_value": the number of seasonal hires, digits only. Use null when the article gives no '
            'number. In "category_value_text", give the roles, the pay and the season.'
        ),
        'vendor': None,
    },
    'Legal cases/mentions with labor unions': {
        'number': 12,
        'key': 'union',
        'scope': 'both',
        'event_types': ['Legal cases/mentions with labor unions'],
        'site_rubric': (
            'Find an explicit union-related legal case, organizing action, grievance, strike, or labor-board '
            'matter involving the {name} facility at {site_address}. Exclude union matters at other '
            'facilities and general statements about organized labor.'
        ),
        'account_rubric': (
            'Find an explicit union-related legal case, organizing action, grievance, strike, or labor-board '
            "matter involving {name}'s warehouse, distribution, or logistics workforce at any location. "
            'Exclude general statements about organized labor and matters involving another company.'
        ),
        'rules': '',
        'mention': ['union_name', 'action_type', 'workers_affected', 'status'],
        'status': (
            'planned = a threatened strike or a scheduled vote; in_progress = an open case, an organizing '
            'drive or a strike under way; present = finished: settled, decided, ratified or dismissed.'
        ),
        'value': (
            '"category_value": the type of event: "organizing" (a drive or a petition), "election" (a union '
            'vote), "strike" (a strike, walkout or lockout), "labor_board_case" (an NLRB charge or case), '
            '"lawsuit" (a court case), "contract" (bargaining or a contract), or "other". In '
            '"category_value_text", name the union, the action and the workers affected.'
        ),
        'vendor': None,
    },
}
