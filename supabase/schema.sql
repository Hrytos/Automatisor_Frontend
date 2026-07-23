  -- ============================================================
  -- ABM POC Schema + Seed Data
  -- Single table design: one row per account, all nested data
  -- (facilities, signals, people, notes, messaging, sequence, states)
  -- lives in JSONB columns on that row.
  --
  -- The campaign card itself (name/tags/team/status/dates) is just
  -- hardcoded in the frontend (src/campaign.js) for this POC — it's
  -- not stored here.
  --
  -- Run this in the Supabase SQL editor (or via psql) once.
  -- ============================================================

  drop table if exists "ABM_poc";

  create table "ABM_poc" (
    id                       uuid primary key default gen_random_uuid(),
    created_at               timestamptz not null default now(),

    -- Account fields
    account_name             text not null,
    account_domain           text,
    account_logo             text,
    active_state             text not null default 'New Account',
    paused                   boolean not null default false,
    goal                     text not null default '',
    note                     text not null default '',

    -- Nested / detail data (JSON blobs, each item keyed by a local "key")
    facilities               jsonb not null default '[]',
    account_level_signals    jsonb not null default '[]',
    facility_level_signals   jsonb not null default '[]',
    people                   jsonb not null default '[]',
    engagement_heatmap       jsonb,
    note_comments            jsonb not null default '[]',
    messaging_content        jsonb not null default '{}',
    -- Sequences + created campaigns by department/seniority:
    -- { "default": [...email/wait nodes], "campaigns": [{ department, seniority, sequence, recipients, ... }] }
    -- Legacy flat arrays of nodes are still supported (treated as default).
    campaign_sequence        jsonb not null default '{"default":[],"campaigns":[]}',

    -- Per-campaign-stage canned column content (states[] from the old mock),
    -- looked up by "active_state" above.
    states                   jsonb not null default '[]'
  );

  -- ----------------------------------------------------------------
  -- SEED DATA — the "Target" account, mirroring the original mock content
  -- ----------------------------------------------------------------

  insert into "ABM_poc" (
    account_name, account_domain, account_logo, active_state,
    facilities, account_level_signals, facility_level_signals, people, engagement_heatmap,
    note_comments, messaging_content, campaign_sequence, states
  ) values (
    'Target',
    'target.com',
    'https://logo.clearbit.com/target.com',
    'Campaign in Progress',

    -- facilities (wrapped object shape used by the live DB)
    '{
      "company": "Target",
      "facilities": [
        {"key":"1","address":"1100 Valley Rd, Oconomowoc, WI 53066","notes":"","preAssessmentStatus":"none","inCohort":false},
        {"key":"2","address":"2859 Rohr Rd, Groveport, OH 43125","notes":"","preAssessmentStatus":"done","inCohort":false},
        {"key":"3","address":"4750 Lakeview Dr, Plainfield, IN 46168","notes":"","preAssessmentStatus":"none","inCohort":true},
        {"key":"4","address":"900 Distribution Pkwy, Waco, TX 76712","notes":"","preAssessmentStatus":"done","inCohort":true},
        {"key":"5","address":"215 Commerce Blvd, Reno, NV 89502","notes":"","preAssessmentStatus":"running","inCohort":false}
      ]
    }',

    -- account_level_signals
    '[
      {"key":"1","signal":"New initiative announced","value":"2026, company-wide automation initiative launched.","description":"Target announced a company-wide automation initiative aimed at increasing warehouse efficiency across their distribution network.","confidence":"High"},
      {"key":"2","signal":"C-level leadership change","value":"2025, new VP of Supply Chain hired.","description":"Target hired a new VP of Supply Chain with a background in warehouse automation, signaling investment in modernization.","confidence":"High"},
      {"key":"3","signal":"Corporate level budget allocated","value":"2026, $50M allocated for facility upgrades.","description":"Target''s board approved a $50M budget for facility upgrades and equipment modernization across key distribution centers.","confidence":"High"},
      {"key":"4","signal":"Increased hiring in logistics","value":"2026, 200+ logistics roles posted.","description":"Target posted over 200 open logistics and warehouse operations roles, indicating expansion of distribution capacity.","confidence":"High"},
      {"key":"5","signal":"Customer win","value":"2016, new customer relationship established with a Tier 1 automotive supplier.","description":"In 2016, Target collaborated with a Tier 1 automotive supplier to address logistics challenges, resulting in a new customer relationship.","confidence":"Medium"},
      {"key":"6","signal":"Public statement on automation","value":"2025, executive mentioned automation plans in earnings call.","description":"During the Q3 earnings call, Target''s COO mentioned plans to explore automation solutions for outdated facilities, without committing to a timeline.","confidence":"Medium"},
      {"key":"7","signal":"Executive turnover","value":"2025, regional operations director departed.","description":"A regional operations director departed abruptly, which may indicate organizational instability or a coming strategic shift.","confidence":"Medium"}
    ]',

    -- facility_level_signals
    '[
      {"key":"1","facility":"1100 Valley Rd, Oconomowoc, WI 53066","signal":"Building permit for new racking detected","value":"Permit filed 2026 for racking expansion.","description":"Facility filed a building permit for new pallet racking installation, indicating capacity expansion plans.","confidence":"High"},
      {"key":"2","facility":"1100 Valley Rd, Oconomowoc, WI 53066","signal":"Severe labor overtime detected","value":"32% overtime hours logged in Q2 2026.","description":"Facility logged significantly higher overtime hours in Q2, suggesting understaffing or seasonal demand spikes.","confidence":"Medium"},
      {"key":"3","facility":"2859 Rohr Rd, Groveport, OH 43125","signal":"Recent OSHA investigation observed","value":"OSHA inspection opened March 2026.","description":"An OSHA safety inspection was opened at this facility, often preceding investment in safety or automation equipment.","confidence":"High"},
      {"key":"4","facility":"4750 Lakeview Dr, Plainfield, IN 46168","signal":"New racking system installed","value":"Automated racking system installed Q1 2026.","description":"Facility completed installation of a new automated storage and retrieval racking system.","confidence":"High"},
      {"key":"5","facility":"4750 Lakeview Dr, Plainfield, IN 46168","signal":"Increased turnover reported","value":"18% increase in staff turnover YoY.","description":"Facility reported elevated staff turnover, which may indicate operational strain or upcoming restructuring.","confidence":"Medium"},
      {"key":"6","facility":"900 Distribution Pkwy, Waco, TX 76712","signal":"Facility expansion permit filed","value":"50,000 sq ft expansion permit filed.","description":"A permit was filed for a 50,000 sq ft warehouse expansion at this facility.","confidence":"High"},
      {"key":"7","facility":"215 Commerce Blvd, Reno, NV 89502","signal":"Equipment lease expiring","value":"Forklift fleet lease expires Q4 2026.","description":"The facility''s material handling equipment lease is expiring soon, a common trigger for re-evaluating vendors.","confidence":"Medium"}
    ]',

    -- people (email required for Smartlead campaign launch)
    '[
      {"key":"1","name":"Jason S. Huey","email":"jason.huey@target.com","linkedinUrl":"https://www.linkedin.com/in/jason-huey","designation":"Head of Fulfilment","location":"Denver, CO, United States","department":"Fulfillment","seniority":"Functional Leadership","isTarget":true},
      {"key":"2","name":"Maria Chen","email":"maria.chen@target.com","linkedinUrl":"https://www.linkedin.com/in/maria-chen","designation":"VP of Supply Chain","location":"Minneapolis, MN, United States","department":"Supply Chain","seniority":"C-Suite","isTarget":true},
      {"key":"3","name":"Robert Alvarez","email":"robert.alvarez@target.com","linkedinUrl":"https://www.linkedin.com/in/robert-alvarez","designation":"Distribution Center Manager","location":"Waco, TX, United States","department":"Distribution","seniority":"Mid-level Management","isTarget":false},
      {"key":"4","name":"Susan Keller","email":"susan.keller@target.com","linkedinUrl":"https://www.linkedin.com/in/susan-keller","designation":"Director of Operations","location":"Plainfield, IN, United States","department":"Operations","seniority":"Functional Leadership","isTarget":true},
      {"key":"5","name":"David Okafor","email":"david.okafor@target.com","linkedinUrl":"https://www.linkedin.com/in/david-okafor","designation":"IT Systems Analyst","location":"Groveport, OH, United States","department":"IT","seniority":"Execution","isTarget":false},
      {"key":"6","name":"Karen Whitfield","email":"karen.whitfield@target.com","linkedinUrl":"https://www.linkedin.com/in/karen-whitfield","designation":"HR Business Partner","location":"Reno, NV, United States","department":"HR","seniority":"Mid-level Management","isTarget":false},
      {"key":"7","name":"Thomas Reilly","email":"thomas.reilly@target.com","linkedinUrl":"https://www.linkedin.com/in/thomas-reilly","designation":"Chief Executive Officer","location":"Minneapolis, MN, United States","department":"C-Suite","seniority":"C-Suite","isTarget":true},
      {"key":"8","name":"Linda Park","email":"linda.park@target.com","linkedinUrl":"https://www.linkedin.com/in/linda-park","designation":"Transportation Coordinator","location":"Oconomowoc, WI, United States","department":"Transportation","seniority":"Execution","isTarget":false}
    ]',

    -- engagement_heatmap
    '{
      "steps": ["Step 1","Step 2","Step 3"],
      "sections": [
        {
          "name": "Fulfilment/Operations",
          "rows": [
            {"role":"Vice President","peopleTargeted":2,"steps":[{"high":1,"medium":1},{"high":1,"medium":1},{"high":1,"medium":1}],"goalMet":1},
            {"role":"Director/Head","peopleTargeted":5,"steps":[{"high":4,"medium":1},{"high":2,"medium":3},{"high":2,"medium":3}],"goalMet":1},
            {"role":"Manager","peopleTargeted":12,"steps":[{"high":9,"medium":3},{"high":5,"medium":7},{"high":5,"medium":7}],"goalMet":3}
          ]
        },
        {
          "name": "Other",
          "rows": [
            {"role":"IT - Leadership","peopleTargeted":2,"steps":[{"high":2},{"high":1,"medium":1},{"high":1,"medium":1}],"goalMet":"-"},
            {"role":"IT - Execution","peopleTargeted":5,"steps":[{"high":2,"medium":3},{"high":1,"medium":4},{"high":1,"medium":4}],"goalMet":1},
            {"role":"Procurement - Leadership","peopleTargeted":2,"steps":[{"medium":2},{"medium":2},{"medium":2}],"goalMet":"-"},
            {"role":"HR - Leadership","peopleTargeted":2,"steps":[{"high":1,"medium":1},{"high":1,"medium":1},{"high":1,"medium":1}],"goalMet":1}
          ]
        },
        {
          "name": "C - level",
          "rows": [
            {"role":"CEO","peopleTargeted":1,"steps":[{"high":1},{"medium":1},{"medium":1}],"goalMet":"-"},
            {"role":"CFO","peopleTargeted":1,"steps":[{"medium":1},{"medium":1},{"medium":1}],"goalMet":"-"},
            {"role":"Chief Business Officer","peopleTargeted":1,"steps":[{"high":1},{"high":1},{"high":1}],"goalMet":1}
          ]
        }
      ]
    }',

    -- note_comments
    '[
      {"key":"1","author":"Maria Chen","timestamp":"2026-07-18T14:14:00-05:00","text":"Reached out to Jason, waiting to hear back on the pre-assessment."},
      {"key":"2","author":"Robert Alvarez","timestamp":"2026-07-20T09:02:00-05:00","text":"Facility visit scheduled for next week at the Waco DC."}
    ]',

    -- messaging_content (keyed by department)
    '{
      "Fulfillment": {
        "insights": "Fulfillment leadership has flagged capacity constraints heading into peak season, with racking expansion already underway at two facilities. Overtime hours have climbed steadily over the last two quarters as order volume outpaces current throughput. Site leaders have raised the issue in the last three quarterly business reviews without a committed resolution. A recently filed building permit for additional racking suggests budget has already been earmarked for expansion. Peer facilities in the same network have started similar upgrades, creating internal pressure to keep pace.",
        "strategy": "Position the offering as a way to de-risk peak-season throughput, emphasizing rapid deployment alongside existing racking upgrades. Lead with language that acknowledges the operational pressure they''re already under rather than introducing a new initiative from scratch. Frame the solution as complementary to, not competitive with, the racking expansion already in motion. Use peer-network momentum as social proof, since other sites are already moving in this direction. Keep the tone practical and outcome-focused rather than aspirational, since this buyer group responds better to concrete throughput numbers than vision statements.",
        "recommendations": "Lead with a capacity-planning ROI calculator and a case study from a similar-sized fulfillment network. Bring a one-page throughput comparison that shows before/after numbers from a comparable deployment. Offer a working session with their operations team to map current bottlenecks against the proposed solution. Suggest a phased rollout starting with the facility that filed the racking permit, since that site has already signaled intent to invest. Close with a clear next step tied to their peak-season timeline rather than an open-ended follow-up."
      },
      "Distribution": {
        "insights": "Distribution centers are reporting elevated labor overtime, suggesting throughput is outpacing current staffing levels. Several sites have flagged difficulty backfilling open roles quickly enough to keep pace with volume. Turnover in hourly roles has been trending upward, compounding the staffing gap. Facility managers have started requesting temporary labor to cover shortfalls, which is a costlier stopgap than a structural fix. This pattern has repeated across multiple distribution centers in the network, not just one outlier site.",
        "strategy": "Frame the conversation around reducing overtime spend through automation rather than headcount growth. Position the solution as a way to stabilize operations without depending on a tight labor market. Emphasize predictability of output as the core value, since unpredictable staffing is the pain point driving urgency. Avoid language that sounds like it threatens existing headcount, since that can trigger resistance from operations leaders protective of their teams. Anchor the pitch in cost avoidance rather than cost cutting to keep the tone constructive.",
        "recommendations": "Share a labor-cost savings model and offer a facility walkthrough with the automation team. Quantify the current overtime spend and project the delta after deployment using their own numbers where possible. Offer to shadow a shift to observe the actual bottleneck before proposing a specific configuration. Provide references from distribution centers with similar volume and labor profiles. Propose a pilot at the site with the highest overtime spend to generate a fast, visible win."
      },
      "Operations": {
        "insights": "Operations leadership has been vocal about a company-wide efficiency initiative announced this quarter. The initiative has explicit, publicly stated KPIs tied to cost-per-unit and cycle time. Leadership has tied personal performance reviews to progress against these metrics, raising the internal stakes. Early initiative updates have leaned on process changes rather than technology investment, leaving room for a complementary pitch. Several business units are competing internally to show early wins tied to the initiative.",
        "strategy": "Align messaging with the stated efficiency initiative, positioning the solution as a fast path to measurable KPIs. Reference the initiative''s published goals directly rather than introducing separate metrics that require translation. Position the solution as a way to accelerate an already-approved priority rather than compete for new budget. Emphasize speed to measurable impact, since leadership is under pressure to show early results. Keep messaging tied to metrics leadership already reports upward, not new ones they''d need to justify internally.",
        "recommendations": "Propose a pilot program tied directly to the initiative''s published success metrics. Structure the pilot''s reporting cadence to match their existing KPI review cycle. Identify the business unit most publicly behind on initiative goals as the first target, since urgency will be highest there. Prepare a short executive summary framed entirely in the initiative''s own language. Offer to present pilot results at the next internal initiative review to maximize visibility."
      },
      "IT": {
        "insights": "IT has been evaluating systems integration needs following recent warehouse management system upgrades. The upgrade introduced new API endpoints that are not yet fully utilized by downstream tools. Integration backlog has grown as other departments request connections to the new WMS. The team has flagged limited bandwidth to build custom integrations in-house given competing infrastructure projects. Security review requirements have lengthened the timeline for any new system touching the WMS.",
        "strategy": "Emphasize integration simplicity and compatibility with their existing WMS stack. Lead with technical specifics rather than business outcomes, since this audience will scrutinize implementation details early. Address security and review requirements proactively rather than waiting for them to surface as objections. Highlight that integration work reduces their custom-build backlog rather than adding to it. Keep the pitch grounded in architecture diagrams and API documentation rather than high-level narrative.",
        "recommendations": "Offer a technical deep-dive session with their systems architecture team. Provide API documentation and a sandbox environment ahead of any meeting so their engineers can evaluate independently. Prepare answers to likely security and compliance questions before they are asked. Suggest a low-risk, non-production integration as a first proof point. Loop in their security review team early rather than after a decision is close, to avoid late-stage delays."
      },
      "HR": {
        "insights": "HR has flagged rising turnover in frontline roles across multiple facilities. Exit interview data points to physically demanding tasks as a recurring reason for departures. Recruiting costs per hire have increased as the labor market for these roles has tightened. Retention bonuses trialed at two sites produced only short-term improvement. Leadership has asked HR to explore structural causes rather than compensation alone.",
        "strategy": "Highlight how reduced manual workload can improve retention in high-turnover roles. Tie the pitch directly to the exit-interview themes HR has already surfaced internally, rather than introducing new framing. Present the solution as addressing root cause, not just symptoms compensation increases have failed to fix. Use retention and time-to-fill metrics as the primary success measures, since those are what HR already tracks. Keep the tone collaborative, positioning HR as a partner in solving a problem leadership has asked them to own.",
        "recommendations": "Share workforce-impact data from comparable deployments. Bring turnover and time-to-fill benchmarks from similar facility types. Offer to run a brief survey with frontline staff to validate task-level pain points before proposing a configuration. Propose starting with the facility with the highest turnover rate to generate a measurable, attributable improvement. Provide a summary HR can use internally to report progress against the retention mandate from leadership."
      },
      "C-Suite": {
        "insights": "Executive leadership has publicly committed to a modernization roadmap in recent earnings calls. Analysts have asked direct questions about execution timelines on recent investor calls. The roadmap ties modernization progress to medium-term margin targets already communicated externally. Competitors have announced similar initiatives, adding competitive pressure to show visible progress. Internal teams report the roadmap currently lacks a fully scoped execution plan beneath the public commitment.",
        "strategy": "Tie the narrative directly to the public modernization commitment and expected shareholder impact. Frame the solution as a concrete execution step behind a commitment that currently exists mostly at the messaging level. Use competitive and analyst pressure as urgency without appearing to exploit it opportunistically. Keep messaging at the level of margin and shareholder impact rather than operational detail, since that mirrors how this audience already talks about the initiative externally. Position the engagement as a way to convert a public commitment into a demonstrable milestone.",
        "recommendations": "Prepare an executive briefing deck with projected ROI and competitive benchmarking. Include a slide mapping the proposal directly to language used in the most recent earnings call. Provide a simple milestone timeline that could plausibly be referenced in a future investor update. Bring competitive benchmarking that shows peer companies already moving on similar initiatives. Keep the briefing short and outcome-focused, suited for a leadership audience with limited time."
      }
    }',

    -- campaign_sequence (default template + per department/seniority created campaigns)
    '{
      "default": [
        {"key":"email-1","type":"email","subject":"Quick question about your fulfillment expansion","body":"Hi {{first_name}},\n\nI noticed your team recently filed a permit for additional racking at your Oconomowoc facility - congrats on the expansion.\n\nWe''ve helped similar fulfillment networks handle peak-season throughput without adding headcount, and I''d love to share a quick benchmark relevant to your team.\n\nWorth a 15-minute call next week?\n\nBest,\nJason"},
        {"key":"wait-1","type":"wait","days":2},
        {"key":"email-2","type":"email","subject":"Following up - peak season throughput","body":"Hi {{first_name}},\n\nWanted to follow up in case my note below got buried.\n\nA few of your peer networks have started similar racking upgrades this quarter, and we''ve been part of a few of those conversations.\n\nHappy to share what''s worked for them if useful.\n\nBest,\nJason"},
        {"key":"wait-2","type":"wait","days":3},
        {"key":"email-3","type":"email","subject":"One last thought","body":"Hi {{first_name}},\n\nI''ll leave this here in case the timing is better down the line. If a conversation about peak-season throughput becomes relevant, feel free to reach out anytime.\n\nBest,\nJason"}
      ],
      "campaigns": []
    }',

    -- states — the per-stage canned column content, keyed by name (matches active_state above)
    '[
      {
        "name": "New Account",
        "facilities": {"tag":"Discover Facilities"},
        "accountLevelBuyingSignals": null,
        "facilityLevelBuyingSignals": null,
        "people": null,
        "engagement": null
      },
      {
        "name": "Discovering Facilities",
        "facilities": {"tag":"Discovering Facilities","loading":true},
        "accountLevelBuyingSignals": null,
        "facilityLevelBuyingSignals": null,
        "people": null,
        "engagement": null
      },
      {
        "name": "Facilities Discovered",
        "facilities": "29 discovered",
        "accountLevelBuyingSignals": null,
        "facilityLevelBuyingSignals": null,
        "people": null,
        "engagement": null
      },
      {
        "name": "Facilities Selected",
        "facilities": "3 of 29 selected",
        "accountLevelBuyingSignals": {"loading":true},
        "facilityLevelBuyingSignals": {"loading":true},
        "people": {"loading":true},
        "engagement": null
      },
      {
        "name": "Signals & People Discovered",
        "facilities": "3 of 29 selected",
        "accountLevelBuyingSignals": ["Corporate level budget allocated","C-level leadership change","New initiative announced"],
        "facilityLevelBuyingSignals": ["Building permit for new racking detected","Severe labor overtime detected","Recent OSHA investigations observed"],
        "people": [{"src":"https://i.pravatar.cc/64?img=13"},{"label":"K","background":"#fa8c16","color":"#fff"},{"label":"A"},{"label":"B"},{"label":"C"},{"label":"D"},{"label":"E"},{"label":"F"},{"label":"G"},{"label":"H"},{"label":"I"},{"label":"J"}],
        "engagement": "Build 1:1 ABM campaign"
      },
      {
        "name": "Creating Campaign",
        "facilities": "3 of 29 selected",
        "accountLevelBuyingSignals": ["Corporate level budget allocated","C-level leadership change","New initiative announced"],
        "facilityLevelBuyingSignals": ["Building permit for new racking detected","Severe labor overtime detected","Recent OSHA investigations observed"],
        "people": [{"src":"https://i.pravatar.cc/64?img=13"},{"label":"K","background":"#fa8c16","color":"#fff"},{"label":"A"},{"label":"B"},{"label":"C"},{"label":"D"},{"label":"E"},{"label":"F"},{"label":"G"},{"label":"H"},{"label":"I"},{"label":"J"}],
        "engagement": {"label":"Creating Campaign","loading":true}
      },
      {
        "name": "Launch Campaign",
        "facilities": "3 of 29 selected",
        "accountLevelBuyingSignals": ["Corporate level budget allocated","C-level leadership change","New initiative announced"],
        "facilityLevelBuyingSignals": ["Building permit for new racking detected","Severe labor overtime detected","Recent OSHA investigations observed"],
        "people": [{"src":"https://i.pravatar.cc/64?img=13"},{"label":"K","background":"#fa8c16","color":"#fff"},{"label":"A"},{"label":"B"},{"label":"C"},{"label":"D"},{"label":"E"},{"label":"F"},{"label":"G"},{"label":"H"},{"label":"I"},{"label":"J"}],
        "engagement": "Launch Campaign"
      },
      {
        "name": "Campaign in Progress",
        "facilities": "3 of 29 selected",
        "accountLevelBuyingSignals": ["Corporate level budget allocated","C-level leadership change","New initiative announced"],
        "facilityLevelBuyingSignals": ["Building permit for new racking detected","Severe labor overtime detected","Recent OSHA investigations observed"],
        "people": [{"src":"https://i.pravatar.cc/64?img=13"},{"label":"K","background":"#fa8c16","color":"#fff"},{"label":"A"},{"label":"B"},{"label":"C"},{"label":"D"},{"label":"E"},{"label":"F"},{"label":"G"},{"label":"H"},{"label":"I"},{"label":"J"}],
        "engagement": {"progress":30,"engagementLevels":{"high":2,"medium":5,"low":3}}
      }
    ]'
  );
