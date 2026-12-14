"""A small async client for Sentinel's HTTP API."""
from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator
from typing import Any

import aiohttp

_LOGGER = logging.getLogger(__name__)


class SentinelError(Exception):
    """Sentinel answered with an error or couldn't be reached."""


class SentinelAuthError(SentinelError):
    """Wrong credentials or the token was revoked."""


class SentinelApi:
    def __init__(self, session: aiohttp.ClientSession, url: str, token: str | None = None, verify_ssl: bool = False) -> None:
        self.session = session
        self.url = url.rstrip("/")
        self.token = token
        self.ssl = None if verify_ssl else False

    @property
    def headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.token}"} if self.token else {}

    async def request(self, method: str, path: str, *, json_body: Any = None, params: dict | None = None,
                      timeout: float = 20, raw: bool = False) -> Any:
        try:
            async with self.session.request(method, f"{self.url}/{path.lstrip('/')}", json=json_body, params=params,
                                            headers=self.headers, ssl=self.ssl,
                                            timeout=aiohttp.ClientTimeout(total=timeout)) as r:
                if r.status == 401:
                    raise SentinelAuthError("Sentinel refused the credentials")
                if r.status >= 400:
                    try:
                        detail = (await r.json()).get("detail") or r.reason
                    except Exception:  # noqa: BLE001
                        detail = r.reason
                    raise SentinelError(f"{r.status}: {detail}")
                if raw:
                    return await r.read()
                if "json" in (r.headers.get("content-type") or ""):
                    return await r.json()
                return await r.text()
        except (aiohttp.ClientError, asyncio.TimeoutError) as e:
            raise SentinelError(f"Can't reach Sentinel at {self.url}: {e}") from e

    async def get(self, path: str, **kw) -> Any:
        return await self.request("GET", path, **kw)

    async def post(self, path: str, body: Any = None, **kw) -> Any:
        return await self.request("POST", path, json_body=body if body is not None else {}, **kw)

    async def login(self, username: str, password: str) -> str:
        """Sign in and create a long-lived API token for Home Assistant."""
        try:
            async with self.session.post(f"{self.url}/api/auth/login", json={"username": username, "password": password, "device": "Home Assistant"},
                                         ssl=self.ssl, timeout=aiohttp.ClientTimeout(total=20)) as r:
                if r.status == 401:
                    raise SentinelAuthError("Wrong username or password")
                r.raise_for_status()
                session_token = (await r.json()).get("token")
        except (aiohttp.ClientError, asyncio.TimeoutError) as e:
            raise SentinelError(f"Can't reach Sentinel at {self.url}: {e}") from e
        if not session_token:  # sign-in turned off on the server
            return ""
        self.token = session_token
        tok = (await self.post("api/auth/tokens", {"name": "Home Assistant"}))["token"]
        try:
            await self.post("api/auth/logout")
        except SentinelError:
            pass
        self.token = tok
        return tok

    async def events(self) -> AsyncIterator[dict]:
        """Sentinel's live event stream (server-sent events), one dict per message. Ends when the connection drops."""
        async with self.session.get(f"{self.url}/api/stream", headers=self.headers, ssl=self.ssl,
                                    timeout=aiohttp.ClientTimeout(total=None, sock_read=90)) as r:
            if r.status == 401:
                raise SentinelAuthError("Sentinel refused the credentials")
            r.raise_for_status()
            buf = ""
            async for chunk in r.content.iter_any():
                buf += chunk.decode("utf-8", "replace")
                while "\n\n" in buf:
                    block, buf = buf.split("\n\n", 1)
                    data = "\n".join(line[5:].lstrip() for line in block.splitlines() if line.startswith("data:"))
                    if data:
                        try:
                            yield json.loads(data)
                        except ValueError:
                            _LOGGER.debug("bad event line: %s", data[:200])
