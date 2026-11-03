from fastapi import APIRouter, Depends

from app.core.auth import CurrentUser, get_current_user
from app.core.jobs import get_job

router = APIRouter(prefix="/jobs", tags=["jobs"])


@router.get("/{job_id}")
async def job_status(job_id: str, user: CurrentUser = Depends(get_current_user)) -> dict:
    return get_job(job_id, user.id)
