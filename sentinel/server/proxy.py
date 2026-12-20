"""Running behind a reverse proxy (Nginx Proxy Manager, Caddy, Traefik, a Cloudflare tunnel...).

A proxy connects to Sentinel itself, so every request seems to come from the proxy, over whatever scheme the proxy used.
When the request comes from an address in server.trusted_proxies, believe the headers the proxy adds instead:
X-Forwarded-Proto / CF-Visitor for http vs https, and CF-Connecting-IP / X-Real-IP / X-Forwarded-For for the caller.
Requests from anywhere else keep what the connection says, so nobody can fake their address or HTTPS by sending the
headers themselves. Uvicorn's own proxy handling is turned off (see main.run): this one takes address ranges.
"""
from __future__ import annotations

import ipaddress
from typing import Callable, Iterable

Net = ipaddress.IPv4Network | ipaddress.IPv6Network


def parse_nets(entries: Iterable) -> tuple[list[Net], list[str]]:
    """Addresses and ranges ("192.168.1.5", "10.0.0.0/8", "::1") -> networks, plus the entries that weren't valid."""
    nets, bad = [], []
    for e in entries or []:
        s = str(e).strip()
        if not s:
            continue
        try:
            nets.append(ipaddress.ip_network(s, strict=False))
        except ValueError:
            bad.append(s)
    return nets, bad


def in_nets(ip: str, nets: list[Net]) -> bool:
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return any(a in n for n in nets)


class ForwardedMiddleware:
    """ASGI middleware: applies a trusted proxy's X-Forwarded-* headers to the request (HTTP and websockets)."""

    def __init__(self, app, trusted: Callable[[], Iterable]):
        self.app, self._trusted = app, trusted
        self._key, self._nets = None, []

    def nets(self) -> list[Net]:
        t = tuple(str(x) for x in (self._trusted() or []))
        if t != self._key:
            self._key, self._nets = t, parse_nets(t)[0]
        return self._nets

    async def __call__(self, scope, receive, send):
        if scope["type"] in ("http", "websocket") and scope.get("client"):
            peer = scope["client"][0]
            nets = self.nets()
            if nets and in_nets(peer, nets):
                h = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers") or []}
                proto = (h.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
                if not proto and "cf-visitor" in h:
                    proto = "https" if '"https"' in h["cf-visitor"] else "http"
                ip = (h.get("cf-connecting-ip") or h.get("x-real-ip") or "").strip()
                if not ip and h.get("x-forwarded-for"):
                    # Rightmost address that isn't one of our proxies: the one the outermost trusted proxy saw.
                    for cand in reversed([x.strip() for x in h["x-forwarded-for"].split(",") if x.strip()]):
                        ip = cand
                        if not in_nets(cand, nets):
                            break
                scope = dict(scope)
                scope["sentinel_proxy"] = peer
                if proto in ("http", "https"):
                    scope["scheme"] = ("wss" if proto == "https" else "ws") if scope["type"] == "websocket" else proto
                if ip:
                    try:
                        ipaddress.ip_address(ip)
                        scope["client"] = (ip, scope["client"][1])
                    except ValueError:
                        pass
        await self.app(scope, receive, send)
