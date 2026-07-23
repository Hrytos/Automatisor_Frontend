-- Patch existing ABM_poc people rows to include email (required for campaign launch).
-- Run in Supabase SQL editor if your live data was seeded before emails existed.

update "ABM_poc"
set people = '[
  {"key":"1","name":"Jason S. Huey","email":"jason.huey@target.com","linkedinUrl":"https://www.linkedin.com/in/jason-huey","designation":"Head of Fulfilment","location":"Denver, CO, United States","department":"Fulfillment","seniority":"Functional Leadership","isTarget":true},
  {"key":"2","name":"Maria Chen","email":"maria.chen@target.com","linkedinUrl":"https://www.linkedin.com/in/maria-chen","designation":"VP of Supply Chain","location":"Minneapolis, MN, United States","department":"Supply Chain","seniority":"C-Suite","isTarget":true},
  {"key":"3","name":"Robert Alvarez","email":"robert.alvarez@target.com","linkedinUrl":"https://www.linkedin.com/in/robert-alvarez","designation":"Distribution Center Manager","location":"Waco, TX, United States","department":"Distribution","seniority":"Mid-level Management","isTarget":false},
  {"key":"4","name":"Susan Keller","email":"susan.keller@target.com","linkedinUrl":"https://www.linkedin.com/in/susan-keller","designation":"Director of Operations","location":"Plainfield, IN, United States","department":"Operations","seniority":"Functional Leadership","isTarget":true},
  {"key":"5","name":"David Okafor","email":"david.okafor@target.com","linkedinUrl":"https://www.linkedin.com/in/david-okafor","designation":"IT Systems Analyst","location":"Groveport, OH, United States","department":"IT","seniority":"Execution","isTarget":false},
  {"key":"6","name":"Karen Whitfield","email":"karen.whitfield@target.com","linkedinUrl":"https://www.linkedin.com/in/karen-whitfield","designation":"HR Business Partner","location":"Reno, NV, United States","department":"HR","seniority":"Mid-level Management","isTarget":false},
  {"key":"7","name":"Thomas Reilly","email":"thomas.reilly@target.com","linkedinUrl":"https://www.linkedin.com/in/thomas-reilly","designation":"Chief Executive Officer","location":"Minneapolis, MN, United States","department":"C-Suite","seniority":"C-Suite","isTarget":true},
  {"key":"8","name":"Linda Park","email":"linda.park@target.com","linkedinUrl":"https://www.linkedin.com/in/linda-park","designation":"Transportation Coordinator","location":"Oconomowoc, WI, United States","department":"Transportation","seniority":"Execution","isTarget":false}
]'::jsonb
where account_name = 'Target';
