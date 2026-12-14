"""Add Sentinel from the integrations page: its address plus a Sentinel username and password (Home Assistant
creates its own token and doesn't keep the password)."""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import voluptuous as vol
from homeassistant.config_entries import ConfigFlow, ConfigFlowResult
from homeassistant.const import CONF_PASSWORD, CONF_USERNAME
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .api import SentinelApi, SentinelAuthError, SentinelError
from .const import CONF_TOKEN, CONF_URL, CONF_VERIFY_SSL, DOMAIN


def _schema(d: Mapping[str, Any] | None = None) -> vol.Schema:
    d = d or {}
    return vol.Schema({
        vol.Required(CONF_URL, default=d.get(CONF_URL, "http://")): str,
        vol.Required(CONF_USERNAME, default=d.get(CONF_USERNAME, "")): str,
        vol.Required(CONF_PASSWORD): str,
        vol.Optional(CONF_VERIFY_SSL, default=d.get(CONF_VERIFY_SSL, False)): bool,
    })


class SentinelConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def _try(self, data: dict) -> tuple[dict | None, dict]:
        url = data[CONF_URL].strip().rstrip("/")
        if not url.startswith(("http://", "https://")):
            url = "http://" + url
        api = SentinelApi(async_get_clientsession(self.hass, verify_ssl=data.get(CONF_VERIFY_SSL, False)), url,
                          verify_ssl=data.get(CONF_VERIFY_SSL, False))
        errors: dict[str, str] = {}
        try:
            token = await api.login(data[CONF_USERNAME].strip(), data[CONF_PASSWORD])
            info = await api.get("api/integration")
        except SentinelAuthError:
            errors["base"] = "invalid_auth"
        except SentinelError as e:
            # signed in fine but Sentinel doesn't know /api/integration: it's older than 2.19
            errors["base"] = "too_old" if str(e).startswith("404") else "cannot_connect"
        else:
            return {CONF_URL: url, CONF_TOKEN: token, CONF_VERIFY_SSL: data.get(CONF_VERIFY_SSL, False),
                    CONF_USERNAME: data[CONF_USERNAME].strip(), "version": info.get("version")}, errors
        return None, errors

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            data, errors = await self._try(user_input)
            if data:
                await self.async_set_unique_id(data[CONF_URL].lower())
                self._abort_if_unique_id_configured()
                data.pop("version", None)
                return self.async_create_entry(title="Sentinel", data=data)
        return self.async_show_form(step_id="user", data_schema=_schema(user_input), errors=errors)

    async def async_step_reauth(self, entry_data: Mapping[str, Any]) -> ConfigFlowResult:
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        entry = self._get_reauth_entry()
        errors: dict[str, str] = {}
        if user_input is not None:
            data, errors = await self._try({**entry.data, **user_input})
            if data:
                data.pop("version", None)
                return self.async_update_reload_and_abort(entry, data_updates=data)
        return self.async_show_form(step_id="reauth_confirm", errors=errors, data_schema=vol.Schema({
            vol.Required(CONF_USERNAME, default=entry.data.get(CONF_USERNAME, "")): str, vol.Required(CONF_PASSWORD): str}))

    async def async_step_reconfigure(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        entry = self._get_reconfigure_entry()
        errors: dict[str, str] = {}
        if user_input is not None:
            data, errors = await self._try(user_input)
            if data:
                data.pop("version", None)
                return self.async_update_reload_and_abort(entry, data_updates=data)
        return self.async_show_form(step_id="reconfigure", data_schema=_schema({**entry.data, **(user_input or {})}), errors=errors)
