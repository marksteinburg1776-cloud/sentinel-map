/* Sentinel Map — live backend (Cloudflare Worker, free plan).

   The map page is static (GitHub Pages). This worker is the only server-side
   piece: every time a visitor's page asks (every 30 s while it is open), it
   queries Waze RT for the 5 miles around that visitor's position using ONLY
   the source the visitor picked in settings:

     wzsabre      five shrinking viewports around the spot (denser catch)
     trafficjson  one viewport around the spot (the Traffic.json recipe)

   Nothing is scheduled or pre-fetched for cities. No visitor = no requests.

   Deploy: Cloudflare dashboard -> Workers & Pages -> Create -> paste this
   file -> Deploy. Optional Variables: WAZE_USER / WAZE_PASS (an anonymous
   Waze account; otherwise the worker registers one and caches it).

   API
     POST /            body {"lat":30.45,"lon":-91.19,"src":"wzsabre"}
     GET  /?lat=&lon=&src=
     GET  /health
*/

const APP_VERSION = "5.17.1.0";
const PROTOCOL_VERSION = 234;
const HOST = "rt-xlb-am.waze.com";
const RADIUS_MI = 5;
const MAX_ALERTS = 150;
const UPSTREAM_TIMEOUT_MS = 30000;
const QUERY_DELAY_MS = 350;
const MAX_AGE_MS = {
  police: 3 * 3600 * 1000,
  camera: 3 * 3600 * 1000,
  traffic: 48 * 3600 * 1000,
};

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

/* ------------------------------------------------------------- errors --- */

class WazeError extends Error {}
class QuotaExceeded extends WazeError {}
class SessionExpired extends Error {}
class AccountRejected extends Error {}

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

/* ----------------------------------------------------------- protobuf --- */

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

/** Generic wire decoder -> Map<fieldNo, Array<[wireType, value]>> */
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

function parseAlerts(batch) {
  const alerts = [];
  const removed = [];
  const now = Date.now();
  for (const el of msgValues(batch, 1001)) {
    const old = pStr(el, 2001);
    if (old.startsWith("RmAlert,")) {
      removed.push(old.slice(8).trim());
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
    const atype = ALERT_TYPES[typeCode] || "UNKNOWN_" + typeCode;
    const subtype = ALERT_SUBTYPES[pInt(info, 2)] || "";
    const rep = msgValue(rt, 3) || new Map();
    const addr = msgValue(rep, 8) || new Map();
    const reportS = pInt(rep, 4);
    alerts.push({
      uuid: pStr(rt, 6),
      alertId: pInt(rt, 1),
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
    });
  }
  return { alerts, removed };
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
  if (kind === "camera") out.cam = a.subtype.includes("MOBILE") ? "speed" : "mobile";
  return out;
}

/* --------------------------------------------------------- Waze client --- */

class WazeClient {
  constructor(credentials = null, device = null) {
    this.credentials = credentials;
    this.device = device || DEVICES[Math.floor(Math.random() * DEVICES.length)];
    this.sessionId = 0;
    this.secret = "";
    this.seq = 1;
    this.cookies = new Map();
  }

  nextSeq() {
    return String(this.seq++);
  }

  async post(path, body, headers) {
    const h = Object.assign({}, headers);
    if (this.cookies.size) {
      h.cookie = Array.from(this.cookies, ([k, v]) => k + "=" + v).join("; ");
    }
    let res;
    try {
      res = await fetch("https://" + HOST + path, {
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
    } catch (e) { /* cookies are best-effort */ }

    const buf = new Uint8Array(await res.arrayBuffer());
    if (!res.ok) {
      if (res.status === 429) throw new QuotaExceeded("HTTP 429");
      if (res.status >= 400 && res.status < 500) throw new SessionExpired("HTTP " + res.status);
      const tail = decoder.decode(buf.subarray(0, 120));
      throw new WazeError("HTTP " + res.status + ": " + tail);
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
    const ci = concat(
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
    return protoLine(fMsg(2184, ci));
  }

  async register(lat, lon) {
    const body = this.clientInfoLine(lat, lon) + "\n" + protoLine(fMsg(2219, new Uint8Array(0)));
    const headers = {
      "User-Agent": APP_VERSION,
      "x-waze-network-version": "3",
      "sequence-number": this.nextSeq(),
    };
    const raw = await this.post("/rtserver/distrib/static", body, headers);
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

  async login(lat, lon) {
    if (!this.credentials) throw new WazeError("login before register");
    this.cookies.clear();
    const cred = concat(fBytes(1, this.credentials.username), fBytes(2, this.credentials.password));
    const body =
      this.clientInfoLine(lat, lon) + "\n" +
      protoLine(fMsg(2744, concat(fMsg(1, cred), fVar(3, 0)))) + "\n" +
      protoLine(fMsg(2108, new Uint8Array(0)));
    const headers = {
      "User-Agent": "waze/" + APP_VERSION,
      "cache-control": "no-cache",
      "sequence-number": this.nextSeq(),
      "x-waze-network-version": "3",
      "x-waze-wait-timeout": "8500",
    };
    let raw;
    try {
      raw = await this.post("/rtserver/distrib/login", body, headers);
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
        return;
      }
      const failure = msgValue(resp, 2);
      if (failure && failure.size) throw new AccountRejected("login error type " + pInt(failure, 2));
    }
    throw new AccountRejected("login: no LoginSuccess (" + raw.length + "B)");
  }

  async command(payload, retry = true) {
    if (!this.sessionId) throw new SessionExpired("command before login");
    const uid = toBase64(
      concat(fVar(1, this.sessionId), fBytes(2, this.secret), fVar(3, PROTOCOL_VERSION)),
    );
    const headers = {
      "User-Agent": APP_VERSION,
      "cache-control": "no-cache",
      "sequence-number": this.nextSeq(),
      "x-waze-network-version": "3",
      "x-waze-wait-timeout": "10500",
      uid,
    };
    let raw;
    try {
      raw = await this.post("/rtserver/distrib/command", payload, headers);
    } catch (e) {
      // A brand-new session often draws a transient 5xx; retry once.
      if (retry && e instanceof WazeError && /HTTP 50|HTTP 429/.test(e.message)) {
        await sleep(1200);
        return this.command(payload, false);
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
        return this.command(payload, false);
      }
      if (low.includes("relogin") || low.includes("unknown userid") || low.includes("secretkey missing")) {
        this.sessionId = 0;
        throw new SessionExpired(err);
      }
      throw new WazeError("command: " + err);
    }
    return batch;
  }

  queryBox(lonMin, latMin, lonMax, latMax) {
    return this.command(mapDisplayed([lonMin, latMin, lonMax, latMax]));
  }

  handshake(lat, lon) {
    const body = [
      "SeeMe,1,2,T,T,T,1,-1,1,7",
      "SetMood,1",
      "Location," + lon.toFixed(6) + "," + lat.toFixed(6),
      mapDisplayed([lon - 0.02, lat - 0.02, lon + 0.02, lat + 0.02]),
    ].join("\n");
    return this.command(body);
  }
}

/* ------------------------------------------------- anonymous credentials --- */

const CREDS_KEY = "https://sentinel-map.internal/waze-account-v2";
const CREDS_TTL_S = 30 * 24 * 3600;
let memCreds = null; // per-isolate fast path; the Cache API is the durable copy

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
  } catch (e) { /* fall through to registration */ }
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
  } catch (e) { /* in-memory only for this isolate */ }
}

async function forgetCreds(env) {
  if (env && env.WAZE_USER && env.WAZE_PASS) return;
  memCreds = null;
  try {
    if (typeof caches !== "undefined" && caches.default) await caches.default.delete(new Request(CREDS_KEY));
  } catch (e) { /* ignore */ }
}

/* ------------------------------------------------------------- fetching --- */

const HISTORY_MS = 90000; // Waze RT sessions idle out after ~100 s
let session = null; // { client, lastUsed, busy }

function acquireClient() {
  const now = Date.now();
  if (!session || now - session.lastUsed > HISTORY_MS) {
    session = { client: new WazeClient(null), lastUsed: now, busy: true };
    return { client: session.client, pooled: true, isNew: true };
  }
  if (!session.busy) {
    session.busy = true;
    const isNew = !session.client.sessionId;
    return { client: session.client, pooled: true, isNew };
  }
  // Another request is using the warm session; use a one-off client.
  return { client: new WazeClient(null), pooled: false, isNew: true };
}

function releaseClient(lease, ok) {
  if (!lease.pooled || !session || session.client !== lease.client) return;
  if (ok) {
    session.busy = false;
    session.lastUsed = Date.now();
  } else {
    session = null;
  }
}

async function loginOrRegister(client, lat, lon, env) {
  const fixed = !!(env && env.WAZE_USER && env.WAZE_PASS);
  const creds = await loadCreds(env);
  if (creds) client.credentials = creds;
  if (!client.credentials) {
    await client.register(lat, lon);
    await saveCreds(client.credentials, env);
  }
  try {
    await client.login(lat, lon);
    return;
  } catch (e) {
    if (!(e instanceof AccountRejected || e instanceof SessionExpired) || fixed) throw e;
  }
  // Cached anonymous account was rejected: register a fresh one once.
  await forgetCreds(env);
  client.credentials = null;
  client.sessionId = 0;
  await client.register(lat, lon);
  await saveCreds(client.credentials, env);
  await client.login(lat, lon);
}

async function startSession(client, lat, lon, env) {
  await loginOrRegister(client, lat, lon, env);
  try {
    await client.handshake(lat, lon);
  } catch (e) {
    if (!(e instanceof SessionExpired || e instanceof AccountRejected || e instanceof WazeError)) throw e;
    if (/quota/i.test(String(e.message))) throw new QuotaExceeded(e.message);
    client.sessionId = 0;
    await client.login(lat, lon);
    await client.handshake(lat, lon);
  }
}

async function queryWithRelogin(client, box, lat, lon, env) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await client.queryBox(box[0], box[1], box[2], box[3]);
    } catch (e) {
      if (e instanceof SessionExpired && attempt < 2) {
        await startSession(client, lat, lon, env);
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
  const halfLat = RADIUS_MI / 69.0;
  const halfLon = halfLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  let box = [lon - halfLon, lat - halfLat, lon + halfLon, lat + halfLat];
  const count = src === "wzsabre" ? 5 : 1;
  const boxes = [box];
  for (let i = 1; i < count; i++) {
    box = shrinkBox(box, 0.5);
    boxes.push(box);
  }
  return boxes;
}

async function fetchWaze(lat, lon, src, env) {
  const lease = acquireClient();
  const client = lease.client;
  let ok = false;

  try {
    if (lease.isNew || !client.sessionId) {
      await startSession(client, lat, lon, env);
    }

    const boxes = boxesAround(lat, lon, src);
    const found = new Map();
    const failures = [];
    let queries = 0;

    for (let i = 0; i < boxes.length; i++) {
      if (i > 0) await sleep(QUERY_DELAY_MS);
      let batch = null;
      try {
        batch = await queryWithRelogin(client, boxes[i], lat, lon, env);
        queries++;
      } catch (e) {
        if (e instanceof QuotaExceeded) throw e;
        failures.push(e && e.message ? e.message : String(e));
        continue;
      }
      if (!batch) continue;
      const parsed = parseAlerts(batch);
      for (const alert of parsed.alerts) {
        if (!alert.uuid) {
          alert.uuid = alert.type + ":" + alert.lat.toFixed(6) + "," + alert.lon.toFixed(6);
        }
        found.set(alert.uuid, alert);
      }
    }

    if (!queries && found.size === 0) {
      throw new WazeError(failures[0] || "all viewport queries failed");
    }

    const now = Date.now();
    const alerts = [];
    const seenSpots = new Set();
    for (const raw of found.values()) {
      const a = toApiAlert(raw, src);
      if (!(a.kind === "police" || a.kind === "traffic" || a.kind === "camera")) continue;
      // Keep ONLY alerts inside 5 straight-line miles of the requested point.
      if (haversineMi(lat, lon, a.lat, a.lon) > RADIUS_MI + 0.01) continue;
      // Drop stale reports the viewport may still carry.
      const maxAge = MAX_AGE_MS[a.kind] || MAX_AGE_MS.traffic;
      if (now - (a.t || now) > maxAge) continue;
      // Waze often carries the same pothole / hazard twice a few metres apart.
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

/* --------------------------------------------------------------- routes --- */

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

  if (src !== "wzsabre" && src !== "trafficjson") {
    return json({ ok: false, error: "bad_source", detail: "src must be wzsabre or trafficjson" }, 400);
  }
  const hasPos = url.searchParams.get("lat") !== null || request.method === "POST";
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (hasPos && lat === 0 && lon === 0)) {
    return json({ ok: false, error: "bad_position" }, 400);
  }

  const started = Date.now();
  try {
    const data = await fetchWaze(lat, lon, src, env);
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
    const quota = e instanceof QuotaExceeded || /quota/i.test(message);
    return json({
      ok: false,
      src,
      error: quota ? "quota" : "upstream",
      message,
      tookMs: Date.now() - started,
    }, quota ? 429 : 502);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "sentinel-map", radiusMi: RADIUS_MI, time: Date.now() });
    }
    if (request.method === "POST") return handleApi(request, env);
    if (request.method === "GET") {
      if (url.searchParams.has("lat") && url.searchParams.has("lon")) {
        return handleApi(request, env);
      }
      return json({
        ok: true,
        service: "sentinel-map",
        what: "POST {lat, lon, src: 'wzsabre' | 'trafficjson'} for live alerts within 5 miles",
        radiusMi: RADIUS_MI,
      });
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
};
