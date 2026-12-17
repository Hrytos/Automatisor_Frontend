"""Operational events for the news feed.

Found events are written to `account_event_operational`, one row per company, site and event type,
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

TABLE = "account_event_operational"
CATEGORY = "Operational"

EVENTS = {
    'Automation deployment age/history': {
        'number': 14,
        'key': 'automation',
        'scope': 'both',
        'event_types': ['Automation deployment age/history'],
        'site_rubric': (
            'Find an explicit announced, planned, or completed deployment, installation, rollout, or upgrade '
            'of warehouse or logistics automation by {name} at {site_address}. Include investment '
            'announcements that name automation, robotics, AS/RS, conveyors, sortation, or a named automation'
            ' vendor. Exclude generic technology strategy, automation used only by another company, '
            'automation at another location, and vendor marketing that does not name {name} as the buyer.'
        ),
        'account_rubric': (
            'Find an explicit announced, planned, or completed deployment, installation, rollout, or upgrade '
            "of warehouse or logistics automation by {name} anywhere in {name}'s operations. Include "
            'investment announcements that name automation, robotics, AS/RS, conveyors, sortation, or a named'
            ' automation vendor. Exclude generic technology strategy, automation used only by another '
            'company, and vendor marketing that does not name {name} as the buyer.'
        ),
        'rules': (
            '- Automation in stores, offices or software only (for example AI, a chatbot or tracking sensors)'
            ' is not found. Warehouse, distribution, fulfillment, manufacturing-floor material handling and '
            'delivery automation count.\n'
            '- A report that {name} could or might buy automation, and a general plan to invest in automation'
            ' with no system or facility named, are not found.'
        ),
        'mention': ['vendor', 'system', 'investment_amount', 'facility', 'go_live_date'],
        'status': (
            'planned = selected, announced or planned; in_progress = being installed, built or piloted; '
            'present = live; cancelled = called off.'
        ),
        'value': (
            '"category_value": the main kind of system: "asrs" (automated storage and retrieval: cranes, '
            'shuttles, mini-loads, cube storage), "amr" (mobile'
            ' robots, AGVs, autonomous forklifts and pallet jacks), "conveyor_sortation" (conveyors, sorters,'
            ' put walls), "robotic_picking" (robot arms or stations that pick items, cases or layers), '
            '"palletizing" (robotic palletizing, depalletizing and pallet building), "truck_unloading", '
            '"packing" (automated packing, bagging, void fill, box closing), "voice_picking", '
            '"automated_receiving" (camera or vision systems for receiving), "autonomous_delivery" '
            '(driverless trucks or delivery drones that carry orders outside the building; drones that scan '
            'inventory inside a warehouse are "other"), "production_line" (automated processing or manufacturing lines), '
            '"other" (automation is used or planned, but the article does not say which kind), or "unknown" '
            '(the article does not make clear that automation is used or planned). '
            'Use only the kind of system that the article names or describes. Do not work out the kind from '
            'the vendor: an article that names Symbotic, AutoStore or Locus but no kind of system is "other". '
            'When several systems are '
            'named, use the one the article stresses most, or else the first one named. A new kind of system '
            'that fits none of these: return a short lowercase name with underscores, which will be added to '
            'the list. In "category_value_text", give the system, the vendor, the facility, the cost and the '
            'go-live date.'
        ),
        'vendor': (
            '"category_vendor": the company that makes the main system, in lowercase with underscores, such '
            'as "symbotic", "knapp", "autostore", "witron", "dematic", "locus" or "vecna". If only an '
            'integrator is named, use the integrator, such as "bastian" or "vargo". "homegrown" if {name} '
            'built it. "other" if the article names no vendor. When several vendors are named, use the vendor'
            ' of the main system.'
        ),
    },
    'WMS age/upgrade history': {
        'number': 15,
        'key': 'wms',
        'scope': 'both',
        'event_types': ['WMS age/upgrade history', 'TMS detector', 'OMS detector', 'LMS detector', 'WCS detector', 'ERP detector'],
        'site_rubric': (
            'Find explicit use, selection, implementation, replacement, or upgrade of supply chain software '
            'by {name} at {site_address}: a warehouse management system (WMS), warehouse execution system '
            '(WES), warehouse control system (WCS), labor management system (LMS), order management system '
            '(OMS), transportation management system (TMS) or enterprise resource planning system (ERP). '
            'Include the vendor when stated. Exclude generic software discussion and software at another '
            'location.'
        ),
        'account_rubric': (
            'Find explicit use, selection, implementation, replacement, or upgrade of supply chain software '
            'by {name}: a warehouse management system (WMS), warehouse execution system (WES), warehouse '
            'control system (WCS), labor management system (LMS), order management system (OMS), '
            'transportation management system (TMS) or enterprise resource planning system (ERP). Include the'
            ' vendor when stated. Company-wide evidence is valid. Exclude generic software discussion.'
        ),
        'rules': (
            '- The software must be used by {name}. Software that {name} sells or offers to others is not '
            'found.\n'
            '- An ERP counts only when the article ties it to operations, inventory, warehouses or the supply'
            ' chain.\n'
            '- A device or camera that only connects to the software, and AI tools or analytics alone, are '
            'not found.'
        ),
        'mention': ['product', 'previous_system', 'other_systems_named', 'facilities', 'go_live_date'],
        'status': (
            'planned = selected or announced; in_progress = being implemented; present = live or in use; '
            'cancelled = called off.'
        ),
        'value': (
            '"category_value": the kind of software: "wms", "wes", "wcs", "lms", "oms", "tms", "erp", "other"'
            ' (other named supply chain software, such as a yard management system), or "unknown" (the '
            'article does not make clear which kind). When several are named, use the one the article '
            'stresses most, and name the others in "category_value_text". In "category_value_text", give the '
            'product, the previous system, the facilities and the go-live date.'
        ),
        'vendor': (
            '"category_vendor": the company that makes the software, in lowercase with underscores: '
            '"manhattan", "blue_yonder" (also JDA), "sap", "oracle", "korber" (also HighJump), "infor", '
            '"softeon", "veracore", "boltrics", "mercurygate", "descartes", "salesforce", "ukg", '
            '"honeywell_intelligrated", "dematic", "swisslog", "vanderlande", "knapp", "microsoft_dynamics", '
            '"netsuite", "epicor", "vai", "e2open", "leanlogistics", "easy_metrics", "turvo", '
            '"deck_commerce", "smart_software", "amber_road", "grand_junction", "wisetech" (CargoWise), '
            '"marel", "vargo", "homegrown" (built by {name}), or "other" (the article does not name the '
            'vendor). A product name becomes its vendor: Oracle OTM is "oracle", SAP EWM is "sap". A named '
            'vendor not in this list: its name in lowercase with underscores.'
        ),
    },
    'Site size detector': {
        'number': 17,
        'key': 'site-size',
        'scope': 'site',
        'event_types': ['Site size detector'],
        'site_rubric': (
            'Find an explicit square-footage or area figure for the {name} facility at {site_address}. Prefer'
            ' the total building, plant, warehouse, or manufacturing facility size over tenant-improvement, '
            'office build-out, mezzanine, or partial-suite figures. Accept, in this order: (1) a figure tied '
            'to that address or the same campus or building name; (2) when no address matches, a '
            'total-facility figure for a {name} plant, warehouse, or manufacturing facility in the same city,'
            ' and say which address or site name the article used. Exclude figures for other cities, other '
            'companies, company-wide network totals without a specific facility, and site acreage without '
            'building area.'
        ),
        'account_rubric': None,
        'rules': (
            '- Prefer the total building, plant or warehouse size over a leased suite, an office build-out or'
            ' a mezzanine.\n'
            '- A figure for another city, another company, or a company-wide network total is not found. Site'
            ' acreage without a building area is not found.\n'
            '- A size written as "SF", "SQFT", "sq. ft." or "square feet" all count.'
        ),
        'mention': ['area_type', 'address_used', 'is_planned_area'],
        'status': 'planned = the size of a building not built yet; present = an existing building.',
        'value': (
            '"category_value": the square feet of the building, digits only. "about 250,000 square feet", '
            '"250,000 SF" and "250,000 SQFT" are all "250000". In "category_value_text", say which building '
            'the figure is for and the address or site name that the article uses.'
        ),
        'vendor': None,
    },
    'Warehouse operation type classifier': {
        'number': 18,
        'key': 'operation-type',
        'scope': 'site',
        'event_types': ['Warehouse operation type classifier'],
        'site_rubric': (
            'Find evidence of the primary operation performed at the {name} facility at {site_address}, such '
            'as distribution, fulfillment, cross-docking, cold storage, returns, retail replenishment, or 3PL'
            ' services. Exclude generic company operations.'
        ),
        'account_rubric': None,
        'rules': (
            '- The article must describe this facility. When the article is about another facility of {name},'
            ' the category is not found.'
        ),
        'mention': ['operation_wording', 'serves'],
        'status': (
            'planned = an operation the site will add or a building not open yet; present = what the site '
            'does now; cancelled = an operation closed or dropped at the site.'
        ),
        'value': (
            '"category_value": one of "manufacturing", "distribution_center", "fulfillment_center" (ships '
            'orders to consumers), "cross_dock", "storage_only" (for example cold storage), "returns_center",'
            ' or "other". An import or receive center that holds goods and sends them on to distribution '
            'centers is "distribution_center". In "category_value_text", say what the facility does and who '
            'it serves.'
        ),
        'vendor': None,
    },
    'Inventory type': {
        'number': 19,
        'key': 'inventory',
        'scope': 'both',
        'event_types': ['Inventory type'],
        'site_rubric': (
            'Find explicit goods, products, commodities, or materials handled or stored by {name} at the '
            'facility at {site_address}. The category is not found when products appear only in promotions, '
            'recalls, retail sales, or general merchandise descriptions.'
        ),
        'account_rubric': (
            'Find explicit goods, products, commodities, or materials handled or stored by {name}. '
            'Company-wide warehouse, distribution, fulfillment, logistics, or shipping evidence is valid. The'
            ' category is not found when products appear only in promotions, recalls, retail sales, or '
            'general merchandise descriptions.'
        ),
        'rules': (
            '- The article must say the goods are stored, handled, made or shipped in a warehouse, '
            'distribution center, plant or logistics operation of {name}.\n'
            '- The article must name the kind of goods. General talk about inventory levels, stock, '
            'assortments or "products" is not found. Do not return "unknown" for this event: leave it out.\n'
            '- Goods sold or delivered from stores are not found, including drone, same-day or app delivery from '
            'a store. Costco and Sam\'s Club call their stores "warehouses": those are stores, not warehouses.'
        ),
        'mention': ['products', 'handling'],
        'status': (
            'planned = goods the site will start to handle or a building not open yet; present = goods it '
            'handles now; cancelled = goods it stopped handling.'
        ),
        'value': (
            '"category_value": the main kind of goods, one of: "frozen_refrigerated_food" (frozen, chilled or'
            ' fresh food in temperature-controlled storage), "grocery_food" (ambient grocery, packaged food '
            'and drinks), "food_ingredients", "general_merchandise" (many unrelated product categories), '
            '"apparel_footwear", "health_beauty" (cosmetics, personal care, cleaning and hygiene products, '
            'supplements), "pharma_medical", "auto_parts", "home_goods" (housewares, small appliances, home '
            'and office products), "furniture_bulky" (furniture, mattresses, large appliances and other big '
            'and bulky goods), "jansan_packaging" (janitorial supplies, foodservice disposables, paper and '
            'packaging), "industrial_products" (industrial equipment, building products, manufacturing '
            'materials), "electronics" (also semiconductors, chips, wafers and electronic components), '
            '"other", or "unknown" (the article says only "products" or "goods"). '
            'Frozen or chilled food is "frozen_refrigerated_food" even when ambient food is also named. In '
            '"category_value_text", name the products and any special handling, such as frozen, refrigerated '
            'or hazardous.'
        ),
        'vendor': None,
    },
}
