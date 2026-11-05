"""FastAPI entry point. Every route lives under /api/v1."""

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


@asynccontextmanager
async def lifespan(_: FastAPI):
    yield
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
