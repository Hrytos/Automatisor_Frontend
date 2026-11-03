from fastapi import APIRouter, Depends

from app.core.auth import CurrentUser, get_current_user

router = APIRouter(tags=["health"])


@router.get("/health")
async def health() -> dict:
    return {"ok": True}


@router.get("/health/auth")
async def health_auth(user: CurrentUser = Depends(get_current_user)) -> dict:
    return {"ok": True, "userId": user.id}
