import os

# Never reach real services from tests.
os.environ.update(
    SUPABASE_URL="https://supabase.test",
    SUPABASE_ANON_KEY="anon-test",
    SUPABASE_SERVICE_ROLE_KEY="service-test",
    OPENAI_API_KEY="sk-test",
    GOOGLE_MAPS_SERVER_KEY="maps-test",
    SLACK_SIGNING_SECRET="slack-secret",
    SLACK_BOT_TOKEN="",
    SES_SMTP_USER="",
    SES_SMTP_PASSWORD="",
    RESEARCH_TRIGGER_URL="https://research-trigger.test/",
)
