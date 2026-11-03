"""Turn errors into `{ "error": "<message>" }` JSON, the shape the frontend reads."""

from __future__ import annotations

import logging

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from postgrest.exceptions import APIError

log = logging.getLogger("app")


class AppError(Exception):
    """An expected failure with a message safe to show the user."""

    def __init__(self, message: str, status_code: int = 400, code: str | None = None, extra: dict | None = None):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code
        self.extra = extra or {}


def _body(message: str, code: str | None = None) -> dict:
    return {"error": message, **({"code": code} if code else {})}


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError):
        return JSONResponse(_body(exc.message, exc.code) | exc.extra, status_code=exc.status_code)

    @app.exception_handler(HTTPException)
    async def _http_error(_: Request, exc: HTTPException):
        return JSONResponse(_body(str(exc.detail)), status_code=exc.status_code)

    @app.exception_handler(APIError)
    async def _db_error(_: Request, exc: APIError):
        # Same message supabase-js surfaced as error.message.
        return JSONResponse(_body(exc.message or "Database error", exc.code), status_code=400)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(_: Request, exc: RequestValidationError):
        return JSONResponse(_body("Invalid request", "validation_error") | {"detail": exc.errors()}, status_code=422)

    @app.exception_handler(Exception)
    async def _unexpected(_: Request, exc: Exception):
        log.exception("unhandled error")
        return JSONResponse(_body(str(exc) or "Unexpected server error"), status_code=500)
