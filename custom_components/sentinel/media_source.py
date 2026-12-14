"""Sentinel in Home Assistant's Media panel: each camera's detections (clips) and recordings by day and hour.
Everything plays through Home Assistant (signed links), so Sentinel's address and token stay private."""
from __future__ import annotations

from datetime import datetime, timedelta

from homeassistant.components.http.auth import async_sign_path
from homeassistant.components.media_player import MediaClass, MediaType
from homeassistant.components.media_source import BrowseMediaSource, MediaSource, MediaSourceItem, PlayMedia, Unresolvable
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from .const import DOMAIN, PROXY_URL
from .hub import SentinelHub


async def async_get_media_source(hass: HomeAssistant) -> MediaSource:
    return SentinelMediaSource(hass)


def _hubs(hass) -> dict[str, SentinelHub]:
    return {k: v for k, v in (hass.data.get(DOMAIN) or {}).items() if isinstance(v, SentinelHub)}


class SentinelMediaSource(MediaSource):
    name = "Sentinel"

    def __init__(self, hass: HomeAssistant) -> None:
        super().__init__(DOMAIN)
        self.hass = hass

    def _url(self, hub: SentinelHub, path: str, query: str = "") -> str:
        # the query is part of the signature, so it goes in before signing
        target = PROXY_URL.format(entry_id=hub.entry_id, path=path) + (f"?{query}" if query else "")
        return async_sign_path(self.hass, target, timedelta(hours=3))

    async def async_resolve_media(self, item: MediaSourceItem) -> PlayMedia:
        parts = (item.identifier or "").split("/")
        hub = _hubs(self.hass).get(parts[0])
        if not hub:
            raise Unresolvable("Sentinel isn't set up")
        if len(parts) == 3 and parts[1] == "event":
            return PlayMedia(self._url(hub, f"api/events/{parts[2]}/clip.mp4"), "video/mp4")
        if len(parts) == 5 and parts[2] == "rec":
            return PlayMedia(self._url(hub, f"api/cameras/{parts[1]}/export.mp4", f"start={int(float(parts[3]))}&end={int(float(parts[4]))}"), "video/mp4")
        raise Unresolvable(f"Unknown media {item.identifier}")

    def _folder(self, ident: str, title: str, children=None, thumb=None) -> BrowseMediaSource:
        return BrowseMediaSource(domain=DOMAIN, identifier=ident, media_class=MediaClass.DIRECTORY, media_content_type=MediaType.VIDEO,
                                 title=title, can_play=False, can_expand=True, children=children, thumbnail=thumb,
                                 children_media_class=MediaClass.VIDEO)

    def _video(self, ident: str, title: str, thumb=None) -> BrowseMediaSource:
        return BrowseMediaSource(domain=DOMAIN, identifier=ident, media_class=MediaClass.VIDEO, media_content_type="video/mp4",
                                 title=title, can_play=True, can_expand=False, thumbnail=thumb)

    async def async_browse_media(self, item: MediaSourceItem) -> BrowseMediaSource:
        hubs = _hubs(self.hass)
        ident = item.identifier or ""
        parts = ident.split("/") if ident else []
        if not parts:
            if len(hubs) == 1:
                parts = [next(iter(hubs))]
            else:
                return self._folder("", "Sentinel", [self._folder(k, h.entry.title) for k, h in hubs.items()])
        hub = hubs.get(parts[0])
        if not hub:
            raise Unresolvable("Sentinel isn't set up")
        e = parts[0]
        if len(parts) == 1:
            kids = [self._folder(f"{e}/{cid}", c["name"], thumb=self._url(hub, f"api/cameras/{cid}/latest.jpg")) for cid, c in hub.cameras.items()]
            return self._folder(e, "Sentinel", kids)
        cam = parts[1]
        name = hub.cameras.get(cam, {}).get("name", cam)
        if len(parts) == 2:
            return self._folder(f"{e}/{cam}", name, [self._folder(f"{e}/{cam}/events", "Detections"), self._folder(f"{e}/{cam}/days", "Recordings")])
        if parts[2] == "events":
            evs = await hub.api.get("api/events", params={"camera": cam, "limit": 100})
            kids = []
            for ev in evs:
                when = dt_util.as_local(dt_util.utc_from_timestamp(ev["start"])).strftime("%a %b %-d, %-I:%M %p")
                what = (ev.get("sub_label") or ev.get("label") or "").replace("_", " ").capitalize()
                kids.append(self._video(f"{e}/event/{ev['id']}", f"{what} · {when}", self._url(hub, f"api/events/{ev['id']}/thumb.jpg")))
            return self._folder(f"{e}/{cam}/events", f"{name}: detections", kids)
        if parts[2] == "days":
            off = dt_util.now().utcoffset() or timedelta(0)
            tz = -int(off.total_seconds() // 60)
            r = await hub.api.get("api/recordings/summary", params={"tz": tz, "camera": cam})
            kids = []
            for d in r.get("days", []):
                day = dt_util.as_local(dt_util.utc_from_timestamp(d["first"])).replace(hour=0, minute=0, second=0, microsecond=0)
                secs = d["seconds"]
                dur = f"{secs / 3600:.1f} h" if secs >= 3600 else f"{max(1, round(secs / 60))} min"
                kids.append(self._folder(f"{e}/{cam}/day/{int(day.timestamp())}", f"{day.strftime('%A, %b %-d')} · {dur}"))
            return self._folder(f"{e}/{cam}/days", f"{name}: recordings", kids)
        if parts[2] == "day" and len(parts) == 4:
            start = int(parts[3])
            r = await hub.api.get("api/recordings/hours", params={"camera": cam, "start": start})
            kids = []
            for x in r.get("hours", []):
                t = dt_util.as_local(dt_util.utc_from_timestamp(x["start"]))
                label = f"{t.strftime('%-I %p')} · {max(1, round(x['seconds'] / 60))} min" + (f" · {x['events']} detections" if x.get("events") else "")
                kids.append(self._video(f"{e}/{cam}/rec/{int(x['first'])}/{int(min(x['last'], x['start'] + 3600))}", label))
            title = dt_util.as_local(datetime.fromtimestamp(start, dt_util.UTC)).strftime("%A, %b %-d")
            return self._folder(f"{e}/{cam}/day/{start}", f"{name}: {title}", kids)
        raise Unresolvable(f"Unknown media {ident}")
