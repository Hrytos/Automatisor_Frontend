// Hardcoded campaign info for this POC — just for showcasing what the
// campaign card looks like. Not backed by Supabase; only account data
// (in the ABM_poc table) is dynamic.
export const campaign = {
  name: 'Modex 2026 Target list',
  tags: ['Retail', 'Enterprise', 'Jason'],
  team: [
    { name: 'Jason Wells', src: 'https://i.pravatar.cc/64?img=13' },
    { name: 'Maria Chen', label: 'M', background: '#fa8c16', color: '#fff' },
    { name: 'Robert Alvarez', label: 'R' },
    { name: 'Susan Keller', label: 'S' },
    { name: 'Thomas Reilly', label: 'T' },
  ],
  status: 'Active',
  startedOn: '2026-02-03',
  latestUpdate: 'Engagement from site leader at Target - Oconomowac, WI',
}
