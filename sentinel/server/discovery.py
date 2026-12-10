"""Camera discovery: find cameras on the LAN and work out what each one can do.

1. ONVIF WS-Discovery (UDP multicast 239.255.255.250:3702) - most IP cameras answer, Reolink included.
2. A TCP sweep of the local /24s for RTSP/HTTP/ONVIF ports - catches cameras with ONVIF turned off.
3. Each candidate is probed with the given credentials:
     Reolink HTTP API  -> model, firmware, streams (codec/resolution/fps), PTZ, two-way audio
     ONVIF             -> manufacturer, model, firmware, stream URIs per profile, PTZ, audio output
   and turned into a ready-to-save camera config.
"""
from __future__ import annotations

import asyncio
import ipaddress
import logging
import re
import socket
import subprocess
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote, urlsplit, urlunsplit

import httpx

from .config import _expand_env, slugify
from .ptz import OnvifPTZ

log = logging.getLogger("sentinel.discovery")
SCAN_PORTS = [554, 80, 443, 8000, 8080, 2020]   # RTSP, HTTP(S), ONVIF (Reolink 8000, Tapo 2020)


# ============================================================================ finding hosts
def ws_discover(timeout: float = 3.0, target: tuple[str, int] = ("239.255.255.250", 3702)) -> dict[str, dict]:
    """ONVIF WS-Discovery probe. Returns {ip: {"xaddrs": [...], "scopes": {...}}}."""
    msg = f"""<?xml version="1.0" encoding="UTF-8"?>
<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing"
 xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl">
<e:Header><w:MessageID>uuid:{uuid.uuid4()}</w:MessageID><w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>
<w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>
<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>""".encode()
    found: dict[str, dict] = {}
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    try:
        s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        s.settimeout(0.5)
        s.bind(("", 0))
        ifaces = local_ips() or [None]
        for _ in range(2):  # send twice: UDP multicast is lossy
            for ip in ifaces:  # out of every interface, so multi-NIC / multi-VLAN containers find everything
                if ip and target[0].startswith("239."):
                    s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(ip))
                s.sendto(msg, target)
        end = time.time() + timeout
        while time.time() < end:
            try:
                data, (ip, _) = s.recvfrom(65535)
            except socket.timeout:
                continue
            text = data.decode(errors="replace")
            xaddrs = re.findall(r"https?://[^\s<]+", (re.search(r"XAddrs>([^<]+)<", text) or [None, ""])[1])
            scopes_raw = (re.search(r"Scopes>([^<]+)<", text) or [None, ""])[1].split()
            scopes = {}
            for sc in scopes_raw:
                m = re.match(r"onvif://www\.onvif\.org/(name|hardware|location|MAC|manufacturer)/(.+)", sc, re.I)
                if m:
                    scopes[m.group(1).lower()] = re.sub(r"%20|_", " ", m.group(2))
            if xaddrs:  # the camera's own address, not whichever interface the reply came from
                ip = urlsplit(xaddrs[0]).hostname or ip
            found.setdefault(ip, {"xaddrs": xaddrs, "scopes": scopes})
    except OSError as e:
        log.warning("WS-Discovery failed: %s", e)
    finally:
        s.close()
    return found


def _addrs() -> list[tuple[str, str]]:
    try:
        out = subprocess.run(["ip", "-4", "-o", "addr", "show"], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        out = ""
    res = []
    for m in re.finditer(r"^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)/(\d+)", out, re.M):
        iface, ip, _ = m.groups()
        if iface == "lo" or iface.startswith(("docker", "veth", "br-")) or ip.startswith("169.254."):
            continue
        res.append((iface, ip))
    if not res:  # no iproute2: the address of the default route
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as u:
                u.connect(("10.255.255.255", 1))
                ip = u.getsockname()[0]
            if not ip.startswith(("127.", "169.254.")):
                res.append(("default", ip))
        except OSError:
            pass
    return res


def local_ips() -> list[str]:
    return [ip for _, ip in _addrs()]


def local_subnets() -> list[str]:
    """The /24s this container sits on (skips loopback, docker and link-local)."""
    return sorted({str(ipaddress.ip_network(f"{ip}/24", strict=False)) for _, ip in _addrs()})


async def _sweep(hosts: list[str], ports: list[int], timeout: float) -> dict[str, list[int]]:
    sem = asyncio.Semaphore(400)
    open_ports: dict[str, list[int]] = {}

    async def check(ip, port):
        async with sem:
            try:
                _, w = await asyncio.wait_for(asyncio.open_connection(ip, port), timeout)
                w.close()
                open_ports.setdefault(ip, []).append(port)
            except (OSError, asyncio.TimeoutError):
                pass

    await asyncio.gather(*(check(ip, p) for ip in hosts for p in ports))
    return {ip: sorted(p) for ip, p in open_ports.items()}


def port_sweep(subnets: list[str], ports: list[int] | None = None, timeout: float = 0.6) -> dict[str, list[int]]:
    hosts = []
    for net in subnets:
        n = ipaddress.ip_network(net, strict=False)
        if n.num_addresses > 1024:
            raise ValueError(f"{net} is too large to sweep (max /22)")
        hosts += [str(h) for h in (n.hosts() if n.num_addresses > 1 else [n.network_address])]
    return asyncio.run(_sweep(hosts, ports or SCAN_PORTS, timeout))


# ============================================================================ probing
def _with_creds(url: str, user: str, pw: str) -> str:
    """Put credentials in an RTSP URL (ONVIF returns them bare). Keeps {PLACEHOLDERS} unescaped."""
    p = urlsplit(url)
    if not user or p.username:
        return url
    enc = lambda v: v if v.startswith("{") and v.endswith("}") else quote(v, safe="")
    host = p.hostname + (f":{p.port}" if p.port else "")
    return urlunsplit(p._replace(netloc=f"{enc(user)}:{enc(pw)}@{host}"))


def probe_reolink(ip: str, user: str, pw: str, port: int = 80, https: bool = False) -> dict | None:
    base = f"{'https' if https else 'http'}://{ip}:{port}/cgi-bin/api.cgi"
    c = httpx.Client(timeout=4, verify=False)
    try:
        r = c.post(f"{base}?cmd=Login", json=[{"cmd": "Login", "param": {"User": {"Version": "0", "userName": user, "password": pw}}}])
        data = r.json()[0]
    except Exception:  # noqa: BLE001 - not a Reolink
        return None
    if data.get("code") != 0:
        err = (data.get("error") or {}).get("detail", "login failed")
        return {"brand": "Reolink", "error": f"Reolink login failed: {err}", "auth_failed": True}
    tok = data["value"]["Token"]["name"]

    def cmd(name, param):
        try:
            v = c.post(f"{base}?cmd={name}&token={tok}", json=[{"cmd": name, "param": param}]).json()[0]
            return v.get("value", {}) if v.get("code") == 0 else {}
        except Exception:  # noqa: BLE001
            return {}

    dev = cmd("GetDevInfo", {}).get("DevInfo", {})
    enc = cmd("GetEnc", {"channel": 0}).get("Enc", {})
    ab = cmd("GetAbility", {"User": {"userName": user}}).get("Ability", {})
    try:
        c.post(f"{base}?cmd=Logout&token={tok}", json=[{"cmd": "Logout", "param": {}}])
    except Exception:  # noqa: BLE001
        pass
    chn = (ab.get("abilityChn") or [{}])[0]
    ver = lambda d, k: int(((d or {}).get(k) or {}).get("ver", 0) or 0)
    model = dev.get("model") or ""
    doorbell = "doorbell" in model.lower() or ver(chn, "supportDoorbell") > 0

    def stream(s):
        s = s or {}
        w, _, h = str(s.get("size", "")).partition("*")
        return {"codec": (s.get("vType") or "h264").lower(), "width": int(w or 0), "height": int(h or 0),
                "fps": s.get("frameRate")}
    main, sub = stream(enc.get("mainStream")), stream(enc.get("subStream"))
    return {
        "brand": "Reolink", "model": model, "name": dev.get("name") or model, "firmware": dev.get("firmVer"),
        "serial": dev.get("serial"), "via": "Reolink API",
        "streams": {"main": main, "sub": sub},
        "ptz": ver(chn, "ptzCtrl") > 0 or ver(chn, "ptzType") > 0,
        "ptz_presets": ver(chn, "ptzPreset") > 0,
        "speaker": ver(ab, "talk") > 0 or ver(chn, "supportAudioTalk") > 0 or doorbell,
        "microphone": ver(chn, "audio") > 0 or ver(ab, "audio") > 0 or doorbell,
        "doorbell": doorbell,
        "record_path": "Preview_01_main", "detect_path": "Preview_01_sub", "http_port": port,
    }


def probe_onvif(ip: str, user: str, pw: str, xaddr: str | None = None, port: int = 80) -> dict | None:
    dev_url = xaddr or f"http://{ip}:{port}/onvif/device_service"
    o = OnvifPTZ(ip, port, user, pw)
    o.device = dev_url
    try:
        info = o._soap(dev_url, "<tds:GetDeviceInformation/>")
    except Exception as e:  # noqa: BLE001
        msg = str(e)
        if "401" in msg or "NotAuthorized" in msg or "Sender" in msg:
            return {"error": "ONVIF login failed (wrong username/password?)", "auth_failed": True}
        return None
    g = lambda tag, xml: (re.search(rf"<(?:\w+:)?{tag}>([^<]*)<", xml) or [None, None])[1]
    out = {"brand": g("Manufacturer", info), "model": g("Model", info), "firmware": g("FirmwareVersion", info),
           "serial": g("SerialNumber", info), "via": "ONVIF", "streams": {}, "ptz": False, "speaker": False,
           "microphone": False}
    try:
        caps = o._soap(dev_url, "<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>")
        from .ptz import _xaddr
        media = _xaddr(caps, "Media") or dev_url
        out["ptz"] = bool(_xaddr(caps, "PTZ"))
        profiles = o._soap(media, "<trt:GetProfiles/>")
        blocks = re.findall(r"<(?:\w+:)?Profiles\b([^>]*)>(.*?)</(?:\w+:)?Profiles>", profiles, re.S)
        streams = []
        for attrs, body in blocks:
            tok = (re.search(r'token="([^"]+)"', attrs) or [None, None])[1]
            venc = re.search(r"VideoEncoderConfiguration\b.*?</(?:\w+:)?VideoEncoderConfiguration>", body, re.S)
            v = venc.group(0) if venc else ""
            if not tok or not v:
                continue
            if "AudioOutputConfiguration" in body:
                out["speaker"] = True
            if "AudioEncoderConfiguration" in body or "AudioSourceConfiguration" in body:
                out["microphone"] = True
            uri_xml = o._soap(media, "<trt:GetStreamUri><trt:StreamSetup><tt:Stream>RTP-Unicast</tt:Stream>"
                                     "<tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></trt:StreamSetup>"
                                     f"<trt:ProfileToken>{tok}</trt:ProfileToken></trt:GetStreamUri>")
            uri = g("Uri", uri_xml)
            fps = g("FrameRateLimit", v)
            streams.append({"token": tok, "uri": uri.replace("&amp;", "&") if uri else None,
                            "codec": (g("Encoding", v) or "h264").lower().replace("h.", "h"),
                            "width": int(g("Width", v) or 0), "height": int(g("Height", v) or 0),
                            "fps": int(fps) if fps and fps.isdigit() else None})
        streams = [s for s in streams if s["uri"]]
        streams.sort(key=lambda s: s["width"] * s["height"], reverse=True)
        if streams:
            out["streams"] = {"main": streams[0], "sub": streams[-1]}
        if not out["speaker"]:
            try:
                ao = o._soap(media, "<trt:GetAudioOutputs/>")
                out["speaker"] = "AudioOutputs" in ao and "token=" in ao
            except Exception:  # noqa: BLE001
                pass
    except Exception as e:  # noqa: BLE001
        out["warning"] = f"Partial ONVIF info: {str(e)[:120]}"
    return out


def probe_host(ip: str, ports: list[int], user: str, pw: str, onvif_xaddrs: list[str] | None = None,
               scopes: dict | None = None) -> dict:
    res: dict = {"ip": ip, "ports": ports, "scopes": scopes or {}}
    info = None
    # Reolink's HTTP API is richer than its ONVIF, so try it first when HTTP is open.
    for port, https in ((80, False), (443, True)) + tuple((p, False) for p in ports if p not in (80, 443, 554, 8000, 2020)):
        if port in ports:
            info = probe_reolink(ip, user, pw, port, https)
            if info:
                break
    if (not info or info.get("auth_failed") and info.get("brand") != "Reolink") and (onvif_xaddrs or 8000 in ports or 80 in ports or 2020 in ports):
        for x in (onvif_xaddrs or []) + [f"http://{ip}:{p}/onvif/device_service" for p in (8000, 80, 2020) if p in ports]:
            o = probe_onvif(ip, user, pw, x)
            if o:
                info = o if not info or o.get("brand") else info
                if not o.get("auth_failed"):
                    break
    res.update(info or {})
    if not res.get("brand"):
        sc = scopes or {}
        res["brand"] = sc.get("manufacturer") or ("ONVIF camera" if onvif_xaddrs else "Unknown device")
        res["model"] = res.get("model") or sc.get("hardware") or sc.get("name")
    res["is_camera"] = True
    return res


# ============================================================================ suggested config
def suggest(cam: dict, user: str, pw: str) -> dict | None:
    """Turn a probed device into a camera config Sentinel can save as-is."""
    ip = cam["ip"]
    s = cam.get("streams") or {}
    brand = (cam.get("brand") or "").lower()
    if "reolink" in brand:
        u = quote(user, safe="") if not user.startswith("{") else user
        p = quote(pw, safe="") if not pw.startswith("{") else pw
        rec = f"rtsp://{u}:{p}@{ip}:554/{cam.get('record_path', 'Preview_01_main')}"
        det = f"rtsp://{u}:{p}@{ip}:554/{cam.get('detect_path', 'Preview_01_sub')}"
        port = cam.get("http_port", 80)
        snap = f"http://{ip}{'' if port == 80 else f':{port}'}/cgi-bin/api.cgi?cmd=Snap&channel=0&rs=sentinel&user={user}&password={pw}"
        ptz = {"type": "reolink", "host": ip, "port": port} if cam.get("ptz") else {"type": "none"}
        talk = "rtsp" if cam.get("doorbell") else "off"   # only Reolink doorbells expose RTSP talk-back
    elif s.get("main", {}).get("uri"):
        rec = _with_creds(s["main"]["uri"], user, pw)
        det = _with_creds(s["sub"]["uri"], user, pw)
        snap = None
        ptz = {"type": "onvif", "host": ip, "port": 8000 if 8000 in cam.get("ports", []) else 80} if cam.get("ptz") else {"type": "none"}
        talk = "rtsp" if cam.get("speaker") else "off"
    else:
        return None
    sub = s.get("sub") or {}
    name = cam.get("name") or cam.get("scopes", {}).get("name") or f"{cam.get('brand', 'Camera')} {ip.split('.')[-1]}"
    cfg = {"name": name, "group": "Default", "record_url": rec, "detect_url": det, "ptz": ptz, "talk": talk,
           "detect": {"fps": 5, "width": 640, "height": 360}}
    if sub.get("width") and sub.get("height"):
        h = 360 if sub["height"] >= 360 else sub["height"]
        cfg["detect"]["width"], cfg["detect"]["height"] = int(round(sub["width"] * h / sub["height"] / 2) * 2), h
    if snap:
        cfg["snapshot_url"] = snap
    return {"id": slugify(name) or f"cam_{ip.replace('.', '_')}", **cfg}


# ============================================================================ entry point
def discover(username: str = "admin", password: str = "", subnets: list[str] | None = None,
             sweep: bool = True, known_hosts: set[str] | None = None, ports: list[int] | None = None) -> dict:
    t0 = time.time()
    user, pw = _expand_env(username or ""), _expand_env(password or "")
    ws = ws_discover()
    nets = subnets or local_subnets()
    swept = port_sweep(nets, ports) if sweep and nets else {}
    candidates: dict[str, dict] = {}
    for ip, d in ws.items():
        candidates[ip] = {"ports": swept.get(ip, []), "xaddrs": d["xaddrs"], "scopes": d["scopes"]}
    for ip, ps in swept.items():
        # Only hosts that look like cameras (RTSP or an ONVIF port) get credentials - a router or NAS
        # with just a web page never sees your camera password.
        if ip in candidates:
            candidates[ip]["ports"] = ps
        elif {554, 8000, 2020} & set(ps):
            candidates[ip] = {"ports": ps, "xaddrs": [], "scopes": {}}
    with ThreadPoolExecutor(max_workers=24) as ex:
        futs = {ip: ex.submit(probe_host, ip, c["ports"], user, pw, c["xaddrs"], c["scopes"]) for ip, c in candidates.items()}
        results = [f.result() for f in futs.values()]
    cams = []
    for r in results:
        if not r.get("is_camera"):
            continue
        r["already_added"] = r["ip"] in (known_hosts or set())
        r["suggested"] = suggest(r, username or "", password or "")  # keep {PLACEHOLDERS} in saved URLs
        cams.append(r)
    cams.sort(key=lambda c: tuple(int(x) for x in c["ip"].split(".")))
    return {"cameras": cams, "subnets": nets, "onvif_responses": len(ws), "hosts_swept": len(swept),
            "seconds": round(time.time() - t0, 1)}
