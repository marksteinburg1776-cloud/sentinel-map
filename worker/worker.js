const APP_VERSION = "5.17.1.0";
const PROTOCOL_VERSION = 234;
const HOST = "rt-xlb-am.waze.com";
const RADIUS_MI = 5;
const MAX_ALERTS = 150;
const GMAPS_MAX_SEGMENTS = 900;
const GMAPS_ZOOM = 12;
const APPLE_MAX_SEGMENTS = 700;
const APPLE_SAMPLE_MI = 4.8;
const APPLE_BEARINGS = [0, 40, 80, 120, 160, 200, 240, 280, 320];
const UPSTREAM_TIMEOUT_MS = 30000;
const QUERY_DELAY_MS = 350;
const MAX_AGE_MS = {
  police: 3 * 3600 * 1000,
  camera: 3 * 3600 * 1000,
  traffic: 48 * 3600 * 1000,
};

// Temporary Cloudflare accounts cap each Worker invocation at 10 subrequests
// (raw cloudflare:sockets connections and fetch() calls both count). Each
// top-level fetch gets its own budget object threaded through the call chain
// (module globals are shared across concurrent requests in an isolate) and
// keeps a small reserve so a flaky upstream plus retries fails gracefully
// instead of killing the whole invocation with "Too many subrequests".
const SUBREQUEST_BUDGET = 9;
function makeBudget(limit) {
  return { limit: limit || SUBREQUEST_BUDGET, used: 0 };
}
function budgetError() {
  return new WazeError("network: subrequest budget exhausted");
}
function takeSubrequest(budget) {
  if (!budget) return true;
  if (budget.used >= budget.limit) return false;
  budget.used++;
  return true;
}

const DEVICES = [
  ["samsung", "SM-S928B", "16-SDK36", 1440, 3088],
  ["samsung", "SM-A546B", "15-SDK35", 1080, 2340],
  ["Google", "Pixel 9 Pro", "16-SDK36", 1280, 2856],
  ["Google", "Pixel 8", "15-SDK35", 1080, 2400],
  ["OnePlus", "CPH2451", "15-SDK35", 1240, 2772],
  ["Xiaomi", "2201117TG", "14-SDK34", 1220, 2712],
  ["motorola", "moto g84", "15-SDK35", 1080, 2400],
  ["Nothing", "A065", "15-SDK35", 1080, 2412],
];

// Traffic2.json wzTesla identity: Apple iPhone devices, iOS versions and screens.
const TESLA_DEVICES = [
  ["Apple", "iPhone15,2", "18.6.2", 1179, 2556],
  ["Apple", "iPhone15,3", "18.6.2", 1290, 2796],
  ["Apple", "iPhone16,1", "18.7", 1179, 2556],
  ["Apple", "iPhone16,2", "26.0.1", 1290, 2796],
  ["Apple", "iPhone17,1", "26.0.1", 1206, 2622],
  ["Apple", "iPhone17,2", "26.1", 1320, 2868],
  ["Apple", "iPhone17,3", "18.7", 1179, 2556],
];

function wazeHostFor(lat, lon) {
  if (lon >= 34.1 && lon <= 36.0 && lat >= 29.4 && lat <= 33.5) return "rt-xlb-il.waze.com";
  if (lon < -30.0) return "rt-xlb-am.waze.com";
  return "rt-xlb-row.waze.com";
}

const ALERT_TYPES = {
  0: "UNKNOWN_TYPE", 1: "CHIT_CHAT", 2: "POLICE", 3: "ACCIDENT", 4: "JAM",
  5: "TRAFFIC_INFO", 6: "HAZARD", 7: "MISC", 8: "CONSTRUCTION", 9: "PARKING",
  10: "DYNAMIC", 11: "CAMERA", 12: "PARKED", 13: "ROAD_CLOSED",
  14: "SYSTEM_ROAD_CLOSED", 15: "UNKNOWN_ALERT", 16: "SOS", 17: "CRASH_PRONE",
  19: "TURN_CLOSED", 100: "BAD_WEATHER", 101: "LANE_CLOSED",
  103: "PERMANENT_HAZARD", 104: "PERSONAL_SAFETY",
};

const ALERT_SUBTYPES = {
  0: "NO_SUBTYPE", 201: "POLICE_VISIBLE", 202: "POLICE_HIDING",
  203: "POLICE_WITH_MOBILE_CAMERA", 301: "ACCIDENT_MINOR",
  302: "ACCIDENT_MAJOR", 401: "JAM_MODERATE_TRAFFIC", 402: "JAM_HEAVY_TRAFFIC",
  403: "JAM_STAND_STILL_TRAFFIC", 404: "JAM_LIGHT_TRAFFIC", 601: "HAZARD_ON_ROAD",
  602: "HAZARD_ON_SHOULDER", 603: "HAZARD_WEATHER", 604: "HAZARD_ON_ROAD_OBJECT",
  605: "HAZARD_ON_ROAD_POT_HOLE", 606: "HAZARD_ON_ROAD_ROAD_KILL",
  607: "HAZARD_ON_SHOULDER_CAR_STOPPED", 608: "HAZARD_ON_SHOULDER_ANIMALS",
  609: "HAZARD_ON_SHOULDER_MISSING_SIGN", 620: "HAZARD_ON_ROAD_LANE_CLOSED",
  621: "HAZARD_ON_ROAD_OIL", 622: "HAZARD_ON_ROAD_ICE",
  623: "HAZARD_ON_ROAD_CONSTRUCTION", 624: "HAZARD_ON_ROAD_CAR_STOPPED",
  625: "HAZARD_ON_ROAD_TRAFFIC_LIGHT_FAULT", 626: "HAZARD_ON_ROAD_EMERGENCY_VEHICLE",
  1301: "ROAD_CLOSED_HAZARD", 1302: "ROAD_CLOSED_CONSTRUCTION",
  1303: "ROAD_CLOSED_EVENT", 1601: "SOS_FLAT_TIRE", 1604: "SOS_MECHANICAL_PROBLEM",
  1701: "CRASH_PRONE_SHORT", 2001: "BAD_WEATHER_SLIPPERY_ROAD",
  3001: "PERMANENT_HAZARD_SPEED_BUMP", 3003: "PERMANENT_HAZARD_TOLL_BOOTH",
  3005: "PERMANENT_HAZARD_DANGEROUS_INTERSECTION", 3008: "PERMANENT_HAZARD_SCHOOL_ZONE",
  5001: "DEFAULT_CAMERA",
};

const TRAFFIC_TYPES = new Set([
  "ACCIDENT", "JAM", "HAZARD", "CONSTRUCTION", "ROAD_CLOSED", "SYSTEM_ROAD_CLOSED",
  "TRAFFIC_INFO", "TURN_CLOSED", "BAD_WEATHER", "PERMANENT_HAZARD", "LANE_CLOSED",
  "MISC", "CRASH_PRONE",
]);

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

class WazeError extends Error {}
class QuotaExceeded extends WazeError {}
class SessionExpired extends Error {}
class AccountRejected extends Error {}

// ------------------------------------------------------------ V1G2 live -----

const V1_DIRS = new Set(["front", "side", "rear"]);

function clampInt(value, lo, hi) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}

function sanitizeV1State(body) {
  if (!body || typeof body !== "object") return null;
  const rawThreats = Array.isArray(body.threats) ? body.threats : [];
  const threats = [];
  for (const raw of rawThreats.slice(0, 15)) {
    if (!raw || typeof raw !== "object") continue;
    const bandRaw = String(raw.b != null ? raw.b : raw.band != null ? raw.band : "").trim().toUpperCase();
    if (!V1_BANDS.has(bandRaw)) continue;
    const band = bandRaw === "KA" ? "Ka" : bandRaw === "KU" ? "Ku" : bandRaw === "LASER" ? "Laser" : bandRaw;
    const freq = Number(raw.f != null ? raw.f : raw.freq);
    const dir = String(raw.d != null ? raw.d : raw.dir != null ? raw.dir : "").toLowerCase();
    threats.push({
      b: band,
      f: Number.isFinite(freq) && freq >= 0 && freq <= 100000 ? Math.round(freq) : 0,
      fs: clampInt(raw.fs, 0, 8),
      rs: clampInt(raw.rs, 0, 8),
      d: V1_DIRS.has(dir) ? dir : "",
      p: !!(raw.p != null ? raw.p : raw.prio),
    });
  }
  const dir = String(body.dir || "").toLowerCase();
  const mode = clampInt(body.mode, 0, 3);
  return {
    connected: !!body.connected,
    demo: !!body.demo,
    muted: !!body.muted,
    sys: body.sys == null ? true : !!body.sys,
    mode: mode >= 1 ? mode : 1,
    bars: clampInt(body.bars, 0, 8),
    bogey: clampInt(body.bogey, 0, 15),
    dir: V1_DIRS.has(dir) ? dir : "",
    bands: String(body.bands || "").slice(0, 40),
    v1: String(body.v1 || "").slice(0, 40),
    fw: String(body.fw || "").slice(0, 40),
    voltage: clampInt(body.voltage, 0, 1000),
    ts: Number(body.ts) || 0,
    threats,
  };
}

async function v1Store(state) {
  v1Memory = state;
  try {
    await caches.default.put(
      new Request(V1_CACHE_KEY),
      new Response(JSON.stringify(state), {
        headers: { "content-type": "application/json", "cache-control": "max-age=86400" },
      })
    );
  } catch (e) {
    // Cache API is best-effort; memory still serves this isolate.
  }
}

async function v1Load() {
  try {
    const hit = await caches.default.match(new Request(V1_CACHE_KEY));
    if (hit) {
      const data = await hit.json();
      if (data && typeof data === "object") {
        v1Memory = data;
        return data;
      }
    }
  } catch (e) {
    // Fall back to isolate memory.
  }
  return v1Memory;
}

async function handleV1(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/v1/ingest") {
    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    let body;
    try {
      body = await request.json();
    } catch (e) {
      return json({ ok: false, error: "bad_json" }, 400);
    }
    const clean = sanitizeV1State(body);
    if (!clean) return json({ ok: false, error: "bad_v1" }, 400);
    const state = { ...clean, receivedAt: Date.now() };
    await v1Store(state);
    return json({ ok: true, receivedAt: state.receivedAt, threats: state.threats.length });
  }
  if (url.pathname === "/v1/live") {
    if (request.method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405);
    const now = Date.now();
    const state = await v1Load();
    const ageMs = state ? Math.max(0, now - (Number(state.receivedAt) || 0)) : null;
    return json({
      ok: true,
      now,
      stale: !state || ageMs > 8000,
      ageMs,
      live: state || null,
    });
  }
  return json({ ok: false, error: "not_found" }, 404);
}

// Live V1G2 state pushed by the Orange Pi Android app. Ingest and live-read
// are separate top-level requests, so each gets its own fresh subrequest
// budget (the temporary account caps each invocation at 10).
const V1_CACHE_KEY = "https://sentinel-map.internal/v1/live";
const V1_BANDS = new Set(["X", "K", "KA", "KU", "LASER"]);
let v1Memory = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function timeoutSignal(ms) {
  try {
    return AbortSignal.timeout(ms);
  } catch (e) {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), ms);
    return ctrl.signal;
  }
}

let cfSocketConnect = undefined;
async function getSocketConnect() {
  if (cfSocketConnect === undefined) {
    try {
      const mod = await import("cloudflare:sockets");
      cfSocketConnect = mod && typeof mod.connect === "function" ? mod.connect : null;
    } catch (e) {
      cfSocketConnect = null;
    }
  }
  return cfSocketConnect;
}

function decodeChunkedBody(buf) {
  const parts = [];
  const latin1 = new TextDecoder("latin1");
  let i = 0;
  while (i < buf.length) {
    let lineEnd = -1;
    for (let j = i; j + 1 < buf.length; j++) {
      if (buf[j] === 13 && buf[j + 1] === 10) { lineEnd = j; break; }
    }
    if (lineEnd < 0) break;
    const line = latin1.decode(buf.subarray(i, lineEnd)).trim();
    const size = parseInt(line.split(";")[0], 16);
    if (!Number.isFinite(size) || size <= 0) break;
    const start = lineEnd + 2;
    const end = Math.min(buf.length, start + size);
    parts.push(buf.subarray(start, end));
    i = end + 2;
  }
  return concat(...parts);
}

// Raw TLS HTTP/1.1 request via cloudflare:sockets. Plain fetch() from a Worker
// sends Cf-Worker / Cloudflare egress headers that several upstream WAFs
// (Waze, Apple Maps, Google) reject with 403, and each fetch counts against the
// 10-subrequest invocation limit. Working over a socket avoids both.
async function rawSocketRequest(method, host, path, headers, body, timeoutMs, budget) {
  const connect = await getSocketConnect();
  if (!connect) return null;
  if (!takeSubrequest(budget)) throw budgetError(budget);
  const hasBody = body != null;
  const bodyBytes = !hasBody ? new Uint8Array(0) : (typeof body === "string" ? utf8(body) : body);
  let socket;
  try {
    socket = connect({ hostname: host, port: 443 }, { secureTransport: "on" });
  } catch (e) {
    throw new WazeError("network: " + (e && e.message ? e.message : String(e)));
  }
  let head = method + " " + path + " HTTP/1.1\r\nHost: " + host + "\r\nConnection: close\r\n";
  if (hasBody) head += "Content-Length: " + bodyBytes.length + "\r\n";
  for (const [k, v] of Object.entries(headers || {})) {
    if (/^(host|connection|content-length)$/i.test(k)) continue;
    head += k + ": " + v + "\r\n";
  }
  head += "\r\n";

  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  const chunks = [];
  let total = 0;
  let timer = null;
  let timedOut = false;
  let readError = null;
  try {
    await writer.write(bodyBytes.length ? concat(utf8(head), bodyBytes) : utf8(head));
    timer = setTimeout(() => {
      timedOut = true;
      try { socket.close(); } catch (e) {  }
      try { const p = reader.cancel(); if (p && p.catch) p.catch(() => {}); } catch (e) {  }
    }, timeoutMs);
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      if (r.value && r.value.length) {
        chunks.push(r.value);
        total += r.value.length;
        if (total > 8 * 1024 * 1024) break;
      }
    }
  } catch (e) {
    readError = e;
  } finally {
    if (timer) clearTimeout(timer);
    try { await writer.close(); } catch (e) {  }
    try { socket.close(); } catch (e) {  }
  }
  if (timedOut) throw new WazeError("network: timeout");
  if (!chunks.length) {
    throw new WazeError("network: " + (readError && readError.message ? readError.message : "empty response"));
  }
  const raw = concat(...chunks);
  let hend = -1;
  for (let i = 0; i + 3 < raw.length; i++) {
    if (raw[i] === 13 && raw[i + 1] === 10 && raw[i + 2] === 13 && raw[i + 3] === 10) { hend = i; break; }
  }
  if (hend < 0) throw new WazeError("network: malformed response");
  const latin1 = new TextDecoder("latin1");
  const lines = latin1.decode(raw.subarray(0, hend)).split("\r\n");
  const m = /^HTTP\/\d(?:\.\d)?\s+(\d+)/.exec(lines[0] || "");
  if (!m) throw new WazeError("network: bad status line");
  const status = Number(m[1]);
  let contentLength = -1;
  let chunked = false;
  const setCookies = [];
  const outHeaders = {};
  for (let i = 1; i < lines.length; i++) {
    const idx = lines[i].indexOf(":");
    if (idx <= 0) continue;
    const name = lines[i].slice(0, idx).trim().toLowerCase();
    const value = lines[i].slice(idx + 1).trim();
    if (!(name in outHeaders)) outHeaders[name] = value;
    if (name === "set-cookie") setCookies.push(value);
    else if (name === "content-length") {
      const n = Number(value);
      if (Number.isFinite(n)) contentLength = n;
    } else if (name === "transfer-encoding" && /chunked/i.test(value)) {
      chunked = true;
    }
  }
  let bodyBuf = raw.subarray(hend + 4);
  if (chunked) bodyBuf = decodeChunkedBody(bodyBuf);
  else if (contentLength >= 0) bodyBuf = bodyBuf.subarray(0, Math.min(bodyBuf.length, contentLength));
  return { status, headers: outHeaders, body: bodyBuf, setCookies };
}

async function rawSocketPost(host, path, headers, body, timeoutMs, budget) {
  return rawSocketRequest("POST", host, path, headers, body, timeoutMs, budget);
}

async function rawSocketGet(host, path, headers, timeoutMs, budget) {
  return rawSocketRequest("GET", host, path, headers, null, timeoutMs, budget);
}

// Retry fast socket failures (empty/reset/malformed responses) once. Timeouts
// are not retried here because the caller already has a fetch fallback and the
// frontend aborts each request after 45 s.
async function rawSocketRetry(method, host, path, headers, body, timeoutMs, attempts, budget) {
  const tries = Math.max(1, attempts || 2);
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await rawSocketRequest(method, host, path, headers, body, timeoutMs, budget);
      if (res) return res;
      return null;
    } catch (e) {
      lastErr = e;
      if (i + 1 >= tries) break;
      if (/timeout|budget/i.test(String((e && e.message) || ""))) break;
      await sleep(180 + i * 240);
    }
  }
  throw lastErr || new WazeError("network: request failed");
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

function utf8(str) {
  return encoder.encode(str);
}

function concat(...parts) {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function varint(n) {
  let v = BigInt(n);
  if (v < 0n) v += 1n << 64n;
  const out = [];
  for (;;) {
    const b = Number(v & 0x7fn);
    v >>= 7n;
    if (v) out.push(b | 0x80);
    else {
      out.push(b);
      return Uint8Array.from(out);
    }
  }
}

function tag(field, wire) {
  return varint((BigInt(field) << 3n) | BigInt(wire));
}

function fVar(field, n) {
  return concat(tag(field, 0), varint(n));
}

function fBytes(field, data) {
  const b = typeof data === "string" ? utf8(data) : data;
  return concat(tag(field, 2), varint(b.length), b);
}

function fMsg(field, data) {
  return fBytes(field, data);
}

function readVarint(buf, i) {
  let value = 0n;
  let shift = 0n;
  for (;;) {
    const b = buf[i++];
    value |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) return [value, i];
    shift += 7n;
  }
}

function parseMessage(buf) {
  const out = new Map();
  let i = 0;
  while (i < buf.length) {
    let key;
    [key, i] = readVarint(buf, i);
    const field = Number(key >> 3n);
    const wire = Number(key & 7n);
    let value;
    if (wire === 0) {
      [value, i] = readVarint(buf, i);
    } else if (wire === 2) {
      let len;
      [len, i] = readVarint(buf, i);
      const n = Number(len);
      value = buf.subarray(i, i + n);
      i += n;
    } else if (wire === 5) {
      value = buf.subarray(i, i + 4);
      i += 4;
    } else if (wire === 1) {
      value = buf.subarray(i, i + 8);
      i += 8;
    } else {
      throw new WazeError("unsupported protobuf wire type " + wire);
    }
    let arr = out.get(field);
    if (!arr) {
      arr = [];
      out.set(field, arr);
    }
    arr.push([wire, value]);
  }
  return out;
}

function msgValues(m, field) {
  const out = [];
  for (const [w, v] of m.get(field) || []) if (w === 2) out.push(parseMessage(v));
  return out;
}

function msgValue(m, field) {
  const all = msgValues(m, field);
  return all.length ? all[0] : null;
}

function pBig(m, field) {
  const a = m.get(field);
  if (!a || !a.length) return 0n;
  return typeof a[0][1] === "bigint" ? a[0][1] : 0n;
}

function pInt(m, field, def = 0) {
  const a = m.get(field);
  if (!a || !a.length) return def;
  return typeof a[0][1] === "bigint" ? Number(a[0][1]) : def;
}

function pStr(m, field, def = "") {
  const a = m.get(field);
  if (!a || !a.length || a[0][0] !== 2) return def;
  return decoder.decode(a[0][1]);
}

function signedMicro(value) {
  let n = BigInt(value);
  if (n >= 1n << 63n) n -= 1n << 64n;
  else if (n >= 1n << 32n) n -= 1n << 32n;
  else if (n >= 1n << 31n) n -= 1n << 32n;
  return Number(n) / 1e6;
}

function toBase64(bytes) {
  let s = "";
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  }
  return btoa(s);
}

function protoLine(element) {
  return "ProtoBase64," + toBase64(fMsg(1001, element));
}

function mapDisplayed(box) {
  const [lonMin, latMin, lonMax, latMax] = box;
  const midLon = (lonMin + lonMax) / 2;
  const midLat = (latMin + latMax) / 2;
  const f = (v) => v.toFixed(6);
  return (
    "MapDisplayed," +
    [
      f(lonMin), f(latMax), f(lonMax), f(latMax), f(lonMax), f(latMin), f(lonMin), f(latMin),
      f(midLon), f(midLat), "67186",
      f(lonMin), f(latMax), f(lonMax), f(latMax), f(lonMax), f(latMin), f(lonMin), f(latMin),
    ].join(",")
  );
}

function shrinkBox(box, factor) {
  const [lonMin, latMin, lonMax, latMax] = box;
  const cx = (lonMin + lonMax) / 2;
  const cy = (latMin + latMax) / 2;
  const hx = ((lonMax - lonMin) / 2) * factor;
  const hy = ((latMax - latMin) / 2) * factor;
  return [cx - hx, cy - hy, cx + hx, cy + hy];
}

function firstError(batch) {
  for (const el of msgValues(batch, 1001)) {
    const err = msgValue(el, 2003);
    if (err && err.size) {
      const code = pInt(err, 10101);
      const desc = pStr(err, 10102);
      if (code >= 500 || (code === 0 && desc)) return code + " " + desc;
    }
    const loginErr = msgValue(el, 2224);
    if (loginErr && loginErr.size) return "login error type " + pInt(loginErr, 2);
  }
  return null;
}

function removeAlertUuid(el) {
  const known = new Set([1, 2001, 2003, 2108, 2184, 2219, 2220, 2224, 2225, 2708, 2744, 2745]);
  for (const [field, arr] of el) {
    if (known.has(field)) continue;
    for (const [wire, val] of arr) {
      if (wire !== 2 || !val || !val.length) continue;
      try {
        const inner = parseMessage(val);
        const uuid = pStr(inner, 1);
        if (uuid && uuid.length >= 8) return uuid;
      } catch (e) {  }
    }
  }
  return "";
}

function parseAlerts(batch) {
  const alerts = [];
  const removed = [];
  const events = [];
  const now = Date.now();
  for (const el of msgValues(batch, 1001)) {
    const old = pStr(el, 2001).trim();
    if (old.indexOf("RmAlert,") === 0) {
      const id = old.substring(8).trim();
      removed.push(id);
      events.push({ removed: true, id });
      continue;
    }
    const removeUuid = removeAlertUuid(el);
    if (removeUuid) {
      removed.push(removeUuid);
      events.push({ removed: true, id: removeUuid });
      continue;
    }
    const action = msgValue(el, 2708);
    if (!action || !action.size) continue;
    const rt = msgValue(action, 1);
    if (!rt || !rt.size) continue;
    const info = msgValue(rt, 2);
    if (!info || !info.size) continue;
    const pos = msgValue(info, 3);
    if (!pos || !pos.size) continue;
    const lon = signedMicro(pBig(pos, 101));
    const lat = signedMicro(pBig(pos, 102));
    if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) continue;
    if (Math.abs(lat) < 0.001 && Math.abs(lon) < 0.001) continue;
    const typeCode = pInt(info, 1);
    let atype = ALERT_TYPES[typeCode] || "UNKNOWN_" + typeCode;
    if (atype === "UNKNOWN_TYPE") atype = "UNKNOWN";
    let subtype = ALERT_SUBTYPES[pInt(info, 2)] || "";
    if (subtype === "NO_SUBTYPE") subtype = "";
    const rep = msgValue(rt, 3) || new Map();
    const addr = msgValue(rep, 8) || new Map();
    const reportS = pInt(rep, 4);
    const rtId = pBig(rt, 1);
    const alert = {
      uuid: pStr(rt, 6),
      alias: rtId ? rtId.toString() : "",
      alertId: rtId ? Number(rtId) : 0,
      type: atype,
      subtype,
      lat,
      lon,
      bearing: pInt(info, 6),
      reportedMs: reportS > 0 ? reportS * 1000 : now,
      thumbs: pInt(rep, 9),
      street: pStr(addr, 2),
      city: pStr(addr, 3),
      reporter: pStr(rep, 5),
    };
    alerts.push(alert);
    events.push({ removed: false, alert });
  }
  return { alerts, removed, events };
}

function mergeAlertBatch(cache, parsed) {
  for (const ev of parsed.events || []) {
    if (ev.removed) {
      const id = ev.id;
      for (const [key, a] of cache) {
        if (key === id || a.uuid === id || a.alias === id || String(a.alertId) === id) {
          cache.delete(key);
        }
      }
      continue;
    }
    const a = ev.alert;
    if (!a) continue;
    const key = a.uuid || a.alias || a.type + ":" + a.lat.toFixed(6) + "," + a.lon.toFixed(6);
    if (!a.uuid) a.uuid = key;
    cache.set(key, a);
  }
  while (cache.size > 1000) {
    const first = cache.keys().next();
    if (first.done) break;
    cache.delete(first.value);
  }
}

function classify(type) {
  if (type === "POLICE") return "police";
  if (type === "CAMERA") return "camera";
  if (TRAFFIC_TYPES.has(type)) return "traffic";
  return "other";
}

function toApiAlert(a, src) {
  const kind = classify(a.type);
  const out = {
    id: a.uuid || a.type + ":" + a.lat.toFixed(6) + "," + a.lon.toFixed(6),
    kind,
    cls: a.type,
    sub: a.subtype,
    lat: Math.round(a.lat * 1e6) / 1e6,
    lon: Math.round(a.lon * 1e6) / 1e6,
    bearing: a.bearing,
    t: a.reportedMs,
    thumbs: a.thumbs,
    street: a.street,
    city: a.city,
    reporter: a.reporter,
    src,
  };
  if (src === "trafficjson" && a.alias) out.alias = a.alias;
  if (kind === "camera") out.cam = a.subtype.includes("MOBILE") ? "speed" : "mobile";
  return out;
}

class WazeClient {
  constructor(credentials = null, device = null, profile = "wzsabre") {
    this.credentials = credentials;
    this.profile = profile === "trafficjson" ? "trafficjson" : "wzsabre";
    this.traffic2 = this.profile === "trafficjson";
    const list = this.traffic2 ? TESLA_DEVICES : DEVICES;
    this.device = device || list[Math.floor(Math.random() * list.length)];
    this.sessionId = 0;
    this.secret = "";
    this.seq = 1;
    this.cookies = new Map();
    this.host = HOST;
    this.installationId = crypto.randomUUID();
    this.alertCache = new Map();
  }

  nextSeq() {
    return String(this.seq++);
  }

  async post(path, body, headers, budget) {
    const h = Object.assign({}, headers);
    if (this.cookies.size) {
      h.cookie = Array.from(this.cookies, ([k, v]) => k + "=" + v).join("; ");
    }
    let status = 0;
    let buf;
    const host = this.host || HOST;
    const raw = await rawSocketRetry("POST", host, path, h, body, UPSTREAM_TIMEOUT_MS, 2, budget);
    if (raw) {
      status = raw.status;
      buf = raw.body;
      for (const c of raw.setCookies) {
        const m = /^([^=;\s]+)=([^;]*)/.exec(c);
        if (m) this.cookies.set(m[1], m[2]);
      }
    } else {
      let res;
      if (!takeSubrequest(budget)) throw budgetError(budget);
      try {
        res = await fetch("https://" + host + path, {
          method: "POST",
          headers: h,
          body,
          signal: timeoutSignal(UPSTREAM_TIMEOUT_MS),
        });
      } catch (e) {
        throw new WazeError("network: " + (e && e.message ? e.message : String(e)));
      }
      try {
        const list = typeof res.headers.getSetCookie === "function"
          ? res.headers.getSetCookie()
          : (typeof res.headers.getAll === "function" ? res.headers.getAll("set-cookie") : []);
        for (const c of list || []) {
          const m = /^([^=;\s]+)=([^;]*)/.exec(c);
          if (m) this.cookies.set(m[1], m[2]);
        }
      } catch (e) {  }
      status = res.status;
      buf = new Uint8Array(await res.arrayBuffer());
    }
    if (status < 200 || status >= 300) {
      if (status === 429) throw new QuotaExceeded("HTTP 429");
      if (status >= 400 && status < 500) throw new SessionExpired("HTTP " + status);
      const tail = decoder.decode(buf.subarray(0, 120));
      throw new WazeError("HTTP " + status + ": " + tail);
    }
    return buf;
  }

  clientInfoLine(lat, lon) {
    const [man, model, osv, w, h] = this.device;
    const dlon = ((Math.random() - 0.5) * 1000.0) / (Math.cos((lat * Math.PI) / 180) * 111320.0);
    const dlat = ((Math.random() - 0.5) * 1000.0) / 110574.0;
    const pos = concat(
      fVar(101, Math.round((lon + dlon) * 1e6)),
      fVar(102, Math.round((lat + dlat) * 1e6)),
    );
    let ci;
    if (this.traffic2) {
      ci = concat(
        fVar(1, PROTOCOL_VERSION),
        fBytes(3, APP_VERSION),
        fMsg(4, pos),
        fBytes(5, man),
        fBytes(6, model),
        fBytes(11, osv),
        fBytes(16, "en"),
        fBytes(17, this.installationId),
        fVar(18, 21),
        fVar(19, 1),
        fMsg(24, concat(fVar(1, 2), fVar(2, w), fVar(3, h))),
        fBytes(25, "en"),
        fBytes(26, crypto.randomUUID()),
        fVar(28, Date.now()),
        fVar(30, 0),
        fVar(31, 5),
      );
    } else {
      ci = concat(
        fVar(1, PROTOCOL_VERSION),
        fBytes(3, APP_VERSION),
        fMsg(4, pos),
        fBytes(5, man),
        fBytes(6, model),
        fBytes(11, osv),
        fBytes(16, "en"),
        fBytes(17, crypto.randomUUID()),
        fVar(18, 50),
        fVar(19, 1),
        fMsg(24, concat(fVar(1, 2), fVar(2, w), fVar(3, h))),
        fBytes(25, "en"),
        fBytes(26, crypto.randomUUID()),
        fVar(28, Date.now()),
        fVar(31, 5),
      );
    }
    return protoLine(fMsg(2184, ci));
  }

  async register(lat, lon, budget) {
    if (this.traffic2) this.host = wazeHostFor(lat, lon);
    const body = this.clientInfoLine(lat, lon) + "\n" + protoLine(fMsg(2219, new Uint8Array(0)));
    const headers = {
      ...(this.traffic2 ? { "Content-Type": "binary/octet-stream" } : {}),
      "User-Agent": APP_VERSION,
      "x-waze-network-version": "3",
      "sequence-number": this.nextSeq(),
    };
    const raw = await this.post("/rtserver/distrib/static", body, headers, budget);
    const batch = parseMessage(raw);
    const err = firstError(batch);
    if (err) throw new WazeError("register: " + err);
    for (const el of msgValues(batch, 1001)) {
      const rs = msgValue(el, 2220);
      if (!rs || !rs.size) continue;
      const username = pStr(rs, 1);
      const password = pStr(rs, 2);
      if (username && password) {
        this.credentials = { username, password };
        return this.credentials;
      }
    }
    throw new WazeError("register: no RegisterSuccessful (" + raw.length + "B)");
  }

  async login(lat, lon, budget) {
    if (!this.credentials) throw new WazeError("login before register");
    this.cookies.clear();
    const cred = concat(fBytes(1, this.credentials.username), fBytes(2, this.credentials.password));
    const body =
      this.clientInfoLine(lat, lon) + "\n" +
      protoLine(fMsg(2744, concat(fMsg(1, cred), fVar(3, 0)))) + "\n" +
      protoLine(fMsg(2108, new Uint8Array(0)));
    const headers = {
      ...(this.traffic2 ? { "Content-Type": "binary/octet-stream" } : {}),
      "User-Agent": "waze/" + APP_VERSION,
      "cache-control": "no-cache",
      "sequence-number": this.nextSeq(),
      "x-waze-network-version": "3",
      "x-waze-wait-timeout": "8500",
    };
    let raw;
    try {
      raw = await this.post("/rtserver/distrib/login", body, headers, budget);
    } catch (e) {
      if (e instanceof SessionExpired) throw new AccountRejected("login " + e.message);
      throw e;
    }
    const batch = parseMessage(raw);
    const err = firstError(batch);
    if (err) throw new WazeError("login: " + err);
    for (const el of msgValues(batch, 1001)) {
      const resp = msgValue(el, 2745);
      if (!resp || !resp.size) continue;
      const success = msgValue(resp, 1);
      if (success && success.size) {
        this.sessionId = pInt(success, 1);
        this.secret = pStr(success, 3);
        if (!this.sessionId || !this.secret) throw new WazeError("login: empty session");
        this.seq = 2;
        if (this.traffic2) this.alertCache.clear();
        return;
      }
      const failure = msgValue(resp, 2);
      if (failure && failure.size) throw new AccountRejected("login error type " + pInt(failure, 2));
    }
    throw new AccountRejected("login: no LoginSuccess (" + raw.length + "B)");
  }

  async command(payload, retry = true, budget) {
    if (!this.sessionId) throw new SessionExpired("command before login");
    const uid = toBase64(
      concat(fVar(1, this.sessionId), fBytes(2, this.secret), fVar(3, PROTOCOL_VERSION)),
    );
    const headers = {
      ...(this.traffic2 ? { "Content-Type": "binary/octet-stream" } : {}),
      "User-Agent": APP_VERSION,
      "cache-control": "no-cache",
      "sequence-number": this.nextSeq(),
      "x-waze-network-version": "3",
      "x-waze-wait-timeout": "10500",
      uid,
    };
    let raw;
    try {
      raw = await this.post("/rtserver/distrib/command", payload, headers, budget);
    } catch (e) {

      if (retry && e instanceof WazeError && /HTTP 50|HTTP 429/.test(e.message)) {
        await sleep(1200);
        return this.command(payload, false, budget);
      }
      throw e;
    }
    if (!raw.length) throw new WazeError("empty command response");
    const batch = parseMessage(raw);
    const err = firstError(batch);
    if (err) {
      const low = err.toLowerCase();
      if (low.includes("quota")) throw new QuotaExceeded(err);
      if (low.includes("retry") && retry) {
        await sleep(900);
        return this.command(payload, false, budget);
      }
      if (low.includes("relogin") || low.includes("unknown userid") || low.includes("secretkey missing")) {
        this.sessionId = 0;
        throw new SessionExpired(err);
      }
      throw new WazeError("command: " + err);
    }
    return batch;
  }

  queryBox(lonMin, latMin, lonMax, latMax, budget, lat, lon) {
    const box = [lonMin, latMin, lonMax, latMax];
    if (this.traffic2) {
      const centerLon = lon === undefined ? (lonMin + lonMax) / 2 : lon;
      const centerLat = lat === undefined ? (latMin + latMax) / 2 : lat;
      const body = [
        "SeeMe,1,2,T,T,T,1,-1,1,7",
        "SetMood,1",
        "Location," + centerLon + "," + centerLat,
        mapDisplayed(box),
      ].join("\n");
      return this.command(body, true, budget);
    }
    return this.command(mapDisplayed(box), true, budget);
  }

  handshake(lat, lon, budget) {
    const body = [
      "SeeMe,1,2,T,T,T,1,-1,1,7",
      "SetMood,1",
      "Location," + lon.toFixed(6) + "," + lat.toFixed(6),
      mapDisplayed([lon - 0.02, lat - 0.02, lon + 0.02, lat + 0.02]),
    ].join("\n");
    return this.command(body, true, budget);
  }
}

const CREDS_KEY = "https://map.internal/account-v2";
const CREDS_TTL_S = 30 * 24 * 3600;
let memCreds = null;

async function loadCreds(env) {
  if (env && env.WAZE_USER && env.WAZE_PASS) {
    return { username: String(env.WAZE_USER), password: String(env.WAZE_PASS) };
  }
  if (memCreds) return memCreds;
  try {
    if (typeof caches !== "undefined" && caches.default) {
      const hit = await caches.default.match(new Request(CREDS_KEY));
      if (hit) {
        const c = await hit.json();
        if (c && c.u && c.p) {
          memCreds = { username: c.u, password: c.p };
          return memCreds;
        }
      }
    }
  } catch (e) {  }
  return null;
}

async function saveCreds(creds, env) {
  if (env && env.WAZE_USER && env.WAZE_PASS) return;
  memCreds = creds;
  try {
    if (typeof caches !== "undefined" && caches.default) {
      await caches.default.put(
        new Request(CREDS_KEY),
        new Response(JSON.stringify({ u: creds.username, p: creds.password }), {
          headers: {
            "content-type": "application/json",
            "cache-control": "public, max-age=" + CREDS_TTL_S,
          },
        }),
      );
    }
  } catch (e) {  }
}

async function forgetCreds(env) {
  if (env && env.WAZE_USER && env.WAZE_PASS) return;
  memCreds = null;
  try {
    if (typeof caches !== "undefined" && caches.default) await caches.default.delete(new Request(CREDS_KEY));
  } catch (e) {  }
}

const HISTORY_MS = 90000;
const sessions = new Map();

// Requests handled concurrently by the same isolate must not open a second
// Waze session for the same account: a second login invalidates the first
// session and both requests bounce through relogin until the subrequest
// budget is gone. Wait for the pooled session instead of racing it.
// wzTesla (trafficjson) and wzSabre use separate sessions because Traffic2.json
// gives wzTesla its own iPhone identity, regional host and stateful alert merge.
async function acquireClient(profile = "wzsabre") {
  const key = profile === "trafficjson" ? "trafficjson" : "wzsabre";
  for (let waited = 0; waited <= 4000; waited += 100) {
    const now = Date.now();
    let session = sessions.get(key) || null;
    if (!session || now - session.lastUsed > HISTORY_MS) {
      session = { client: new WazeClient(null, null, key), lastUsed: now, busy: true };
      sessions.set(key, session);
      return { client: session.client, pooled: true, isNew: true, key };
    }
    if (!session.busy) {
      session.busy = true;
      const isNew = !session.client.sessionId;
      return { client: session.client, pooled: true, isNew, key };
    }
    await sleep(100);
  }

  return { client: new WazeClient(null, null, key), pooled: false, isNew: true, key };
}

function releaseClient(lease, ok) {
  const session = sessions.get(lease.key);
  if (!lease.pooled || !session || session.client !== lease.client) return;
  if (ok) {
    session.busy = false;
    session.lastUsed = Date.now();
  } else {
    sessions.delete(lease.key);
  }
}

async function loginOrRegister(client, lat, lon, env, budget) {
  const fixed = !!(env && env.WAZE_USER && env.WAZE_PASS);
  const creds = await loadCreds(env);
  if (creds) client.credentials = creds;
  if (!client.credentials) {
    await client.register(lat, lon, budget);
    await saveCreds(client.credentials, env);
  }
  try {
    await client.login(lat, lon, budget);
    return;
  } catch (e) {
    if (!(e instanceof AccountRejected || e instanceof SessionExpired) || fixed) throw e;
  }

  await forgetCreds(env);
  client.credentials = null;
  client.sessionId = 0;
  await client.register(lat, lon, budget);
  await saveCreds(client.credentials, env);
  await client.login(lat, lon, budget);
}

async function startSession(client, lat, lon, env, budget) {
  await loginOrRegister(client, lat, lon, env, budget);
  if (client.traffic2) return;
  try {
    await client.handshake(lat, lon, budget);
  } catch (e) {
    if (!(e instanceof SessionExpired || e instanceof AccountRejected || e instanceof WazeError)) throw e;
    if (/quota/i.test(String(e.message))) throw new QuotaExceeded(e.message);
    if (/budget/i.test(String(e.message))) throw e;
    client.sessionId = 0;
    await client.login(lat, lon, budget);
    await client.handshake(lat, lon, budget);
  }
}

async function queryWithRelogin(client, box, lat, lon, env, budget) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await client.queryBox(box[0], box[1], box[2], box[3], budget, lat, lon);
    } catch (e) {
      if (e instanceof SessionExpired && attempt < 2) {
        await startSession(client, lat, lon, env, budget);
        continue;
      }
      throw e;
    }
  }
  throw new SessionExpired("relogin gave up");
}

const EARTH_RADIUS_MI = 3958.746;

function haversineMi(lat1, lon1, lat2, lon2) {
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = p2 - p1;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_RADIUS_MI * Math.asin(Math.min(1, Math.sqrt(a)));
}

function boxesAround(lat, lon, src) {
  if (src === "trafficjson") {
    // Traffic2.json Build session header and commands: MapDisplayed with a
    // 0.05 degree box around the visitor (the wzTesla recipe).
    return [[lon - 0.05, lat - 0.05, lon + 0.05, lat + 0.05]];
  }
  const halfLat = RADIUS_MI / 69.0;
  const halfLon = halfLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  let box = [lon - halfLon, lat - halfLat, lon + halfLon, lat + halfLat];
  const count = src === "wzsabre" ? 3 : 1;
  const boxes = [box];
  for (let i = 1; i < count; i++) {
    box = shrinkBox(box, 0.5);
    boxes.push(box);
  }
  return boxes;
}

async function fetchWaze(lat, lon, src, env) {
  // Waze account creds also use the Cache API (match/put/delete count as
  // subrequests on the temp account), so leave room for up to 3 cache ops.
  const budget = makeBudget(7);
  const lease = await acquireClient(src);
  const client = lease.client;
  let ok = false;

  try {
    if (client.traffic2) {
      const host = wazeHostFor(lat, lon);
      if (client.host !== host) {
        client.host = host;
        client.sessionId = 0;
        client.alertCache.clear();
      }
    }

    if (lease.isNew || !client.sessionId) {
      await startSession(client, lat, lon, env, budget);
    }

    const boxes = boxesAround(lat, lon, src);
    const found = new Map();
    const failures = [];
    let queries = 0;

    for (let i = 0; i < boxes.length; i++) {
      if (i > 0) await sleep(QUERY_DELAY_MS);
      let batch = null;
      try {
        batch = await queryWithRelogin(client, boxes[i], lat, lon, env, budget);
        queries++;
      } catch (e) {
        if (e instanceof QuotaExceeded) throw e;
        failures.push(e && e.message ? e.message : String(e));
        continue;
      }
      if (!batch) continue;
      const parsed = parseAlerts(batch);
      if (client.traffic2) {
        mergeAlertBatch(client.alertCache, parsed);
        continue;
      }
      for (const alert of parsed.alerts) {
        if (!alert.uuid) {
          alert.uuid = alert.type + ":" + alert.lat.toFixed(6) + "," + alert.lon.toFixed(6);
        }
        found.set(alert.uuid, alert);
      }
    }

    const sourceAlerts = client.traffic2 ? client.alertCache : found;
    if (!queries && sourceAlerts.size === 0) {
      throw new WazeError(failures[0] || "all viewport queries failed");
    }

    const now = Date.now();
    const alerts = [];
    const seenSpots = new Set();
    for (const raw of sourceAlerts.values()) {
      if (!raw.uuid) {
        raw.uuid = client.traffic2 && raw.alias
          ? raw.alias
          : raw.type + ":" + raw.lat.toFixed(6) + "," + raw.lon.toFixed(6);
      }
      const a = toApiAlert(raw, src);
      if (!(a.kind === "police" || a.kind === "traffic" || a.kind === "camera")) continue;

      if (haversineMi(lat, lon, a.lat, a.lon) > RADIUS_MI + 0.01) continue;

      const maxAge = MAX_AGE_MS[a.kind] || MAX_AGE_MS.traffic;
      if (now - (a.t || now) > maxAge) continue;

      if (a.kind === "traffic") {
        const spot = [a.cls, a.sub, a.lat.toFixed(4), a.lon.toFixed(4)].join("|");
        if (seenSpots.has(spot)) continue;
        seenSpots.add(spot);
      }
      alerts.push(a);
    }
    alerts.sort((a, b) => b.t - a.t || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

    const trimmed = alerts.slice(0, MAX_ALERTS);
    const out = {
      alerts: trimmed,
      queries,
      total: alerts.length,
      center: { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 },
    };
    if (trimmed.length < alerts.length) out.dropped = alerts.length - trimmed.length;
    if (failures.length) out.warnings = failures.slice(0, 3);
    ok = true;
    return out;
  } finally {
    releaseClient(lease, ok);
  }
}

const GMAPS_TILE_URL =
  "https://www.google.com/maps/vt/pb=!1m4!1m3!1i{z}!2i{x}!3i{y}!2m3!1e0!2sm!3i807574334!" +
  "2m9!1e2!2straffic!3i999999!4m2!1sincidents!2s1!4m2!1sincidents_text!2s1!3m8!2sen!3sus!" +
  "5e1105!12m4!1e68!2m2!1sset!2sRoadmap!4e0!5m1!1e0";

const GMAPS_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36",
  "Accept": "image/png,image/*;q=0.8,*/*;q=0.5",
  "Referer": "https://www.google.com/maps/",
};

function googleTrafficTileUrl(x, y, z) {
  return GMAPS_TILE_URL.replace("{z}", z).replace("{x}", x).replace("{y}", y);
}

function lonLatToTileFloat(lat, lon, z) {
  const n = 2 ** z;
  const latR = (lat * Math.PI) / 180;
  return {
    x: ((lon + 180) / 360) * n,
    y: ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n,
  };
}

function tileFloatToLatLon(x, y, z) {
  const n = 2 ** z;
  return {
    lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI,
    lon: (x / n) * 360 - 180,
  };
}

function googleTrafficTiles(lat, lon, z) {
  const n = 2 ** z;
  const dLat = RADIUS_MI / 69.0;
  const dLon = dLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const nw = lonLatToTileFloat(lat + dLat, lon - dLon, z);
  const se = lonLatToTileFloat(lat - dLat, lon + dLon, z);
  const x0 = Math.max(0, Math.floor(nw.x));
  const x1 = Math.min(n - 1, Math.floor(se.x));
  const y0 = Math.max(0, Math.floor(nw.y));
  const y1 = Math.min(n - 1, Math.floor(se.y));
  const tileMi = (24901 * Math.cos((lat * Math.PI) / 180)) / n;
  const reach = RADIUS_MI + tileMi * 0.75;
  const tiles = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const c = tileFloatToLatLon(x + 0.5, y + 0.5, z);
      if (haversineMi(lat, lon, c.lat, c.lon) <= reach) tiles.push({ x, y, z });
    }
  }
  return tiles;
}

function inflateZlib(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Response(stream).arrayBuffer().then((ab) => new Uint8Array(ab));
}

async function decodeTrafficTilePng(buf) {
  if (buf.length < 33 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
    throw new Error("not a PNG tile");
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 8, w = 0, h = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let plte = null, trns = null;
  const idat = [];
  let idatLen = 0;
  while (off + 12 <= buf.length) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]);
    const start = off + 8;
    if (start + len > buf.length) break;
    if (type === "IHDR") {
      w = dv.getUint32(start); h = dv.getUint32(start + 4);
      bitDepth = buf[start + 8]; colorType = buf[start + 9]; interlace = buf[start + 12];
    } else if (type === "PLTE") plte = buf.subarray(start, start + len);
    else if (type === "tRNS") trns = buf.subarray(start, start + len);
    else if (type === "IDAT") { idat.push(buf.subarray(start, start + len)); idatLen += len; }
    else if (type === "IEND") break;
    off = start + len + 4;
  }
  if (bitDepth !== 8 || interlace !== 0) throw new Error("unsupported PNG depth/interlace");
  const ch = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 3 ? 1 : 0;
  if (!ch || !w || !h || w > 1024 || h > 1024) throw new Error("unsupported PNG colour type " + colorType);
  const z = new Uint8Array(idatLen);
  let zo = 0;
  for (const part of idat) { z.set(part, zo); zo += part.length; }
  const inflated = await inflateZlib(z);
  const stride = w * ch;
  if (inflated.length < (stride + 1) * h) throw new Error("truncated PNG tile");
  const rows = new Uint8Array(stride * h);
  const prev = new Uint8Array(stride);
  let p = 0;
  for (let y = 0; y < h; y++) {
    const ft = inflated[p++];
    const cur = rows.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? cur[i - ch] : 0;
      const b = prev[i];
      const c = i >= ch ? prev[i - ch] : 0;
      let v = inflated[p++];
      if (ft === 1) v = (v + a) & 255;
      else if (ft === 2) v = (v + b) & 255;
      else if (ft === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (ft === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      cur[i] = v;
    }
    prev.set(cur);
  }
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (colorType === 3) {
      const pi = rows[i];
      if (plte && pi * 3 + 2 < plte.length) {
        data[o] = plte[pi * 3]; data[o + 1] = plte[pi * 3 + 1]; data[o + 2] = plte[pi * 3 + 2];
      }
      data[o + 3] = trns && pi < trns.length ? trns[pi] : 255;
    } else if (colorType === 6) {
      data[o] = rows[i * 4]; data[o + 1] = rows[i * 4 + 1]; data[o + 2] = rows[i * 4 + 2]; data[o + 3] = rows[i * 4 + 3];
    } else {
      data[o] = rows[i * 3]; data[o + 1] = rows[i * 3 + 1]; data[o + 2] = rows[i * 3 + 2]; data[o + 3] = 255;
    }
  }
  return { w, h, data };
}

function trafficColorClass(r, g, b) {
  if (r >= 180 && g <= 95 && b <= 95) return (r <= 215 && g <= 60) ? 4 : 3;
  if (r >= 215 && g >= 140 && g <= 222 && b <= 110) return 2;
  if (g >= 135 && r <= 130 && b >= 70 && b <= 200 && g >= r + 60) return 1;
  return 0;
}

function analyzeGoogleTile(img, tile, z, out) {
  const { w: W, h: H, data } = img;
  const N = W * H;
  const cls = new Uint8Array(N);
  const white = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const o = i * 4;
    if (data[o + 3] < 128) continue;
    const r = data[o], g = data[o + 1], b = data[o + 2];
    cls[i] = trafficColorClass(r, g, b);
    if (r >= 225 && g >= 225 && b >= 225) white[i] = 1;
  }

  const iconMask = new Uint8Array(N);
  const seen = new Uint8Array(N);
  const stack = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    if (cls[i] < 3 || seen[i]) continue;
    let top = 0;
    stack[top++] = i; seen[i] = 1;
    let n = 0, sx = 0, sy = 0, minx = W, maxx = -1, miny = H, maxy = -1;
    while (top) {
      const q = stack[--top];
      const x = q % W, y = (q / W) | 0;
      n++; sx += x; sy += y;
      if (x < minx) minx = x; if (x > maxx) maxx = x;
      if (y < miny) miny = y; if (y > maxy) maxy = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx;
          if (cls[j] >= 3 && !seen[j]) { seen[j] = 1; stack[top++] = j; }
        }
      }
    }
    const bw = maxx - minx + 1, bh = maxy - miny + 1;
    if (minx <= 0 || miny <= 0 || maxx >= W - 1 || maxy >= H - 1) continue;
    if (bw < 10 || bh < 10 || bw > 24 || bh > 24 || Math.abs(bw - bh) > 5) continue;
    if (n < 45 || n / (bw * bh) < 0.42) continue;
    const ccx = Math.round(sx / n), ccy = Math.round(sy / n);
    const rx = Math.max(3, Math.floor(bw / 3)), ry = Math.max(3, Math.floor(bh / 3));
    let whiteCore = 0;
    for (let y = Math.max(miny, ccy - ry); y <= Math.min(maxy, ccy + ry); y++) {
      for (let x = Math.max(minx, ccx - rx); x <= Math.min(maxx, ccx + rx); x++) {
        const j = y * W + x;
        if (cls[j] < 3 && white[j]) whiteCore++;
      }
    }
    if (whiteCore < 5) continue;
    for (let y = Math.max(0, miny - 1); y <= Math.min(H - 1, maxy + 1); y++) {
      for (let x = Math.max(0, minx - 1); x <= Math.min(W - 1, maxx + 1); x++) iconMask[y * W + x] = 1;
    }
  }

  const CELL = 10;
  const PAD = 2.8;
  for (let cy = 0; cy < H; cy += CELL) {
    for (let cx = 0; cx < W; cx += CELL) {
      const xEnd = Math.min(W, cx + CELL), yEnd = Math.min(H, cy + CELL);
      for (let heavy = 0; heavy < 2; heavy++) {
        const xs = [], ys = [];
        for (let y = cy; y < yEnd; y++) {
          for (let x = cx; x < xEnd; x++) {
            const j = y * W + x;
            if (iconMask[j]) continue;
            const c = cls[j];
            if (heavy ? c >= 3 : c === 2) { xs.push(x); ys.push(y); }
          }
        }
        const n = xs.length;
        if (n < (heavy ? 5 : 6)) continue;
        let mx = 0, my = 0;
        for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
        mx /= n; my /= n;
        let sxx = 0, syy = 0, sxy = 0;
        for (let i = 0; i < n; i++) {
          const dx = xs[i] - mx, dy = ys[i] - my;
          sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
        }
        const diff = (sxx - syy) / 2, disc = Math.sqrt(diff * diff + sxy * sxy);
        const l1 = (sxx + syy) / 2 + disc, l2 = Math.max(0, (sxx + syy) / 2 - disc);

        if (l1 < 2.5 || l2 > l1 * 0.24) continue;
        const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        const ux = Math.cos(ang), uy = Math.sin(ang);
        let tmin = 1e9, tmax = -1e9;
        for (let i = 0; i < n; i++) {
          const t = (xs[i] - mx) * ux + (ys[i] - my) * uy;
          if (t < tmin) tmin = t;
          if (t > tmax) tmax = t;
        }
        if (tmax - tmin < 6) continue;
        const half = (tmax - tmin) / 2 + PAD;
        const tc = (tmax + tmin) / 2;
        const ax = tile.x * 256 + (mx + ux * (tc - half));
        const ay = tile.y * 256 + (my + uy * (tc - half));
        const bx = tile.x * 256 + (mx + ux * (tc + half));
        const by = tile.y * 256 + (my + uy * (tc + half));
        const A = tileFloatToLatLon(ax / 256, ay / 256, z);
        const B = tileFloatToLatLon(bx / 256, by / 256, z);
        const mid = tileFloatToLatLon((ax + bx) / 512, (ay + by) / 512, z);
        const gcx = tile.x * (256 / CELL) + Math.floor(cx / CELL);
        const gcy = tile.y * (256 / CELL) + Math.floor(cy / CELL);
        out.segments.push({
          id: "g-" + (heavy ? "h" : "m") + "-" + z + "-" + gcx + "-" + gcy,
          k: heavy ? "h" : "m",
          a: [Math.round(A.lat * 1e5) / 1e5, Math.round(A.lon * 1e5) / 1e5],
          b: [Math.round(B.lat * 1e5) / 1e5, Math.round(B.lon * 1e5) / 1e5],
          lat: mid.lat, lon: mid.lon,
          n, z,
        });
      }
    }
  }
}

async function fetchGoogleTile(tile, budget) {
  const url = googleTrafficTileUrl(tile.x, tile.y, tile.z);
  // Cache API calls count toward the 10-subrequest invocation limit on free
  // Workers, so tiles are fetched directly over sockets.
  const path = url.slice("https://www.google.com".length);
  let raw = null;
  try {
    raw = await rawSocketRetry("GET", "www.google.com", path, GMAPS_HEADERS, null, 15000, 2, budget);
    if (raw && raw.status >= 500 && raw.status < 600) {
      await sleep(200);
      raw = await rawSocketGet("www.google.com", path, GMAPS_HEADERS, 15000, budget);
    }
  } catch (e) {
    raw = null;
  }
  let buf;
  if (raw) {
    if (raw.status < 200 || raw.status >= 300) throw new Error("HTTP " + raw.status);
    const ct = raw.headers["content-type"] || "";
    if (!/image\/png/i.test(ct)) throw new Error("unexpected content-type " + ct);
    buf = raw.body;
  } else {
    if (!takeSubrequest(budget)) throw new Error("subrequest budget exhausted");
    const res = await fetch(url, { headers: GMAPS_HEADERS, signal: timeoutSignal(15000) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const ct = res.headers.get("content-type") || "";
    if (!/image\/png/i.test(ct)) throw new Error("unexpected content-type " + ct);
    buf = new Uint8Array(await res.arrayBuffer());
  }
  return buf;
}

async function fetchGoogleTraffic(lat, lon) {
  const budget = makeBudget();
  const z = GMAPS_ZOOM;
  const tiles = googleTrafficTiles(lat, lon, z);
  if (!tiles.length) throw new WazeError("no tiles");
  const raw = { segments: [] };
  const failures = [];
  const results = await Promise.all(tiles.map(async (tile) => {
    try {
      const buf = await fetchGoogleTile(tile, budget);
      const img = await decodeTrafficTilePng(buf);
      return { tile, img };
    } catch (e) {
      failures.push("tile " + tile.x + "," + tile.y + ": " + ((e && e.message) || String(e)));
      return null;
    }
  }));
  let okTiles = 0;
  for (const r of results) {
    if (!r) continue;
    okTiles++;
    analyzeGoogleTile(r.img, r.tile, z, raw);
  }
  if (!okTiles) throw new WazeError("tiles failed (" + (failures[0] || "no response") + ")");

  const kept = raw.segments
    .filter((s) => haversineMi(lat, lon, s.lat, s.lon) <= RADIUS_MI + 0.25)
    .sort((a, b) => (b.k === "h") - (a.k === "h") || b.n - a.n);
  const trimmed = kept.slice(0, GMAPS_MAX_SEGMENTS);
  const traffic = trimmed.map((s) => ({ id: s.id, k: s.k, a: s.a, b: s.b }));
  const out = {
    alerts: [],
    traffic,
    heavy: traffic.filter((s) => s.k === "h").length,
    slow: traffic.filter((s) => s.k !== "h").length,
    queries: okTiles,
    total: kept.length,
    tiles: tiles.length,
    mode: "traffic-roads",
    center: { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 },
  };
  if (traffic.length < kept.length) out.dropped = kept.length - traffic.length;
  if (failures.length) out.warnings = failures.slice(0, 3);
  return out;
}

const APPLE_DIRECTIONS_URL = "https://maps.apple.com/data/direction?lang=en-US";
const APPLE_HEADERS = {
  "content-type": "application/json",
  "accept": "*/*",
  "origin": "https://maps.apple.com",
  "referer": "https://maps.apple.com/",
  "accept-language": "en-US",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.167 Safari/537.36",
};

const appleRound = (n) => Math.round(n * 1e6) / 1e6;

function appleDestination(lat, lon, bearingDeg, distMi) {
  const d = distMi / EARTH_RADIUS_MI;
  const b = (bearingDeg * Math.PI) / 180;
  const p1 = (lat * Math.PI) / 180;
  const l1 = (lon * Math.PI) / 180;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: (p2 * 180) / Math.PI, lon: (l2 * 180) / Math.PI };
}

async function fetchAppleDirection(lat, lon, dest, budget) {
  const body = JSON.stringify({
    locations: [
      { location: { latitude: lat, longitude: lon } },
      { location: { latitude: dest.lat, longitude: dest.lon } },
    ],
    dirflg: "driving",
    dcc: "US",
    analyticMetadata: {
      appIdentifier: "com.apple.MapsWeb",
      appMajorVersion: "1",
      appMinorVersion: "1.8.293",
      serviceTag: { tag: "7d3c1e6a-2b4f-4c8d-9e1a-5f6b7c8d9e0f" },
    },
  });
  let raw = null;
  try {
    raw = await rawSocketRetry("POST", "maps.apple.com", "/data/direction?lang=en-US", APPLE_HEADERS, body, 12000, 2, budget);
  } catch (e) {
    raw = null;
  }
  let status = 0;
  let text = "";
  if (raw) {
    status = raw.status;
    text = decoder.decode(raw.body);
  } else {
    if (!takeSubrequest(budget)) throw new Error("subrequest budget exhausted");
    const res = await fetch(APPLE_DIRECTIONS_URL, {
      method: "POST",
      headers: APPLE_HEADERS,
      body,
      signal: timeoutSignal(12000),
    });
    status = res.status;
    text = await res.text();
  }
  if (status < 200 || status >= 300 || text.charAt(0) !== "{") {
    throw new Error("HTTP " + status + (text.length ? " (" + text.slice(0, 40).replace(/\s+/g, " ") + ")" : ""));
  }
  const data = JSON.parse(text);
  if (!data || !Array.isArray(data.waypointRoute)) throw new Error("bad response");
  return data;
}

const APPLE_INCIDENT_TYPES = {
  ACCIDENT: "APPLE_ACCIDENT",
  HAZARD: "APPLE_HAZARD",
  CONSTRUCTION: "APPLE_CONSTRUCTION",
  LANE_CLOSURE: "APPLE_LANE_CLOSURE",
  ROAD_CLOSURE: "APPLE_ROAD_CLOSURE",
  AREA_INCIDENT: "APPLE_AREA_INCIDENT",
};

function appleIncidentAlert(inc, now) {
  if (!inc || inc.shouldDisplayOnMap === false) return null;
  const pos = inc.position || {};
  const lat = Number(pos.lat);
  const lon = Number(pos.lng);
  if (!(lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180)) return null;
  if (Math.abs(lat) < 0.001 && Math.abs(lon) < 0.001) return null;
  const rawType = String(inc.type || "OTHER").toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  const sub = APPLE_INCIDENT_TYPES[rawType] || "APPLE_" + rawType;
  const start = Number(inc.startTime);
  const t = start > 0 ? start : now;
  const alertId = String(inc.incidentId || (rawType + ":" + lat.toFixed(5) + "," + lon.toFixed(5)));
  const label = String(inc.info || inc.street || "").trim();
  const cross = String(inc.crossStreet || "").trim();
  const out = {
    id: "ap-" + alertId,
    kind: "traffic",
    cls: sub,
    sub,
    lat: appleRound(lat),
    lon: appleRound(lon),
    t,
    street: label || cross,
    thumbs: Math.max(0, Number(inc.userReportsCount) || 0),
    src: "applemaps",
  };
  const end = Number(inc.endTime);
  if (end > now) out.expiresAt = end;
  return out;
}

async function fetchAppleTraffic(lat, lon) {
  const budget = makeBudget();
  const targets = APPLE_BEARINGS.map((b) => ({
    bearing: b,
    dest: appleDestination(lat, lon, b, APPLE_SAMPLE_MI),
  }));
  const warnings = [];
  const raw = new Map();
  const incidents = new Map();
  const now = Date.now();
  let okCount = 0;
  let routeCount = 0;
  const results = await Promise.all(
    targets.map(async (t) => {
      try {
        return await fetchAppleDirection(lat, lon, t.dest, budget);
      } catch (e) {
        warnings.push("bearings " + t.bearing + ": " + ((e && e.message) || String(e)));
        return null;
      }
    })
  );
  for (const data of results) {
    if (!data) continue;
    okCount++;
    for (const wr of data.waypointRoute || []) {
      for (const inc of wr.incidentsOnRouteLegs || []) {
        const alert = appleIncidentAlert(inc, now);
        if (!alert) continue;
        if (haversineMi(lat, lon, alert.lat, alert.lon) > RADIUS_MI + 0.25) continue;
        const key = alert.id;
        const old = incidents.get(key);
        if (!old || (alert.t || 0) >= (old.t || 0)) incidents.set(key, alert);
      }
      for (const leg of wr.routeLeg || []) {
        routeCount++;
        const path = leg.decodedPathLeg || [];
        const colors = leg.trafficColor || [];
        const offsets = leg.trafficColorOffset || [];
        if (!path.length || !colors.length) continue;
        for (let i = 0; i < colors.length; i++) {
          const c = Number(colors[i]);
          if (!(c <= 2)) continue;
          const startM = Number(offsets[i]) || 0;
          const endM = i + 1 < offsets.length ? Number(offsets[i + 1]) : (Number(leg.distance) || Infinity);
          const pts = [];
          for (const p of path) {
            const posM = (Number(p.offsetCm) || 0) / 100;
            if (posM >= startM && posM < endM && p.location && Number.isFinite(p.location.lat) && Number.isFinite(p.location.lng)) {
              pts.push(p.location);
            }
          }
          for (let k = 0; k + 1 < pts.length; k++) {
            const a = pts[k];
            const b = pts[k + 1];
            const midLat = (a.lat + b.lat) / 2;
            const midLon = (a.lng + b.lng) / 2;
            if (haversineMi(lat, lon, midLat, midLon) > RADIUS_MI + 0.25) continue;
            const len = haversineMi(a.lat, a.lng, b.lat, b.lng);
            if (len < 0.004 || len > 0.6) continue;
            const seg = {
              k: c <= 1 ? "h" : "m",
              a: [appleRound(a.lat), appleRound(a.lng)],
              b: [appleRound(b.lat), appleRound(b.lng)],
              n: len,
            };
            const key = [seg.a.join(","), seg.b.join(",")].sort().join("|");
            const old = raw.get(key);
            if (!old || (seg.k === "h" && old.k !== "h")) raw.set(key, seg);
          }
        }
      }
    }
  }
  if (!okCount) {
    throw new WazeError("directions failed (" + (warnings[0] || "no response") + ")");
  }

  const kept = [...raw.values()].sort((a, b) => (b.k === "h") - (a.k === "h") || b.n - a.n);
  const trimmed = kept.slice(0, APPLE_MAX_SEGMENTS);
  const traffic = trimmed.map((s, i) => ({ id: "ap-" + i, k: s.k, a: s.a, b: s.b }));
  const alerts = [...incidents.values()].sort((a, b) => (b.t || 0) - (a.t || 0)).slice(0, 80);
  const out = {
    alerts,
    traffic,
    heavy: traffic.filter((s) => s.k === "h").length,
    slow: traffic.filter((s) => s.k !== "h").length,
    queries: okCount,
    routes: routeCount,
    incidents: alerts.length,
    total: kept.length,
    mode: "routes",
    center: { lat: appleRound(lat), lon: appleRound(lon) },
  };
  if (traffic.length < kept.length) out.dropped = kept.length - traffic.length;
  if (warnings.length) out.warnings = warnings.slice(0, 3);
  return out;
}

const LEOFLIGHTS_ACTIVE_URL = "https://spectrenav.com/api/flight/active";
const LEOFLIGHTS_ALERTS_URL = "https://spectrenav.com/api/flight/speed-enforcement-alerts?type=all";
const FLIGHT_RADIUS_MI = 10;
const FLIGHT_MAX_ALERTS = 12;
const FLIGHT_SPEED_ENFORCEMENT_MIN = 0.5;
const FLIGHT_ROAD_PROXIMITY_MIN = 0.85;
const LEOFLIGHTS_HEADERS = {
  "accept": "application/json, text/plain, */*",
  "accept-language": "en-US,en;q=0.9",
  "referer": "https://spectrenav.com/leoflights",
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.167 Safari/537.36",
};

async function fetchSpectreJson(url, ms, budget) {
  let lastErr = null;
  let target = null;
  try { target = new URL(url); } catch (e) { target = null; }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      let raw = null;
      if (target) {
        try {
          raw = await rawSocketRetry("GET", target.hostname, target.pathname + target.search, LEOFLIGHTS_HEADERS, null, ms, 2, budget);
        } catch (e) {
          raw = null;
          if (/timeout/i.test(String((e && e.message) || ""))) throw e;
        }
      }
      if (raw) {
        if (raw.status < 200 || raw.status >= 300) throw new Error("HTTP " + raw.status);
        return JSON.parse(decoder.decode(raw.body));
      }
      if (!takeSubrequest(budget)) throw new Error("subrequest budget exhausted");
      const res = await fetch(url, { headers: LEOFLIGHTS_HEADERS, signal: timeoutSignal(ms) });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (attempt === 0) await sleep(250);
    }
  }
  throw lastErr || new Error("request failed");
}

function flightSeenMs(value) {
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : Date.now();
}

async function fetchFlightAlerts(lat, lon) {
  const budget = makeBudget();
  const [activeRes, alertsRes] = await Promise.allSettled([
    fetchSpectreJson(LEOFLIGHTS_ACTIVE_URL, 15000, budget),
    fetchSpectreJson(LEOFLIGHTS_ALERTS_URL, 15000, budget),
  ]);
  if (activeRes.status !== "fulfilled" || !Array.isArray(activeRes.value)) {
    const why = activeRes.status === "rejected"
      ? String((activeRes.reason && activeRes.reason.message) || activeRes.reason)
      : "unexpected response";
    throw new WazeError("feed failed (" + why + ")");
  }
  const active = activeRes.value;
  const highways = new Map();
  if (alertsRes.status === "fulfilled" && Array.isArray(alertsRes.value)) {
    for (const al of alertsRes.value) {
      if (!al || !al.hex) continue;
      const k = String(al.hex).toLowerCase();
      const prev = highways.get(k);
      if (!prev || (!prev.active && al.isActive)) {
        highways.set(k, {
          active: !!al.isActive,
          highway: String(al.highwayName || "").trim(),
          pattern: String(al.patternType || "").trim(),
        });
      }
    }
  }

  const seen = new Set();
  const flights = [];
  let scanned = 0;
  let airborne = 0;
  let flagged = 0;
  for (const f of active) {
    if (!f) continue;
    scanned++;
    if (f.isAirborne === false) continue;
    airborne++;
    const flat = Number(f.latitude);
    const flon = Number(f.longitude);
    if (!Number.isFinite(flat) || !Number.isFinite(flon) || Math.abs(flat) > 90 || Math.abs(flon) > 180) continue;
    const dist = haversineMi(lat, lon, flat, flon);
    if (dist > FLIGHT_RADIUS_MI + 0.05) continue;
    const probs = (f.model && f.model.probs) || null;
    if (!probs) continue;
    const se = Number(probs.speed_enforcement) || 0;
    const rp = Number(probs.road_proximity) || 0;
    if (!(se >= FLIGHT_SPEED_ENFORCEMENT_MIN || rp >= FLIGHT_ROAD_PROXIMITY_MIN)) continue;
    flagged++;
    const hex = String(f.hex || f.callsign || f.tailNumber || flat.toFixed(4) + "," + flon.toFixed(4)).toLowerCase();
    if (seen.has(hex)) continue;
    seen.add(hex);
    const tail = String(f.tailNumber || "").trim();
    const callsign = String(f.callsign || "").trim();
    const operator = String(f.operator || tail || callsign || "Unknown aircraft").trim();
    const hw = highways.get(hex) || null;
    const reason = se >= FLIGHT_SPEED_ENFORCEMENT_MIN && rp >= FLIGHT_ROAD_PROXIMITY_MIN
      ? "speed_enforcement+road_proximity"
      : se >= FLIGHT_SPEED_ENFORCEMENT_MIN ? "speed_enforcement" : "road_proximity";
    flights.push({
      id: hex,
      kind: "flight",
      cls: "LEO_AIRCRAFT",
      sub: reason,
      lat: Math.round(flat * 1e6) / 1e6,
      lon: Math.round(flon * 1e6) / 1e6,
      t: flightSeenMs(f.lastSeen),
      thumbs: 0,
      street: hw && hw.highway ? hw.highway : "",
      city: operator,
      hex,
      tail,
      callsign,
      operator,
      aircraftClass: String(f.aircraftClass || ""),
      altitudeFt: Number(f.altitude) || 0,
      speedKt: Number(f.speed) || 0,
      heading: Number(f.heading) || 0,
      distMi: Math.round(dist * 100) / 100,
      speedEnforcement: Math.round(se * 1000) / 10,
      roadProximity: Math.round(rp * 1000) / 10,
      highway: hw && hw.highway ? hw.highway : "",
      pattern: hw && hw.pattern ? hw.pattern : "",
      src: "leoflights",
    });
  }

  flights.sort((a, b) => b.speedEnforcement - a.speedEnforcement || a.distMi - b.distMi);
  const trimmed = flights.slice(0, FLIGHT_MAX_ALERTS);
  const out = {
    alerts: trimmed,
    total: flights.length,
    mode: "leoflights",
    radiusMi: FLIGHT_RADIUS_MI,
    scanned,
    airborne,
    flagged,
    highways: highways.size,
    center: { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 },
  };
  if (trimmed.length < flights.length) out.dropped = flights.length - trimmed.length;
  if (alertsRes.status !== "fulfilled") out.warnings = ["speed-enforcement alerts feed unavailable; highway names omitted"];
  return out;
}

const DRIVESMARTER_UA = "DriveSmarter/4.13.1 (Android)";
const DRIVESMARTER_AUTH_BASE = "https://api.drivesmarter.com/auth";
const DRIVESMARTER_ALERTS_BASE = "https://alerts.drivealert.io/api/1_0";
const DRIVESMARTER_TIMEOUT_MS = 12000;
const DRIVESMARTER_TTL_MS = {
  radar: 60 * 60 * 1000,
  laser: 45 * 60 * 1000,
  police: 90 * 60 * 1000,
};
const DRIVESMARTER_DEFENDER_MAX = 300;
const DRIVESMARTER_DEFENDER_TYPES = {
  100: { name: "RED_LIGHT_CAMERA", label: "Red-light camera", pin: "red" },
  101: { name: "SPEED_CAMERA", label: "Speed camera", pin: "speed" },
  102: { name: "AIR_PATROL", label: "Air patrol", pin: "air" },
  103: { name: "AVERAGE_SPEED_CAMERA", label: "Average speed camera", pin: "speed" },
  104: { name: "RED_LIGHT_SPEED_CAMERA", label: "Red-light + speed camera", pin: "red" },
  105: { name: "HOV_LANE_CAMERA", label: "HOV lane camera", pin: "hov" },
  109: { name: "SPEED_TRAP", label: "Speed trap", pin: "speed" },
};
const DRIVESMARTER_DEFENDER_SUBTYPES = {
  0: "START",
  1: "MIDDLE",
  2: "END",
};
const DRIVESMARTER_LIVE_TYPES = {
  500: "X_BAND",
  501: "KU_BAND",
  502: "K_BAND",
  503: "KA_BAND",
  505: "LASER",
  506: "STRELKA",
  507: "MULTA_CD",
  508: "MULTA_CT",
  509: "GATSO",
  512: "GATSO_RT4",
  513: "MESTA_210C",
  514: "MESTA_FUSION",
  515: "DAHUA",
  516: "ACUSENSUS",
  517: "HALO2",
};

class DriveSmarterError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "DriveSmarterError";
    this.code = code || "upstream";
  }
}

const DS_AUTH = {
  fingerprint: "",
  token: "",
  refreshToken: "",
  email: "",
  renewPromise: null,
};

const MD5_K = [];
for (let i = 0; i < 64; i++) {
  MD5_K.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0);
}

function md5Hex(input) {
  const bytes = new TextEncoder().encode(String(input));
  const len = bytes.length;
  const bitLen = len * 8;
  const paddedLen = (((len + 8) >> 6) + 1) << 6;
  const msg = new Uint8Array(paddedLen);
  msg.set(bytes);
  msg[len] = 0x80;
  const view = new DataView(msg.buffer);
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

  for (let off = 0; off < paddedLen; off += 64) {
    const M = new Int32Array(16);
    for (let i = 0; i < 16; i++) M[i] = view.getInt32(off + i * 4, true);
    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;
    for (let i = 0; i < 64; i++) {
      let F;
      let g;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      F = (F + A + MD5_K[i] + M[g]) | 0;
      A = D;
      D = C;
      C = B;
      const s = S[(i >> 4) * 4 + (i & 3)];
      B = (B + ((F << s) | (F >>> (32 - s)))) | 0;
    }
    a0 = (a0 + A) | 0;
    b0 = (b0 + B) | 0;
    c0 = (c0 + C) | 0;
    d0 = (d0 + D) | 0;
  }

  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setInt32(0, a0, true);
  ov.setInt32(4, b0, true);
  ov.setInt32(8, c0, true);
  ov.setInt32(12, d0, true);
  let hex = "";
  for (let i = 0; i < 16; i++) hex += out[i].toString(16).padStart(2, "0");
  return hex;
}

function dsEnv(env, names) {
  if (!env) return "";
  for (const name of names) {
    const value = env[name];
    if (value !== undefined && value !== null && String(value).trim() !== "") return String(value).trim();
  }
  return "";
}

function driveSmarterConfig(env) {
  const email = dsEnv(env, ["DRIVESMARTER_EMAIL", "DRIVE_SMARTER_EMAIL", "DRIVESMART_EMAIL"]).toLowerCase();
  const password = dsEnv(env, ["DRIVESMARTER_PASSWORD", "DRIVE_SMARTER_PASSWORD", "DRIVESMART_PASSWORD"]);
  const envJwt = dsEnv(env, ["DRIVESMARTER_JWT_TOKEN", "DRIVE_SMARTER_JWT_TOKEN", "DRIVE_SMART_JWT_TOKEN", "DRIVESMARTER_TOKEN"]);
  const enabledRaw = dsEnv(env, ["DRIVESMARTER_ENABLED", "DRIVE_SMARTER_ENABLED", "DRIVE_SMART_ENABLED"]);
  const enabled = !/^(false|0|no|off)$/i.test(enabledRaw);
  const aid = dsEnv(env, ["DRIVESMARTER_AID", "DRIVE_SMARTER_AID", "DRIVE_SMART_AID"]).toLowerCase();
  const userId = dsEnv(env, ["DRIVESMARTER_USER_ID", "DRIVE_SMARTER_USER_ID", "DRIVE_SMART_USER_ID"]).toLowerCase();
  const deviceName = dsEnv(env, ["DRIVESMARTER_DEVICE_NAME", "DRIVE_SMARTER_DEVICE_NAME", "DRIVE_SMART_DEVICE_NAME"]);
  const radRaw = Number(dsEnv(env, ["DRIVESMARTER_RAD", "DRIVE_SMARTER_RAD", "DRIVE_SMART_RAD"]) || 20);
  const rad = Number.isFinite(radRaw) && radRaw > 0 ? Math.round(radRaw) : 20;
  return {
    email,
    password,
    envJwt,
    enabled,
    configured: Boolean((email && password) || envJwt),
    aid,
    userId,
    deviceName,
    rad,
  };
}

function jwtEmail(token) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length < 2) return "";
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    const email = payload && (payload.email || payload.mail || payload.user_email || payload.upn);
    return email ? String(email).trim().toLowerCase() : "";
  } catch (e) {
    return "";
  }
}

function dsSyncConfig(cfg) {
  const fingerprint = [cfg.envJwt, cfg.email, cfg.password].join("\n");
  if (DS_AUTH.fingerprint !== fingerprint) {
    DS_AUTH.fingerprint = fingerprint;
    DS_AUTH.token = "";
    DS_AUTH.refreshToken = "";
    DS_AUTH.email = "";
    DS_AUTH.renewPromise = null;
  }
  if (!DS_AUTH.token && cfg.envJwt) DS_AUTH.token = cfg.envJwt;
}

function dsExtractAuth(payload) {
  if (!payload || typeof payload !== "object") return null;
  const candidates = [payload.data, payload.result, payload];
  for (const c of candidates) {
    if (!c || typeof c !== "object") continue;
    const token = c.jwtToken || c.jwt_token || c.accessToken || c.access_token || c.token || c.jwt;
    if (!token) continue;
    const refresh = c.refreshToken || c.refresh_token || "";
    const email = c.email || c.userEmail || (c.user && c.user.email) || "";
    return {
      token: String(token),
      refreshToken: refresh ? String(refresh) : "",
      email: email ? String(email).trim().toLowerCase() : "",
    };
  }
  return null;
}

async function dsAuthPost(path, body, budget) {
  let status = 0;
  let text = "";
  const payload = JSON.stringify(body);
  const headers = {
    "user-agent": DRIVESMARTER_UA,
    "content-type": "application/json",
    "accept": "application/json",
  };
  try {
    let raw = null;
    try {
      raw = await rawSocketRetry("POST", "api.drivesmarter.com", "/auth" + path, headers, payload, DRIVESMARTER_TIMEOUT_MS, 2, budget);
    } catch (e) {
      raw = null;
    }
    if (raw) {
      status = raw.status;
      text = decoder.decode(raw.body);
    } else {
      if (!takeSubrequest(budget)) throw new Error("subrequest budget exhausted");
      const res = await fetch(DRIVESMARTER_AUTH_BASE + path, {
        method: "POST",
        headers,
        body: payload,
        signal: timeoutSignal(DRIVESMARTER_TIMEOUT_MS),
      });
      status = res.status;
      text = await res.text();
    }
  } catch (e) {
    const aborted = e && (e.name === "AbortError" || e.name === "TimeoutError");
    throw new DriveSmarterError(
      aborted ? "DriveSmarter sign-in timed out" : "DriveSmarter sign-in request failed",
      aborted ? "timeout" : "upstream"
    );
  }
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (e) {
    data = null;
  }
  if (status < 200 || status >= 300) {
    const detail = data && typeof data === "object" ? String(data.message || data.error || "").slice(0, 100) : "";
    throw new DriveSmarterError(
      "DriveSmarter sign-in failed (HTTP " + status + (detail ? ": " + detail : "") + ")",
      "drivesmarter_auth"
    );
  }
  return data;
}

async function dsLogin(cfg, budget) {
  if (!cfg.email || !cfg.password) {
    throw new DriveSmarterError("DriveSmarter sign-in failed", "drivesmarter_auth");
  }
  const data = await dsAuthPost("/v0/user/login", {
    email: cfg.email,
    password: cfg.password,
  }, budget);
  const info = dsExtractAuth(data);
  if (!info || !info.token) {
    throw new DriveSmarterError("DriveSmarter sign-in did not return a token", "drivesmarter_auth");
  }
  DS_AUTH.token = info.token;
  DS_AUTH.refreshToken = info.refreshToken || "";
  DS_AUTH.email = info.email || cfg.email;
}

async function dsRenewOnce(cfg, budget) {
  if (DS_AUTH.renewPromise) return DS_AUTH.renewPromise;
  DS_AUTH.renewPromise = (async () => {
    const email = cfg.email || DS_AUTH.email || jwtEmail(DS_AUTH.token || cfg.envJwt);
    if (email && DS_AUTH.refreshToken) {
      try {
        const data = await dsAuthPost("/v0/user/token-refresh", {
          email,
          refresh_token: DS_AUTH.refreshToken,
        }, budget);
        const info = dsExtractAuth(data);
        if (info && info.token) {
          DS_AUTH.token = info.token;
          if (info.refreshToken) DS_AUTH.refreshToken = info.refreshToken;
          if (info.email) DS_AUTH.email = info.email;
          return true;
        }
      } catch (e) {
        // Refresh failed; fall back to a fresh login when account credentials exist.
      }
    }
    if (cfg.email && cfg.password) {
      await dsLogin(cfg, budget);
      return true;
    }
    return false;
  })();
  try {
    return await DS_AUTH.renewPromise;
  } finally {
    DS_AUTH.renewPromise = null;
  }
}

async function dsEnsureToken(cfg, budget) {
  if (DS_AUTH.token) return DS_AUTH.token;
  if (cfg.email && cfg.password) {
    await dsLogin(cfg, budget);
    return DS_AUTH.token;
  }
  if (cfg.envJwt) {
    DS_AUTH.token = cfg.envJwt;
    return DS_AUTH.token;
  }
  throw new DriveSmarterError("DriveSmarter is not configured", "drivesmarter_not_configured");
}

async function dsRawGet(url, token, budget) {
  let status = 0;
  let text = "";
  let target;
  try {
    target = url instanceof URL ? url : new URL(url);
  } catch (e) {
    throw new DriveSmarterError("DriveSmarter request failed", "upstream");
  }
  const headers = {
    "authorization": "Bearer " + token,
    "user-agent": DRIVESMARTER_UA,
    "accept": "application/json",
  };
  try {
    let raw = null;
    try {
      raw = await rawSocketRetry("GET", target.hostname, target.pathname + target.search, headers, null, DRIVESMARTER_TIMEOUT_MS, 2, budget);
      if (raw && raw.status >= 500 && raw.status < 600) {
        await sleep(200);
        raw = await rawSocketGet(target.hostname, target.pathname + target.search, headers, DRIVESMARTER_TIMEOUT_MS, budget);
      }
    } catch (e) {
      raw = null;
    }
    if (raw) {
      status = raw.status;
      text = decoder.decode(raw.body);
    } else {
      if (!takeSubrequest(budget)) throw new Error("subrequest budget exhausted");
      const res = await fetch(url, {
        headers,
        signal: timeoutSignal(DRIVESMARTER_TIMEOUT_MS),
      });
      status = res.status;
      text = await res.text();
    }
  } catch (e) {
    const aborted = e && (e.name === "AbortError" || e.name === "TimeoutError");
    throw new DriveSmarterError(
      aborted ? "DriveSmarter request timed out" : "DriveSmarter request failed",
      aborted ? "timeout" : "upstream"
    );
  }
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (e) {
    data = null;
  }
  return { res: { ok: status >= 200 && status < 300, status }, data };
}

function dsSafeGet(url, token, budget) {
  return dsRawGet(url, token, budget).catch((err) => ({ res: { ok: false, status: 0 }, data: null, err }));
}

async function dsGetMany(urls, cfg, budget) {
  let token = await dsEnsureToken(cfg, budget);
  let results = await Promise.all(urls.map((u) => dsSafeGet(u, token, budget)));
  const transient = (r) => r.res.status === 401 || r.res.status === 403 || r.res.status === 429 || r.res.status >= 500;
  if (results.some(transient)) {
    let renewed = false;
    try {
      renewed = await dsRenewOnce(cfg, budget);
    } catch (e) {
      renewed = false;
    }
    if (renewed) {
      token = DS_AUTH.token;
      const retryIdx = results.map((r, i) => (transient(r) ? i : -1)).filter((i) => i >= 0);
      const retried = await Promise.all(retryIdx.map((i) => dsSafeGet(urls[i], token, budget)));
      retryIdx.forEach((i, k) => { results[i] = retried[k]; });
      // One short retry for requests that still fail right after token renewal
      // (upstream occasionally answers a transient 403 or 5xx).
      const againIdx = results.map((r, i) => (r.res.status === 403 || r.res.status === 429 || r.res.status >= 500 ? i : -1)).filter((i) => i >= 0);
      if (againIdx.length) {
        await sleep(280);
        const again = await Promise.all(againIdx.map((i) => dsSafeGet(urls[i], token, budget)));
        againIdx.forEach((i, k) => { results[i] = again[k]; });
      }
    }
  }
  return results;
}

function dsGetBoth(urls, cfg) {
  return dsGetMany(urls, cfg);
}

function dsResultError(r) {
  const detail = r.data && typeof r.data === "object" ? String(r.data.message || r.data.error || "").slice(0, 100) : "";
  const code = r.res.status === 401 || r.res.status === 403 ? "drivesmarter_auth" : "upstream";
  return new DriveSmarterError("DriveSmarter HTTP " + r.res.status + (detail ? " (" + detail + ")" : ""), code);
}

function dsItems(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object" && Array.isArray(data.items)) return data.items;
  return null;
}

function dsConfidence(item) {
  const hasRrank = item.rrank !== undefined && item.rrank !== null && item.rrank !== "";
  const rr = Number(item.rrank);
  if (hasRrank && Number.isFinite(rr) && rr > 0) {
    const value = rr <= 1 ? rr * 100 : rr;
    return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
  }
  const hasTlvl = item.tlvl !== undefined && item.tlvl !== null && item.tlvl !== "";
  const tl = Number(item.tlvl);
  if (hasTlvl && Number.isFinite(tl)) {
    if (tl === 1) return 60;
    if (tl === 2) return 75;
    if (tl === 3) return 90;
  }
  return 70;
}

function dsConfirmations(item, order) {
  for (const key of order) {
    const raw = item[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n)) return Math.max(1, Math.min(9999, Math.round(n)));
  }
  return 1;
}

function dsObservedAt(item) {
  for (const key of ["cdt", "rtime"]) {
    const raw = item[key];
    if (raw === undefined || raw === null || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n < 100000000000 ? n * 1000 : n;
  }
  return Date.now();
}

function dsDirection(item) {
  const raw = item.hdng;
  if (raw === undefined || raw === null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function mapDriveSmarterLive(item, now) {
  if (!item || typeof item !== "object") return null;
  const code = Number(item.type);
  if (!Object.prototype.hasOwnProperty.call(DRIVESMARTER_LIVE_TYPES, code)) return null;
  if (item.id === undefined || item.id === null || String(item.id).trim() === "") return null;
  const lat = Number(item.lat);
  const lon = Number(item.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const type = code === 505 ? "laser" : "radar";
  const observedAt = dsObservedAt(item);
  const ttl = DRIVESMARTER_TTL_MS[type];
  if (now - observedAt > ttl) return null;
  const rawId = String(item.id).trim();
  const out = {
    id: "alert:" + rawId,
    sourceAlertId: "alert:" + rawId,
    type,
    subtype: DRIVESMARTER_LIVE_TYPES[code],
    lat: Math.round(lat * 1e6) / 1e6,
    lon: Math.round(lon * 1e6) / 1e6,
    confidence: dsConfidence(item),
    confirmations: dsConfirmations(item, ["rep", "thu"]),
    observedAt,
    expiresAt: Math.min(observedAt + ttl, now + 7 * 24 * 3600 * 1000),
    typeCode: code,
  };
  const direction = dsDirection(item);
  if (direction !== null) out.direction = direction;
  return out;
}

function mapDriveSmarterScout(item, now) {
  if (!item || typeof item !== "object") return null;
  if (Number(item.type) !== 600) return null;
  if (item.id === undefined || item.id === null || String(item.id).trim() === "") return null;
  const lat = Number(item.lat);
  const lon = Number(item.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const observedAt = dsObservedAt(item);
  const ttl = DRIVESMARTER_TTL_MS.police;
  if (now - observedAt > ttl) return null;
  const rawId = String(item.id).trim();
  const out = {
    id: "scout:" + rawId,
    sourceAlertId: "scout:" + rawId,
    type: "police",
    subtype: null,
    lat: Math.round(lat * 1e6) / 1e6,
    lon: Math.round(lon * 1e6) / 1e6,
    confidence: dsConfidence(item),
    confirmations: dsConfirmations(item, ["thu", "rep"]),
    observedAt,
    expiresAt: Math.min(observedAt + ttl, now + 7 * 24 * 3600 * 1000),
    typeCode: 600,
  };
  const direction = dsDirection(item);
  if (direction !== null) out.direction = direction;
  return out;
}

function mapDriveSmarterDefender(item, now) {
  if (!item || typeof item !== "object") return [];
  const code = Number(item.type);
  const def = Object.prototype.hasOwnProperty.call(DRIVESMARTER_DEFENDER_TYPES, code)
    ? DRIVESMARTER_DEFENDER_TYPES[code]
    : null;
  if (!def) return [];
  if (item.id === undefined || item.id === null || String(item.id).trim() === "") return [];
  const chain = Array.isArray(item.chain) ? item.chain : [];
  if (!chain.length) return [];
  const rawId = String(item.id).trim();

  let speedKph = null;
  for (const c of chain) {
    if (!c || typeof c !== "object") continue;
    if (c.spd === undefined || c.spd === null || c.spd === "") continue;
    const n = Number(c.spd);
    if (Number.isFinite(n) && n > 0) { speedKph = n; break; }
  }
  const speedLimitMph = speedKph !== null ? Math.round(speedKph / 1.609344) : null;

  const out = [];
  const seenIdx = new Set();
  for (let i = 0; i < chain.length; i++) {
    const c = chain[i];
    if (!c || typeof c !== "object") continue;
    const lat = Number(c.lat);
    const lon = Number(c.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    if (Math.abs(lat) < 0.0001 && Math.abs(lon) < 0.0001) continue;
    const idxNum = Number(c.idx);
    let idx = Number.isFinite(idxNum) && idxNum >= 0 ? Math.floor(idxNum) : i;
    while (seenIdx.has(idx)) idx = 10000 + i;
    seenIdx.add(idx);
    const mdtRaw = c.mdt !== undefined && c.mdt !== null && c.mdt !== "" ? c.mdt : item.mdt;
    const mdt = Number(mdtRaw);
    const observedAt = Number.isFinite(mdt) && mdt > 0 ? (mdt < 100000000000 ? mdt * 1000 : mdt) : now;
    const subRaw = Number(c.subtype);
    const role = Object.prototype.hasOwnProperty.call(DRIVESMARTER_DEFENDER_SUBTYPES, subRaw)
      ? DRIVESMARTER_DEFENDER_SUBTYPES[subRaw]
      : null;
    const id = "defender:" + rawId + ":" + idx;
    const point = {
      id,
      sourceAlertId: id,
      type: "camera",
      subtype: def.name,
      label: def.label,
      pin: def.pin,
      lat: Math.round(lat * 1e6) / 1e6,
      lon: Math.round(lon * 1e6) / 1e6,
      confidence: null,
      confirmations: 0,
      observedAt,
      typeCode: code,
      database: "defender",
      zoneId: rawId,
      zoneRole: role,
      zoneSize: chain.length,
      speedLimitMph,
    };
    const direction = dsDirection(c);
    if (direction !== null) point.direction = ((direction % 360) + 360) % 360;
    out.push(point);
  }
  return out;
}

function dedupeDriveSmarter(list) {
  const out = [];
  const seenIds = new Set();
  for (const a of list) {
    if (seenIds.has(a.id)) continue;
    const dup = out.some((b) => b.type === a.type && haversineMi(a.lat, a.lon, b.lat, b.lon) * 1609.344 <= 150);
    if (dup) continue;
    seenIds.add(a.id);
    out.push(a);
  }
  return out;
}

function driveSmarterToApi(a) {
  const isCamera = a.type === "camera";
  const out = {
    id: a.id,
    sourceAlertId: a.sourceAlertId,
    kind: a.type,
    type: a.type,
    cls: a.type === "police" ? "POLICE" : a.type === "laser" ? "LASER" : isCamera ? "DEFENDER_" + a.subtype : "RADAR",
    sub: a.subtype,
    subtype: a.subtype,
    lat: a.lat,
    lon: a.lon,
    t: a.observedAt,
    observedAt: a.observedAt,
    thumbs: a.confirmations,
    confidence: a.confidence,
    confirmations: a.confirmations,
    src: "drivesmarter",
  };
  if (isCamera) {
    out.label = a.label || "";
    out.database = "defender";
    out.pin = a.pin || "speed";
    out.zoneId = a.zoneId;
    out.zoneRole = a.zoneRole || null;
    out.zoneSize = a.zoneSize;
    if (a.speedLimitMph != null) out.speedLimitMph = a.speedLimitMph;
  } else {
    out.expiresAt = a.expiresAt;
  }
  if (a.direction !== undefined && a.direction !== null) {
    out.direction = a.direction;
    out.bearing = Math.round(a.direction);
  }
  return out;
}

function resetDriveSmarterAuth() {
  DS_AUTH.fingerprint = "";
  DS_AUTH.token = "";
  DS_AUTH.refreshToken = "";
  DS_AUTH.email = "";
  DS_AUTH.renewPromise = null;
}

async function fetchDriveSmarterAlerts(lat, lon, env) {
  const budget = makeBudget();
  const cfg = driveSmarterConfig(env || {});
  if (!cfg.configured) {
    throw new DriveSmarterError("DriveSmarter is not configured", "drivesmarter_not_configured");
  }
  if (!cfg.enabled) {
    throw new DriveSmarterError("DriveSmarter is disabled", "drivesmarter_disabled");
  }
  dsSyncConfig(cfg);

  const email = (cfg.email || jwtEmail(cfg.envJwt || DS_AUTH.token) || "").toLowerCase();
  const userId = cfg.userId || email;
  const aid = cfg.aid || (email ? md5Hex(email) : "");

  const alertsUrl = new URL(DRIVESMARTER_ALERTS_BASE + "/alerts");
  alertsUrl.searchParams.set("lat", lat.toFixed(6));
  alertsUrl.searchParams.set("lon", lon.toFixed(6));
  alertsUrl.searchParams.set("aid", aid);
  alertsUrl.searchParams.set("get_0_rep", "1");
  alertsUrl.searchParams.set("rad", String(cfg.rad));
  alertsUrl.searchParams.set("deviceName", cfg.deviceName);

  const scoutsUrl = new URL(DRIVESMARTER_ALERTS_BASE + "/scouts");
  scoutsUrl.searchParams.set("user_id", userId);
  scoutsUrl.searchParams.set("app_id", aid);
  scoutsUrl.searchParams.set("lat", lat.toFixed(6));
  scoutsUrl.searchParams.set("lon", lon.toFixed(6));
  scoutsUrl.searchParams.set("rad", String(cfg.rad));
  scoutsUrl.searchParams.set("deviceName", cfg.deviceName);

  const defenderUrl = new URL(DRIVESMARTER_ALERTS_BASE + "/defender");
  defenderUrl.searchParams.set("lat", lat.toFixed(5));
  defenderUrl.searchParams.set("lon", lon.toFixed(5));
  defenderUrl.searchParams.set("rad", String(Math.max(5, cfg.rad)));
  defenderUrl.searchParams.set("deviceName", cfg.deviceName);

  const results = await dsGetMany(
    [alertsUrl.toString(), scoutsUrl.toString(), defenderUrl.toString()],
    cfg,
    budget
  );
  const alertsResult = results[0];
  const scoutsResult = results[1];
  const defenderResult = results[2];
  if (alertsResult.err) throw alertsResult.err;
  if (scoutsResult.err) throw scoutsResult.err;
  if (!alertsResult.res.ok) throw dsResultError(alertsResult);
  if (!scoutsResult.res.ok) throw dsResultError(scoutsResult);

  const liveItems = dsItems(alertsResult.data);
  const scoutItems = dsItems(scoutsResult.data);
  if (!liveItems || !scoutItems) {
    throw new DriveSmarterError("DriveSmarter returned an unexpected response", "upstream");
  }

  const warnings = [];
  let defenderItems = null;
  if (defenderResult.err) {
    warnings.push("Defender database unavailable");
  } else if (defenderResult.res.ok) {
    defenderItems = dsItems(defenderResult.data);
    if (!defenderItems) warnings.push("Defender database returned an unexpected response");
  } else {
    warnings.push("Defender database unavailable (HTTP " + defenderResult.res.status + ")");
  }

  const now = Date.now();
  const mapped = [];
  for (const item of liveItems) {
    const alert = mapDriveSmarterLive(item, now);
    if (alert) mapped.push(alert);
  }
  for (const item of scoutItems) {
    const alert = mapDriveSmarterScout(item, now);
    if (alert) mapped.push(alert);
  }

  const deduped = dedupeDriveSmarter(mapped).filter((a) => haversineMi(lat, lon, a.lat, a.lon) <= RADIUS_MI + 0.01);
  deduped.sort((a, b) => b.observedAt - a.observedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const liveTrimmed = deduped.slice(0, MAX_ALERTS);

  const defenderMapped = [];
  if (defenderItems) {
    const seen = new Set();
    for (const item of defenderItems) {
      for (const a of mapDriveSmarterDefender(item, now)) {
        if (seen.has(a.id)) continue;
        if (haversineMi(lat, lon, a.lat, a.lon) > RADIUS_MI + 0.01) continue;
        seen.add(a.id);
        defenderMapped.push(a);
      }
    }
  }
  defenderMapped.sort((a, b) =>
    haversineMi(lat, lon, a.lat, a.lon) - haversineMi(lat, lon, b.lat, b.lon) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
  const defenderTrimmed = defenderMapped.slice(0, DRIVESMARTER_DEFENDER_MAX);

  const combined = liveTrimmed.concat(defenderTrimmed);
  const out = {
    alerts: combined.map(driveSmarterToApi),
    total: deduped.length + defenderMapped.length,
    live: liveTrimmed.length,
    defender: defenderTrimmed.length,
    defenderAvailable: Boolean(defenderItems),
    mode: "snapshot",
    source: "drive-smarter",
    sourceLabel: "Drive Smarter community + Defender Database",
    radiusMi: RADIUS_MI,
    center: { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 },
  };
  const dropped = (deduped.length - liveTrimmed.length) + (defenderMapped.length - defenderTrimmed.length);
  if (dropped > 0) out.dropped = dropped;
  if (warnings.length) out.warnings = warnings;
  return out;
}

const KALTRIX_CAMERAS_URL = "https://kaltrix-server.onrender.com/nav/cameras";
const KALTRIX_TIMEOUT_MS = 18000;

async function fetchKaltrixCameras(lat, lon) {
  const budget = makeBudget();
  const body = JSON.stringify({ near: { latitude: lat, longitude: lon } });
  const headers = {
    "content-type": "application/json",
    "accept": "application/json",
    "origin": "https://kaltrix.app",
    "user-agent": "Kaltrix/1.5.5",
  };
  let status = 0;
  let text = "";
  try {
    let raw = null;
    try {
      raw = await rawSocketRetry("POST", "kaltrix-server.onrender.com", "/nav/cameras", headers, body, KALTRIX_TIMEOUT_MS, 2, budget);
    } catch (e) {
      raw = null;
    }
    if (raw) {
      status = raw.status;
      text = decoder.decode(raw.body);
    } else {
      if (!takeSubrequest(budget)) throw new Error("subrequest budget exhausted");
      const res = await fetch(KALTRIX_CAMERAS_URL, {
        method: "POST",
        headers,
        body,
        signal: timeoutSignal(KALTRIX_TIMEOUT_MS),
      });
      status = res.status;
      text = await res.text();
    }
  } catch (e) {
    const aborted = e && (e.name === "AbortError" || e.name === "TimeoutError" || /timeout/i.test(String(e.message || "")));
    const err = new Error(aborted ? "Kaltrix request timed out" : "Kaltrix request failed");
    err.code = aborted ? "timeout" : "upstream";
    throw err;
  }
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (e) {
    data = null;
  }
  if (status < 200 || status >= 300) {
    const err = new Error("Kaltrix HTTP " + status);
    err.code = "upstream";
    throw err;
  }
  const rawCams = data && Array.isArray(data.cameras) ? data.cameras : [];
  const cameras = [];
  const seen = new Set();
  for (const c of rawCams) {
    if (!c || typeof c !== "object") continue;
    const plat = Number(c.latitude != null ? c.latitude : c.lat);
    const plon = Number(c.longitude != null ? c.longitude : c.lng != null ? c.lng : c.lon);
    if (!Number.isFinite(plat) || !Number.isFinite(plon) || Math.abs(plat) > 90 || Math.abs(plon) > 180) continue;
    if (Math.abs(plat) < 1e-6 && Math.abs(plon) < 1e-6) continue;
    if (haversineMi(lat, lon, plat, plon) > RADIUS_MI + 1) continue;
    const kind = String(c.type || "").toLowerCase() === "speed" ? "speed" : "red";
    const key = kind + ":" + plat.toFixed(5) + "," + plon.toFixed(5);
    if (seen.has(key)) continue;
    seen.add(key);
    const out = {
      type: kind,
      latitude: Math.round(plat * 1e6) / 1e6,
      longitude: Math.round(plon * 1e6) / 1e6,
    };
    if (c.speedLimit != null && Number.isFinite(Number(c.speedLimit))) out.speedLimit = Number(c.speedLimit);
    if (typeof c.name === "string" && c.name.trim()) out.name = c.name.trim().slice(0, 120);
    if (typeof c.road === "string" && c.road.trim()) out.road = c.road.trim().slice(0, 120);
    cameras.push(out);
  }
  return {
    cameras,
    total: cameras.length,
    source: "kaltrix",
    mode: "cameras",
    center: { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 },
  };
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  let lat;
  let lon;
  let src;
  if (request.method === "POST") {
    let body;
    try {
      body = await request.json();
    } catch (e) {
      return json({ ok: false, error: "bad_json" }, 400);
    }
    lat = Number(body.lat);
    lon = Number(body.lon);
    src = String(body.src || "");
  } else if (request.method === "GET") {
    lat = Number(url.searchParams.get("lat"));
    lon = Number(url.searchParams.get("lon"));
    src = url.searchParams.get("src") || "";
  } else {
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  if (src !== "wzsabre" && src !== "trafficjson" && src !== "gmaps" && src !== "applemaps" && src !== "leoflights" && src !== "drivesmarter" && src !== "kaltrixcameras") {
    return json({ ok: false, error: "bad_source" }, 400);
  }
  const hasPos = url.searchParams.get("lat") !== null || request.method === "POST";
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (hasPos && lat === 0 && lon === 0)) {
    return json({ ok: false, error: "bad_position" }, 400);
  }

  const started = Date.now();
  try {
    const data = src === "gmaps" ? await fetchGoogleTraffic(lat, lon)
      : src === "applemaps" ? await fetchAppleTraffic(lat, lon)
      : src === "leoflights" ? await fetchFlightAlerts(lat, lon)
      : src === "drivesmarter" ? await fetchDriveSmarterAlerts(lat, lon, env)
      : src === "kaltrixcameras" ? await fetchKaltrixCameras(lat, lon)
      : await fetchWaze(lat, lon, src, env);
    return json({
      ok: true,
      src,
      radiusMi: RADIUS_MI,
      generated: Date.now(),
      tookMs: Date.now() - started,
      ...data,
    });
  } catch (e) {
    const message = String((e && e.message) || e).slice(0, 200);
    const code = e && typeof e.code === "string" ? e.code : "";
    const quota = e instanceof QuotaExceeded || /quota/i.test(message);
    const known = code === "drivesmarter_not_configured" || code === "drivesmarter_disabled"
      || code === "drivesmarter_auth" || code === "timeout";
    const error = known ? code : quota ? "quota" : "upstream";
    const status = quota ? 429 : code === "drivesmarter_not_configured" || code === "drivesmarter_disabled" ? 503 : 502;
    return json({
      ok: false,
      src,
      error,
      message,
      tookMs: Date.now() - started,
    }, status);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, time: Date.now() });
    }
    if (url.pathname === "/v1/ingest" || url.pathname === "/v1/live") {
      return handleV1(request, env);
    }
    if (request.method === "POST") return handleApi(request, env);
    if (request.method === "GET") {
      if (url.searchParams.has("lat") && url.searchParams.has("lon")) {
        return handleApi(request, env);
      }
      return json({ ok: true });
    }
    return json({ ok: false, error: "method_not_allowed" }, 405);
  },
};

export {
  WazeClient,
  parseAlerts,
  parseMessage,
  boxesAround,
  fMsg,
  fVar,
  fBytes,
  protoLine,
  fetchGoogleTraffic,
  fetchAppleTraffic,
  fetchFlightAlerts,
  fetchDriveSmarterAlerts,
  resetDriveSmarterAuth,
  md5Hex,
  googleTrafficTiles,
  decodeTrafficTilePng,
  trafficColorClass,
};
