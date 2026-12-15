"""Waze RT ("app protocol") client — read-only.

Implements the wire protocol described by the user's Traffic.json template and
the wzSabre / highway-radar-sabre-plus client (MIT): register an anonymous
account, log in, send SeeMe/SetMood/Location/MapDisplayed command lines, and
decode the protobuf Batch response into alerts.

Pure standard library: the few protobuf messages we need are hand-encoded and
the response is parsed with a generic wire-format reader.
"""

from __future__ import annotations

import base64
import http.cookiejar
import json
import math
import os
import random
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Optional, Tuple

APP_VERSION = "5.17.1.0"
PROTOCOL_VERSION = 234
HOST_NA = "rt-xlb-am.waze.com"

DEVICES = [
    ("samsung", "SM-S928B", "16-SDK36", 1440, 3088),
    ("samsung", "SM-A546B", "15-SDK35", 1080, 2340),
    ("Google", "Pixel 9 Pro", "16-SDK36", 1280, 2856),
    ("Google", "Pixel 8", "15-SDK35", 1080, 2400),
    ("OnePlus", "CPH2451", "15-SDK35", 1240, 2772),
    ("Xiaomi", "2201117TG", "14-SDK34", 1220, 2712),
    ("motorola", "moto g84", "15-SDK35", 1080, 2400),
    ("Nothing", "A065", "15-SDK35", 1080, 2412),
]

ALERT_TYPES = {
    0: "UNKNOWN_TYPE",
    1: "CHIT_CHAT",
    2: "POLICE",
    3: "ACCIDENT",
    4: "JAM",
    5: "TRAFFIC_INFO",
    6: "HAZARD",
    7: "MISC",
    8: "CONSTRUCTION",
    9: "PARKING",
    10: "DYNAMIC",
    11: "CAMERA",
    12: "PARKED",
    13: "ROAD_CLOSED",
    14: "SYSTEM_ROAD_CLOSED",
    15: "UNKNOWN_ALERT",
    16: "SOS",
    17: "CRASH_PRONE",
    19: "TURN_CLOSED",
    100: "BAD_WEATHER",
    101: "LANE_CLOSED",
    103: "PERMANENT_HAZARD",
    104: "PERSONAL_SAFETY",
}

ALERT_SUBTYPES = {
    0: "NO_SUBTYPE",
    201: "POLICE_VISIBLE",
    202: "POLICE_HIDING",
    203: "POLICE_WITH_MOBILE_CAMERA",
    301: "ACCIDENT_MINOR",
    302: "ACCIDENT_MAJOR",
    401: "JAM_MODERATE_TRAFFIC",
    402: "JAM_HEAVY_TRAFFIC",
    403: "JAM_STAND_STILL_TRAFFIC",
    404: "JAM_LIGHT_TRAFFIC",
    601: "HAZARD_ON_ROAD",
    602: "HAZARD_ON_SHOULDER",
    603: "HAZARD_WEATHER",
    604: "HAZARD_ON_ROAD_OBJECT",
    605: "HAZARD_ON_ROAD_POT_HOLE",
    606: "HAZARD_ON_ROAD_ROAD_KILL",
    607: "HAZARD_ON_SHOULDER_CAR_STOPPED",
    608: "HAZARD_ON_SHOULDER_ANIMALS",
    609: "HAZARD_ON_SHOULDER_MISSING_SIGN",
    620: "HAZARD_ON_ROAD_LANE_CLOSED",
    621: "HAZARD_ON_ROAD_OIL",
    622: "HAZARD_ON_ROAD_ICE",
    623: "HAZARD_ON_ROAD_CONSTRUCTION",
    624: "HAZARD_ON_ROAD_CAR_STOPPED",
    625: "HAZARD_ON_ROAD_TRAFFIC_LIGHT_FAULT",
    626: "HAZARD_ON_ROAD_EMERGENCY_VEHICLE",
    1301: "ROAD_CLOSED_HAZARD",
    1302: "ROAD_CLOSED_CONSTRUCTION",
    1303: "ROAD_CLOSED_EVENT",
    1601: "SOS_FLAT_TIRE",
    1604: "SOS_MECHANICAL_PROBLEM",
    1701: "CRASH_PRONE_SHORT",
    2001: "BAD_WEATHER_SLIPPERY_ROAD",
    3001: "PERMANENT_HAZARD_SPEED_BUMP",
    3003: "PERMANENT_HAZARD_TOLL_BOOTH",
    3005: "PERMANENT_HAZARD_DANGEROUS_INTERSECTION",
    3008: "PERMANENT_HAZARD_SCHOOL_ZONE",
    5001: "DEFAULT_CAMERA",
}

# ---------------------------------------------------------------- protobuf ----


def _varint(n: int) -> bytes:
    if n < 0:
        n += 1 << 64
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def _tag(field_no: int, wire: int) -> bytes:
    return _varint((field_no << 3) | wire)


def f_var(field_no: int, n: int) -> bytes:
    return _tag(field_no, 0) + _varint(int(n))


def f_bool(field_no: int, v: bool) -> bytes:
    return f_var(field_no, 1 if v else 0)


def f_bytes(field_no: int, data: Any) -> bytes:
    if isinstance(data, str):
        data = data.encode("utf-8")
    return _tag(field_no, 2) + _varint(len(data)) + data


def f_msg(field_no: int, data: bytes) -> bytes:
    return f_bytes(field_no, data)


def _read_varint(data: bytes, i: int) -> Tuple[int, int]:
    value = 0
    shift = 0
    while True:
        b = data[i]
        i += 1
        value |= (b & 0x7F) << shift
        shift += 7
        if not b & 0x80:
            return value, i


def parse_message(data: bytes) -> Dict[int, List[Tuple[int, Any]]]:
    """Generic protobuf wire decoder -> {field: [(wire_type, value), ...]}"""
    out: Dict[int, List[Tuple[int, Any]]] = {}
    i = 0
    n = len(data)
    while i < n:
        key, i = _read_varint(data, i)
        field_no, wire = key >> 3, key & 7
        if wire == 0:
            value, i = _read_varint(data, i)
        elif wire == 2:
            length, i = _read_varint(data, i)
            value = data[i:i + length]
            i += length
        elif wire == 5:
            value = data[i:i + 4]
            i += 4
        elif wire == 1:
            value = data[i:i + 8]
            i += 8
        else:
            raise ValueError("unsupported protobuf wire type %d" % wire)
        out.setdefault(field_no, []).append((wire, value))
    return out


def msg_values(m: Dict[int, List[Tuple[int, Any]]], field_no: int) -> List[Dict[int, List[Tuple[int, Any]]]]:
    return [parse_message(v) for w, v in m.get(field_no, []) if w == 2]


def msg_value(m: Dict[int, List[Tuple[int, Any]]], field_no: int) -> Optional[Dict[int, List[Tuple[int, Any]]]]:
    vals = msg_values(m, field_no)
    return vals[0] if vals else None


def p_int(m: Dict[int, List[Tuple[int, Any]]], field_no: int, default: int = 0) -> int:
    vals = m.get(field_no)
    if not vals:
        return default
    return int(vals[0][1])


def p_str(m: Dict[int, List[Tuple[int, Any]]], field_no: int, default: str = "") -> str:
    vals = m.get(field_no)
    if not vals:
        return default
    w, v = vals[0]
    if w != 2:
        return default
    return v.decode("utf-8", "replace")


def p_bool(m: Dict[int, List[Tuple[int, Any]]], field_no: int) -> bool:
    return bool(p_int(m, field_no, 0))


def signed_micro(value: int) -> float:
    """int32/int64 micro-degrees -> signed degrees (longitude wraps unsigned)."""
    if value >= (1 << 63):
        value -= 1 << 64
    elif value >= (1 << 32):
        value -= 1 << 32
    elif value >= (1 << 31):
        value -= 1 << 32
    return value / 1_000_000.0


# ----------------------------------------------------------------- session ----


@dataclass
class Alert:
    uuid: str
    alert_id: int
    type: str
    subtype: str
    lat: float
    lon: float
    bearing: int
    reported_ms: int
    thumbs: int
    street: str
    city: str
    reporter: str

    def as_dict(self, src: str) -> Dict[str, Any]:
        kind = classify(self.type)
        out = {
            "id": self.uuid or ("%s:%.6f,%.6f" % (self.type, self.lat, self.lon)),
            "kind": kind,
            "cls": self.type,
            "sub": self.subtype,
            "lat": round(self.lat, 6),
            "lon": round(self.lon, 6),
            "bearing": self.bearing,
            "t": self.reported_ms,
            "thumbs": self.thumbs,
            "street": self.street,
            "city": self.city,
            "reporter": self.reporter,
            "src": src,
        }
        if kind == "camera":
            out["kind"] = "camera"
            out["cam"] = "speed" if "MOBILE" in self.subtype else "mobile"
        return out


def classify(alert_type: str) -> str:
    if alert_type == "POLICE":
        return "police"
    if alert_type == "CAMERA":
        return "camera"
    if alert_type in (
        "ACCIDENT", "JAM", "HAZARD", "CONSTRUCTION", "ROAD_CLOSED",
        "SYSTEM_ROAD_CLOSED", "TRAFFIC_INFO", "TURN_CLOSED", "BAD_WEATHER",
        "PERMANENT_HAZARD", "LANE_CLOSED", "MISC", "CRASH_PRONE",
    ):
        return "traffic"
    return "other"


@dataclass
class Credentials:
    username: str
    password: str


class WazeError(Exception):
    pass


class QuotaExceeded(WazeError):
    pass


class SessionExpired(Exception):
    pass


class AccountRejected(Exception):
    pass


class WazeClient:
    def __init__(self, host: str = HOST_NA, credentials: Optional[Credentials] = None,
                 device: Optional[Tuple[str, str, str, int, int]] = None):
        self.host = host
        self.credentials = credentials
        self.device = device or random.choice(DEVICES)
        self.session_id = 0
        self.secret = ""
        self.seq = 1
        self.last_request = 0.0
        self.cookies = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cookies))

    # -- transport ---------------------------------------------------------
    def _post(self, path: str, body: str, headers: Dict[str, str], timeout: int = 30) -> bytes:
        url = "https://%s%s" % (self.host, path)
        req = urllib.request.Request(url, data=body.encode("utf-8"), headers=headers, method="POST")
        try:
            with self.opener.open(req, timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            payload = e.read()
            if e.code == 429:
                raise QuotaExceeded("HTTP 429") from None
            if 400 <= e.code < 500:
                raise SessionExpired("HTTP %d" % e.code) from None
            raise WazeError("HTTP %d: %s" % (e.code, payload[:120])) from None
        except urllib.error.URLError as e:
            raise WazeError(str(e)) from None

    def _next_seq(self) -> str:
        n = self.seq
        self.seq += 1
        return str(n)

    # -- message builders --------------------------------------------------
    def _client_info_line(self, lat: float, lon: float) -> str:
        man, model, osv, w, h = self.device
        dlon = ((random.random() - 0.5) * 1000.0) / (math.cos(math.radians(lat)) * 111320.0)
        dlat = ((random.random() - 0.5) * 1000.0) / 110574.0
        ci = b""
        ci += f_var(1, PROTOCOL_VERSION)
        ci += f_bytes(3, APP_VERSION)
        ci += f_msg(4, f_var(101, round((lon + dlon) * 1_000_000)) + f_var(102, round((lat + dlat) * 1_000_000)))
        ci += f_bytes(5, man)
        ci += f_bytes(6, model)
        ci += f_bytes(11, osv)
        ci += f_bytes(16, "en")
        ci += f_bytes(17, str(uuid.uuid4()))
        ci += f_var(18, 50)  # ANDROID_DEVICE
        ci += f_var(19, 1)   # WAZE
        ci += f_msg(24, f_var(1, 2) + f_var(2, w) + f_var(3, h))
        ci += f_bytes(25, "en")
        ci += f_bytes(26, str(uuid.uuid4()))
        ci += f_var(28, int(time.time() * 1000))
        ci += f_var(31, 5)   # ALPHA
        return _proto_line(f_msg(2184, ci))

    # -- register / login --------------------------------------------------
    def register(self, lat: float, lon: float) -> Credentials:
        body = self._client_info_line(lat, lon) + "\n" + _proto_line(f_msg(2219, b""))
        headers = {
            "User-Agent": APP_VERSION,
            "x-waze-network-version": "3",
            "sequence-number": self._next_seq(),
        }
        raw = self._post("/rtserver/distrib/static", body, headers)
        batch = parse_message(raw)
        error = _first_error(batch)
        if error:
            raise WazeError("register: %s" % error)
        for el in msg_values(batch, 1001):
            rs = msg_value(el, 2220)
            if rs:
                user = p_str(rs, 1)
                pw = p_str(rs, 2)
                if user and pw:
                    self.credentials = Credentials(user, pw)
                    return self.credentials
        raise WazeError("register: no RegisterSuccessful (%dB)" % len(raw))

    def login(self, lat: float, lon: float) -> None:
        if not self.credentials:
            raise WazeError("login before register")
        self.cookies.clear()
        cred = f_bytes(1, self.credentials.username) + f_bytes(2, self.credentials.password)
        body = (
            self._client_info_line(lat, lon)
            + "\n" + _proto_line(f_msg(2744, f_msg(1, cred) + f_var(3, 0)))
            + "\n" + _proto_line(f_msg(2108, b""))
        )
        headers = {
            "User-Agent": "waze/" + APP_VERSION,
            "cache-control": "no-cache",
            "sequence-number": self._next_seq(),
            "x-waze-network-version": "3",
            "x-waze-wait-timeout": "8500",
        }
        try:
            raw = self._post("/rtserver/distrib/login", body, headers)
        except SessionExpired as exc:
            raise AccountRejected("login %s" % exc) from None
        batch = parse_message(raw)
        error = _first_error(batch)
        if error:
            raise WazeError("login: %s" % error)
        for el in msg_values(batch, 1001):
            resp = msg_value(el, 2745)
            if not resp:
                continue
            success = msg_value(resp, 1)
            if success:
                self.session_id = p_int(success, 1)
                self.secret = p_str(success, 3)
                if not self.session_id or not self.secret:
                    raise WazeError("login: empty session")
                self.seq = 2
                self.last_request = time.time()
                return
            failure = msg_value(resp, 2)
            if failure:
                raise AccountRejected("login error type %d" % p_int(failure, 2))
        raise AccountRejected("login: no LoginSuccess (%dB)" % len(raw))

    def ensure(self, lat: float, lon: float) -> None:
        if not self.credentials:
            self.register(lat, lon)
        if not self.session_id or (time.time() - self.last_request) > 100:
            self.login(lat, lon)

    # -- commands ----------------------------------------------------------
    def command(self, payload: str, retry: bool = True) -> Dict[int, List[Tuple[int, Any]]]:
        if not self.session_id:
            raise SessionExpired("command before login")
        uid = base64.b64encode(
            f_var(1, self.session_id) + f_bytes(2, self.secret) + f_var(3, PROTOCOL_VERSION)
        ).decode()
        headers = {
            "User-Agent": APP_VERSION,
            "cache-control": "no-cache",
            "sequence-number": self._next_seq(),
            "x-waze-network-version": "3",
            "x-waze-wait-timeout": "10500",
            "uid": uid,
        }
        try:
            raw = self._post("/rtserver/distrib/command", payload, headers)
        except WazeError as exc:
            # A brand-new session often draws a transient 5xx; retry once.
            if retry and ("HTTP 50" in str(exc) or "HTTP 429" in str(exc)):
                time.sleep(3.0)
                return self.command(payload, retry=False)
            raise
        if not raw:
            raise WazeError("empty command response")
        batch = parse_message(raw)
        err = _first_error(batch)
        if err:
            low = err.lower()
            if "quota" in low:
                raise QuotaExceeded(err)
            if "retry" in low and retry:
                time.sleep(2.0)
                return self.command(payload, retry=False)
            if "relogin" in low or "unknown userid" in low or "secretkey missing" in low:
                self.session_id = 0
                raise SessionExpired(err)
            raise WazeError("command: %s" % err)
        self.last_request = time.time()
        return batch

    def handshake(self, lat: float, lon: float) -> Dict[int, List[Tuple[int, Any]]]:
        b = _box(lon, lat, 0.02, 0.02)
        payload = "\n".join([
            "SeeMe,1,2,T,T,T,1,-1,1,7",
            "SetMood,1",
            "Location,%.6f,%.6f" % (lon, lat),
            _map_displayed(b),
        ])
        return self.command(payload)

    def query_box(self, lon_min: float, lat_min: float, lon_max: float, lat_max: float) -> Dict[int, List[Tuple[int, Any]]]:
        return self.command(_map_displayed((lon_min, lat_min, lon_max, lat_max)))


# ---------------------------------------------------------------- helpers ----


def _proto_line(element: bytes) -> str:
    return "ProtoBase64," + base64.b64encode(f_msg(1001, element)).decode()


def _box(lon: float, lat: float, half_lon: float, half_lat: float) -> Tuple[float, float, float, float]:
    return (lon - half_lon, lat - half_lat, lon + half_lon, lat + half_lat)


def _shrink(box: Tuple[float, float, float, float], factor: float) -> Tuple[float, float, float, float]:
    lon_min, lat_min, lon_max, lat_max = box
    cx, cy = (lon_min + lon_max) / 2, (lat_min + lat_max) / 2
    hx = (lon_max - lon_min) / 2 * factor
    hy = (lat_max - lat_min) / 2 * factor
    return (cx - hx, cy - hy, cx + hx, cy + hy)


def _map_displayed(box: Tuple[float, float, float, float]) -> str:
    lon_min, lat_min, lon_max, lat_max = box
    mid_lon, mid_lat = (lon_min + lon_max) / 2, (lat_min + lat_max) / 2

    def f6(v: float) -> str:
        return "%.6f" % v

    return "MapDisplayed," + ",".join([
        f6(lon_min), f6(lat_max), f6(lon_max), f6(lat_max),
        f6(lon_max), f6(lat_min), f6(lon_min), f6(lat_min),
        f6(mid_lon), f6(mid_lat), "67186",
        f6(lon_min), f6(lat_max), f6(lon_max), f6(lat_max),
        f6(lon_max), f6(lat_min), f6(lon_min), f6(lat_min),
    ])


def _first_error(batch: Dict[int, List[Tuple[int, Any]]]) -> Optional[str]:
    for el in msg_values(batch, 1001):
        err = msg_value(el, 2003)
        if err:
            code = p_int(err, 10101)
            desc = p_str(err, 10102)
            if code >= 500 or code == 0 and desc:
                return "%s %s" % (code, desc)
        login_err = msg_value(el, 2224)
        if login_err:
            return "login error type %d" % p_int(login_err, 2)
    return None


def parse_alerts(batch: Dict[int, List[Tuple[int, Any]]]) -> Tuple[List[Alert], List[str]]:
    alerts: List[Alert] = []
    removed: List[str] = []
    now_ms = int(time.time() * 1000)
    for el in msg_values(batch, 1001):
        old = p_str(el, 2001)
        if old.startswith("RmAlert,"):
            removed.append(old[len("RmAlert,"):].strip())
            continue
        action = msg_value(el, 2708)
        if not action:
            continue
        rt = msg_value(action, 1)
        if not rt:
            continue
        info = msg_value(rt, 2)
        if not info:
            continue
        pos = msg_value(info, 3)
        if not pos:
            continue
        lon = signed_micro(p_int(pos, 101))
        lat = signed_micro(p_int(pos, 102))
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        if abs(lat) < 0.001 and abs(lon) < 0.001:
            continue
        atype = ALERT_TYPES.get(p_int(info, 1), "UNKNOWN_%d" % p_int(info, 1))
        subtype = ALERT_SUBTYPES.get(p_int(info, 2), "")
        rep = msg_value(rt, 3) or {}
        addr = msg_value(rep, 8) or {}
        report_s = p_int(rep, 4)
        reported_ms = report_s * 1000 if report_s > 0 else now_ms
        alerts.append(Alert(
            uuid=p_str(rt, 6),
            alert_id=p_int(rt, 1),
            type=atype,
            subtype=subtype,
            lat=lat,
            lon=lon,
            bearing=p_int(info, 6),
            reported_ms=reported_ms,
            thumbs=p_int(rep, 9),
            street=p_str(addr, 2),
            city=p_str(addr, 3),
            reporter=p_str(rep, 5),
        ))
    return alerts, removed
