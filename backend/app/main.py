"""FastAPI entry point. Every route lives under /api/v1."""

import asyncio
import logging
import pkgutil
from contextlib import asynccontextmanager
from importlib import import_module

from fastapi import APIRouter, FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import routes
from app.core.config import get_settings
from app.core.db import close_http_client
from app.core.errors import install_error_handlers

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
# httpx logs every Supabase request at INFO. The API access line is enough.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


async def _send_due_loop(interval: int) -> None:
    """Send due campaign emails every `interval` seconds (was the nylas-send-due schedule).

    claim_due_campaign_steps claims rows atomically, so several API instances can run this.
    """
    from app.domain.nylas.campaign import send_due_steps

    log = logging.getLogger("app.nylas")
    while True:
        await asyncio.sleep(interval)
        try:
            result = await send_due_steps(limit=25)
            if result.get("sent") or result.get("failed"):
                log.info("[nylas-send-due] %s", result)
        except Exception:  # noqa: BLE001
            log.exception("[nylas-send-due] run failed")


async def _hubspot_sync_loop(interval: int) -> None:
    """Two-way HubSpot catch-up for every connected team (was the hubspot-sync-all schedule)."""
    from app.domain.hubspot import sync_all_teams

    log = logging.getLogger("app.hubspot")
    while True:
        await asyncio.sleep(interval)
        try:
            results = await sync_all_teams()
            if results:
                log.info("[hubspot-sync-all] %s", results)
        except Exception:  # noqa: BLE001
            log.exception("[hubspot-sync-all] run failed")


@asynccontextmanager
async def lifespan(_: FastAPI):
    s = get_settings()
    tasks = []
    if s.nylas_api_key and s.nylas_send_due_interval_seconds > 0:
        tasks.append(asyncio.create_task(_send_due_loop(s.nylas_send_due_interval_seconds)))
    if s.hubspot_client_id and s.hubspot_sync_interval_seconds > 0:
        tasks.append(asyncio.create_task(_hubspot_sync_loop(s.hubspot_sync_interval_seconds)))
    yield
    for task in tasks:
        task.cancel()
    await close_http_client()


def build_api_router() -> APIRouter:
    api = APIRouter(prefix="/api/v1")
    for mod in sorted(pkgutil.iter_modules(routes.__path__), key=lambda m: m.name):
        module = import_module(f"app.routes.{mod.name}")
        router = getattr(module, "router", None)
        if router is not None:
            api.include_router(router)
    return api


def create_app() -> FastAPI:
    app = FastAPI(title="Automatisor API", version="0.1.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=get_settings().cors_origin_list,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["Authorization", "Content-Type"],
    )
    install_error_handlers(app)
    app.include_router(build_api_router())
    return app


app = create_app()
