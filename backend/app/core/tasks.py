"""Fire-and-forget work started by a request (the browser used to run these without awaiting)."""

from __future__ import annotations

import asyncio
import logging
from typing import Awaitable

log = logging.getLogger("app.tasks")
_running: set[asyncio.Task] = set()


def spawn(coro: Awaitable, label: str) -> asyncio.Task:
    """Run `coro` in the background, keep a reference, and log failures."""

    async def runner():
        try:
            return await coro
        except Exception:  # noqa: BLE001
            log.exception("[%s] background task failed", label)
            return None

    task = asyncio.create_task(runner())
    _running.add(task)
    task.add_done_callback(_running.discard)
    return task
