"""Qualify run log (ICP_discovery_logging). Port of frontend/src/api/icpDiscoveryLog.js.

Review-only: nothing reads it back, so callers treat failures as non-fatal.
"""

from __future__ import annotations

from app.core.auth import CurrentUser
from app.core.db import one
from app.core.endpoint import endpoint
from app.core.errors import AppError

DISCOVERY_LOG_TABLE = "ICP_discovery_logging"


def _ids(value) -> list[str]:
    if not isinstance(value, list):
        return []
    return list(dict.fromkeys(str(x or "").strip() for x in value if str(x or "").strip()))


async def log_icp_discovery_db(
    db, icp_id: str, user_criteria=None, resolved_criteria=None, question_logging=None, corpus_site_ids=None, corpus_account_ids=None
) -> str | None:
    if not icp_id:
        raise AppError("icpId is required to log a discovery run")
    data = await one(
        db.from_(DISCOVERY_LOG_TABLE)
        .insert(
            {
                "icp_id": icp_id,
                "user_criteria": str(user_criteria or "").strip(),
                "resolved_criteria": str(resolved_criteria or "").strip(),
                "question_logging": question_logging if isinstance(question_logging, dict) else {},
                "corpus_site_ids": _ids(corpus_site_ids),
                "corpus_account_ids": _ids(corpus_account_ids),
            }
        )
        .select("discovery_id")
    )
    return (data or {}).get("discovery_id")


@endpoint("icp")
async def log_discovery(
    user: CurrentUser,
    icp_id: str = "",
    user_criteria: str | None = None,
    resolved_criteria: str | None = None,
    question_logging: dict | None = None,
    corpus_site_ids: list | None = None,
    corpus_account_ids: list | None = None,
) -> str | None:
    return await log_icp_discovery_db(user.db, icp_id, user_criteria, resolved_criteria, question_logging, corpus_site_ids, corpus_account_ids)
