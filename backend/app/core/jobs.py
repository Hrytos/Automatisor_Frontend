"""In-process background jobs with progress, for runs longer than an HTTP request should take.

POST any endpoint with `"__job": true` in the body to get `{jobId}` back immediately; then
poll `GET /api/v1/jobs/{jobId}`. Jobs live in this process's memory (one ECS task); an
unknown id is reported as `unknown` and the browser shows "interrupted, try again".
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from contextvars import ContextVar
from typing import Any, Awaitable

from fastapi.encoders import jsonable_encoder

log = logging.getLogger("app.jobs")

JOB_TTL_SECONDS = 60 * 60
_jobs: dict[str, dict] = {}
_tasks: set[asyncio.Task] = set()
_current: ContextVar[str | None] = ContextVar("current_job", default=None)


def report_progress(**progress: Any) -> None:
    """Called from inside a job (e.g. phase/current/total). No-op outside one."""
    job_id = _current.get()
    if job_id and job_id in _jobs:
        _jobs[job_id]["progress"] = jsonable_encoder(progress)
        _jobs[job_id]["updatedAt"] = time.time()


def _prune() -> None:
    cutoff = time.time() - JOB_TTL_SECONDS
    for jid in [j for j, v in _jobs.items() if v["status"] != "running" and v["updatedAt"] < cutoff]:
        _jobs.pop(jid, None)


def start_job(coro: Awaitable, owner: str, label: str) -> str:
    _prune()
    job_id = uuid.uuid4().hex
    _jobs[job_id] = {"id": job_id, "owner": owner, "label": label, "status": "running", "progress": None, "result": None, "error": None, "updatedAt": time.time()}

    async def runner():
        _current.set(job_id)
        try:
            result = await coro
            _jobs[job_id].update(status="succeeded", result=jsonable_encoder(result), updatedAt=time.time())
        except Exception as err:  # noqa: BLE001
            log.exception("[%s] job failed", label)
            status = getattr(err, "status_code", None) or getattr(err, "status", None)
            _jobs[job_id].update(
                status="failed", error={"message": getattr(err, "message", None) or str(err) or "Job failed", "status": status}, updatedAt=time.time()
            )

    task = asyncio.create_task(runner())
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return job_id


def get_job(job_id: str, owner: str) -> dict:
    job = _jobs.get(job_id)
    if not job or job["owner"] != owner:
        return {"id": job_id, "status": "unknown"}
    return {k: v for k, v in job.items() if k != "owner"}
