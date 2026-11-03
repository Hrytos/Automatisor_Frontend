"""Per-request values that outbound calls need (the browser's IP for audit rows)."""

from contextvars import ContextVar

from fastapi import Request

client_ip: ContextVar[str | None] = ContextVar("client_ip", default=None)


def remember_client_ip(request: Request) -> None:
    """First X-Forwarded-For hop (Amplify / load balancer), else the socket peer."""
    forwarded = request.headers.get("x-forwarded-for", "")
    ip = forwarded.split(",")[0].strip() if forwarded else ""
    if not ip and request.client:
        ip = request.client.host
    client_ip.set(ip or None)
