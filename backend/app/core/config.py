"""Settings read from the environment (or backend/.env in development)."""

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", ".env.local"), extra="ignore")

    supabase_url: str = ""
    supabase_anon_key: str = ""
    supabase_service_role_key: str = ""
    # Optional. When set, JWTs are verified locally (HS256) instead of asking Supabase Auth.
    supabase_jwt_secret: str = ""

    openai_api_key: str = ""
    # Default model for every AI feature (scripts/regenerate-team-fitment.mjs uses the same).
    openai_model: str = "gpt-5.6-luna"

    # Server-side Google Places key for Discover (Places API New, text search). Must not be
    # referrer-restricted. The browser keeps its own key for the address picker.
    google_maps_server_key: str = ""

    # Comma-separated browser origins allowed to call the API directly (dev, or no Amplify rewrite).
    cors_origins: str = "http://localhost:5173"

    # Public app URL used in email links.
    site_url: str = "http://localhost:5173"

    # Optional logo.dev token for account logos (else Google favicons, as in the browser).
    logo_dev_token: str = ""

    # Public app URL used by approval and invite emails (was APP_URL on the edge functions).
    app_url: str = "https://app.automatisor.com"

    # Amazon SES over SMTP (same secrets the edge functions used).
    ses_smtp_user: str = ""
    ses_smtp_password: str = ""
    ses_smtp_host: str = "email-smtp.us-east-1.amazonaws.com"
    ses_smtp_port: int = 587
    ses_from_email: str = "notifications@automatisor.com"
    ses_from_name: str = "Automatisor"

    # Slack signup approvals.
    slack_bot_token: str = ""
    slack_signing_secret: str = ""
    slack_signup_channel_id: str = ""
    # Optional comma-separated Slack user ids allowed to press Approve.
    slack_approver_user_ids: str = ""

    # Research request notifications.
    slack_research_channel_id: str = ""
    asana_access_token: str = ""
    asana_project_gid: str = ""

    # Logo shown in chat-share emails (defaults to <app_url>/automatisor-logo.png).
    email_logo_url: str = ""

    # Your research-trigger Lambda's Function URL (it starts the sources container on AWS Batch).
    research_trigger_url: str = ""

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
