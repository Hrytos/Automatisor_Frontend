"""Routes for every function registered with `@endpoint` in app.domain."""

import pkgutil
from importlib import import_module

from fastapi import APIRouter, Body, Depends, Request
from fastapi.encoders import jsonable_encoder

from app import domain
from app.core.auth import CurrentUser, get_current_user, get_optional_user
from app.core.endpoint import REGISTRY, Endpoint, bind_args
from app.core.jobs import start_job
from app.core.request_context import remember_client_ip

for _mod in pkgutil.walk_packages(domain.__path__, prefix="app.domain."):
    import_module(_mod.name)

router = APIRouter()


def _handler(ep: Endpoint):
    dep = get_current_user if ep.auth else get_optional_user

    async def handle(
        request: Request,
        body: dict = Body(default_factory=dict),
        user: CurrentUser | None = Depends(dep),
    ):
        remember_client_ip(request)
        body = body or {}
        call = ep.fn(user, **bind_args(ep.fn, body))
        if body.get("__job") and user is not None:
            return {"jobId": start_job(call, user.id, ep.path)}
        return jsonable_encoder(await call)

    handle.__name__ = f"{ep.area}_{ep.name}".replace("-", "_")
    handle.__doc__ = ep.fn.__doc__
    return handle


_seen: set[str] = set()
for _ep in REGISTRY:
    if _ep.path in _seen:
        raise RuntimeError(f"duplicate endpoint {_ep.path}")
    _seen.add(_ep.path)
    router.add_api_route(_ep.path, _handler(_ep), methods=["POST"], tags=[_ep.area])
