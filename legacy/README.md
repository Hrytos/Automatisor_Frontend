# Legacy code (reference only)

Nothing in here is built, deployed, or imported by the app. It is kept so the old behaviour can be looked up.

| Folder | What it was | Replaced by |
|---|---|---|
| `supabase/functions/` | Supabase edge functions: signup, approval, Slack card, team provisioning, invites, research notice, chat sharing | `backend/app/domain/` (`signup.py`, `admin.py`, `research_requests.py`, `chat_share.py`) and `backend/app/routes/webhooks.py` |
| `lambda/openai-chat/`, `lambda/template.yaml`, `lambda/test-event.json` | AWS Lambda that proxied browser OpenAI calls (stack `abm-openai-chat`) | Each feature's own backend route (Platform-Agent's raw route is on the `feature/platform-agent` branch) |
| `scripts/deploy-openai-*.mjs` | Deploy scripts for the OpenAI edge function and Lambda | Not needed |
| `solution-finder/` | Pre-port onboarding dev harness | `backend/app/domain/onboarding.py` |
| `copilot-poc/` | Saved Ask runs from an earlier experiment | Not needed |

The research-trigger Lambda is still live and stays in `lambda/research-trigger/`.

Until the FastAPI backend is live, production still runs the edge functions and the OpenAI Lambda from `main`. Deploy those from `main` if they need a fix.
