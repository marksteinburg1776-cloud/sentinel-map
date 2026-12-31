(function () {
  "use strict";

  const URL_PARAMS = new URLSearchParams(location.search);
  const CAMS_URL = "data/cameras-us.json";
  const WORKER_URL = String(
    URL_PARAMS.get("worker") ||
    (window.SENTINEL_CONFIG && window.SENTINEL_CONFIG.workerUrl) ||
    ""
  ).replace(/\/+$/, "");
  const V1_MQTT_URLS = ((window.SENTINEL_CONFIG && window.SENTINEL_CONFIG.v1MqttUrls) || [])
    .map((u) => String(u || "").trim())
    .filter(Boolean);
  const V1_MQTT_TOPIC = String((window.SENTINEL_CONFIG && window.SENTINEL_CONFIG.v1MqttTopic) || "");
  const V1_STALE_MS = 9000;
  const V1_RETAINED_GRACE_MS = 4500;
  const V1_LOCKOUT_TOPIC = V1_MQTT_TOPIC ? V1_MQTT_TOPIC + "/lockouts" : "";
  const V1_POS_TOPIC = V1_MQTT_TOPIC ? V1_MQTT_TOPIC + "/pos" : "";
  const V1_CMD_TOPIC = V1_MQTT_TOPIC ? V1_MQTT_TOPIC + "/cmd" : "";
  const LOCKOUT_STORE = "lockouts.v1";
  const LOCKOUT_FREQ_MHZ = 8;
  const LOCKOUT_RADIUS_M = 150;
  const LOCKOUT_LEAVE_M = 210;
  const LOCKOUT_VISITS = 3;
  const LOCKOUT_MAX = 300;
  const LOCKOUT_POS_PUBLISH_MS = 2500;
  const MI = 1609.344;
  const FETCH_RADIUS_MI = 5;
  const POLICE_ALERT_MI = 3;
  const OTHER_ALERT_MI = 1.5;
  const FLIGHT_ALERT_MI = 10;
  const REFRESH_MS = 30000;
  const FLIGHT_REFRESH_MS = 60000;
  const STORE = "sentinel.v1.";
  const SOURCES = ["trafficjson", "wzsabre"];
  const SOURCE_DEFAULT = "wzsabre";
  const GATE_CODE = "5530";
  const KALTRIX_WS_URL = String(
    URL_PARAMS.get("kxws") ||
    (window.SENTINEL_CONFIG && window.SENTINEL_CONFIG.kaltrixWsUrl) ||
    "wss://kaltrix-server.onrender.com/ws"
  );
  const KALTRIX_PING_MS = 20000;
  const KALTRIX_RECONNECT_MS = 2000;
  const KALTRIX_RECONNECT_MAX_MS = 15000;
  const KALTRIX_RADAR_TTL_MS = 720000;
  const KALTRIX_LASER_TTL_MS = 270000;

  const TYPE_LABEL = {
    POLICE_VISIBLE: "Police visible",
    POLICE_HIDING: "Police hiding",
    POLICE_WITH_MOBILE_CAMERA: "Speed trap · mobile camera",
    ACCIDENT_MINOR: "Minor accident",
    ACCIDENT_MAJOR: "Major accident",
    JAM_MODERATE_TRAFFIC: "Moderate traffic",
    JAM_HEAVY_TRAFFIC: "Heavy traffic",
    JAM_STAND_STILL_TRAFFIC: "Standstill traffic",
    JAM_LIGHT_TRAFFIC: "Light traffic",
    HAZARD_ON_ROAD: "Hazard in road",
    HAZARD_ON_SHOULDER: "Hazard on shoulder",
    HAZARD_ON_ROAD_OBJECT: "Object in road",
    HAZARD_ON_ROAD_POT_HOLE: "Pothole",
    HAZARD_ON_ROAD_LANE_CLOSED: "Lane closed",
    HAZARD_ON_ROAD_OIL: "Oil in road",
    HAZARD_ON_ROAD_ICE: "Ice on road",
    HAZARD_ON_ROAD_CONSTRUCTION: "Construction",
    HAZARD_ON_ROAD_CAR_STOPPED: "Car stopped in road",
    HAZARD_ON_ROAD_TRAFFIC_LIGHT_FAULT: "Traffic light fault",
    HAZARD_ON_ROAD_EMERGENCY_VEHICLE: "Emergency vehicle",
    HAZARD_ON_SHOULDER_CAR_STOPPED: "Car stopped on shoulder",
    HAZARD_ON_SHOULDER_ANIMALS: "Animals on shoulder",
    HAZARD_ON_SHOULDER_MISSING_SIGN: "Missing sign",
    HAZARD_WEATHER: "Weather hazard",
    ROAD_CLOSED_HAZARD: "Road closed",
    ROAD_CLOSED_CONSTRUCTION: "Road closed · construction",
    ROAD_CLOSED_EVENT: "Road closed · event",
    TURN_CLOSED_EVENT: "Turn closed",
    DEFAULT_CAMERA: "Camera",
    CRASH_PRONE_SHORT: "Crash-prone area",
    BAD_WEATHER_SLIPPERY_ROAD: "Slippery road",
    PERMANENT_HAZARD_SPEED_BUMP: "Speed bump",
    PERMANENT_HAZARD_SCHOOL_ZONE: "School zone",
    APPLE_ACCIDENT: "Accident",
    APPLE_HAZARD: "Hazard",
    APPLE_CONSTRUCTION: "Construction",
    APPLE_LANE_CLOSURE: "Lane closure",
    APPLE_ROAD_CLOSURE: "Road closure",
    APPLE_AREA_INCIDENT: "Area incident",
    APPLE_OTHER: "Traffic incident",
    KALTRIX_PATROL: "Police patrol",
  };

  const SRC_LABEL = {
    trafficjson: "wzTesla",
    wzsabre: "wzSabre",
    drivesmarter: "DriveSmarter",
    gmaps: "gMaps",
    applemaps: "Apple Maps",
    leoflights: "LEO flights",
    excam: "ExCam",
    kaltrix: "Kaltrix",
  };

  const DS_BAND_LABEL = {
    X_BAND: "X band",
    KU_BAND: "Ku band",
    K_BAND: "K band",
    KA_BAND: "Ka band",
    POP: "POP",
    LASER: "Laser",
    STRELKA: "Strelka",
    MULTA_CD: "Multa CD",
    MULTA_CT: "Multa CT",
    GATSO: "Gatso",
    GATSO_RT4: "Gatso RT4",
    MESTA_210C: "Mesta 210C",
    MESTA_FUSION: "Mesta Fusion",
    DAHUA: "Dahua",
    ACUSENSUS: "Acusensus",
    HALO2: "Halo 2",
  };

  const DEFENDER_LABEL = {
    RED_LIGHT_CAMERA: "Red-light camera",
    SPEED_CAMERA: "Speed camera",
    AIR_PATROL: "Air patrol",
    AVERAGE_SPEED_CAMERA: "Average speed camera",
    RED_LIGHT_SPEED_CAMERA: "Red-light + speed camera",
    HOV_LANE_CAMERA: "HOV lane camera",
    SPEED_TRAP: "Speed trap",
  };

  const $ = (id) => document.getElementById(id);

  let savedSrc = null;
  try { savedSrc = localStorage.getItem(STORE + "src"); } catch (e) {  }
  // One-time migration: wzSabre is now the standard source, even for
  // browsers that previously stored the old wzTesla default. A later manual
  // choice in Settings still sticks because the marker is only written once.
  let srcDefaultMark = "";
  try { srcDefaultMark = localStorage.getItem(STORE + "src.default") || ""; } catch (e) {  }
  if (srcDefaultMark !== SOURCE_DEFAULT) {
    savedSrc = SOURCE_DEFAULT;
    try {
      localStorage.setItem(STORE + "src", SOURCE_DEFAULT);
      localStorage.setItem(STORE + "src.default", SOURCE_DEFAULT);
    } catch (e) {  }
  }
  if (savedSrc === "kaltrix") {
    savedSrc = SOURCE_DEFAULT;
    try { localStorage.setItem(STORE + "src", SOURCE_DEFAULT); } catch (e) {  }
  }
  const savedRadius = Number(localStorage.getItem(STORE + "radius") || FETCH_RADIUS_MI);
  const S = {
    feed: null,
    feedAt: 0,
    fetchError: null,
    errorCode: null,
    fetching: false,
    lastFetchStart: 0,
    lastFetchCenter: null,

    gmaps: { data: null, at: 0, error: null, fetching: false, center: null, retryTimer: null, retryDelay: 0 },
    apple: { data: null, at: 0, error: null, fetching: false, center: null, retryTimer: null, retryDelay: 0 },
    ds: { data: null, at: 0, error: null, fetching: false, center: null, retryTimer: null, retryDelay: 0 },

    v1: { data: null, at: 0, error: null, lastRaw: "", mqtt: null, mqttAt: 0, mqttLive: null, mqttLiveAt: 0, lastView: "", httpUnsupported: false },
    flights: { data: null, at: 0, error: null, fetching: false, center: null, lastAttempt: 0, retryTimer: null, retryDelay: 0 },
    kx: {
      ws: null, connected: false, connecting: false, error: null,
      lastMsgAt: 0, lastOpenAt: 0, at: 0, sig: "",
      center: null, radiusMeters: 0,
      items: [], clusters: [], corridors: [], aerial: [], hazards: [],
      reconnectTimer: null, pingTimer: null, retryDelay: 0,
      cams: [], camsAt: 0, camsFetching: false, camsUnavailable: false, camsError: null, camsCenter: null,
    },
    cams: null,
    camsAt: 0,
    camsError: false,
    pos: null,
    follow: true,
    source: SOURCES.includes(savedSrc) ? savedSrc : SOURCE_DEFAULT,
    radiusMi: savedRadius === 3 ? 3 : FETCH_RADIUS_MI,
    night: localStorage.getItem(STORE + "night") !== "day",
    layers: {
      police: localStorage.getItem(STORE + "l.police") !== "0",
      traffic: localStorage.getItem(STORE + "l.traffic") !== "0",
      speed: localStorage.getItem(STORE + "l.speed") !== "0",
      red: localStorage.getItem(STORE + "l.red") !== "0",
      ds: localStorage.getItem(STORE + "l.ds") !== "0",
      v1: localStorage.getItem(STORE + "l.v1") !== "0",
    },
    sound: localStorage.getItem(STORE + "sound") !== "0" && localStorage.getItem(STORE + "sound") !== "false",
    voice: localStorage.getItem(STORE + "voice") !== "0" && localStorage.getItem(STORE + "voice") !== "false",
    demo: null,
    demoAngle: 0,
  };

  let map, youMarker, radiusCircle, alertLayer, cameraLayer, trafficLayer;
  let alertMarkers = [];
  let gmapsController = null;
  let gmapsRequest = 0;
  let appleController = null;
  let appleRequest = 0;
  let dsController = null;
  let dsRequest = 0;
  let flightsController = null;
  let flightsRequest = 0;
  let gpsWatchId = null;
  let started = false;
  let pillEls = new Map();
  let lastPills = new Set();
  let alertedPolice = new Set();
  let alertedFlights = new Set();
  let alertedTraffic = new Set();
  let alertedEnforcement = new Set();
  let alertedKaltrix = new Set();
  let v1KaActive = new Set();
  const v1KaSpokenAt = new Map();
  let audioCtx = null;
  let activeController = null;
  let activeRequest = 0;
  let fetchDebounce = null;
  let feedRetryTimer = null;
  let feedRetryDelay = 0;
  let moveTimer = null;
  let v1Timer = null;
  let v1InFlight = false;
  S.local = { on: localStorage.getItem(STORE + "local") === "1", code: localStorage.getItem(STORE + "local.code") || "" };

  const hav = (a, b, c, d) => {
    const R = 6371.0088;
    const p1 = (a * Math.PI) / 180;
    const p2 = (c * Math.PI) / 180;
    const dp = p2 - p1;
    const dl = ((d - b) * Math.PI) / 180;
    const x = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
  };

  const bearingTo = (lat1, lon1, lat2, lon2) => {
    const p1 = (lat1 * Math.PI) / 180;
    const p2 = (lat2 * Math.PI) / 180;
    const dl = ((lon2 - lon1) * Math.PI) / 180;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  };

  function ageText(ms) {
    if (!ms) return "just now";
    const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (sec < 60) return "just now";
    const min = Math.round(sec / 60);
    if (min < 60) return min + " min ago";
    const hr = Math.round(min / 60);
    if (hr < 24) return hr + " hr ago";
    const d = Math.round(hr / 24);
    return d + " d ago";
  }

  const bandLabel = (a) => (a.sub ? DS_BAND_LABEL[a.sub] || String(a.sub) : "");
  const notExpired = (a) => !(a && a.expiresAt && a.expiresAt <= Date.now());

  const titleFor = (a) => {
    if (a.kind === "flight") {
      const name = a.tail || a.callsign || (a.hex ? String(a.hex).toUpperCase() : "");
      return "Suspicious aircraft" + (name ? " · " + name : "");
    }
    if (a.kind === "police") return TYPE_LABEL[a.sub] || "Police reported";
    if (a.kind === "radar") return "Radar alert" + (a.sub ? " - " + bandLabel(a) : "");
    if (a.kind === "laser") return "Laser alert";
    if (a.kind === "camera") {
      if (a.database === "defender") return DEFENDER_LABEL[a.sub] || a.label || "Defender camera";
      return "Mobile camera";
    }
    return TYPE_LABEL[a.sub] || (a.cls === "ROAD_CLOSED" ? "Road closed" : "Traffic incident");
  };

  function toast(msg, ms = 3200) {
    const el = $("toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.hidden = true; }, ms);
  }

  function store(k, v) {
    try { localStorage.setItem(STORE + k, String(v)); } catch (e) {  }
  }

  const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services";
  const TILES = {
    night: {
      base: ESRI + "/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      ref: ESRI + "/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
    },
    day: {
      base: ESRI + "/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      ref: ESRI + "/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
    },
  };
  let baseLayer, labelLayer;

  function setBaseLayer() {
    if (baseLayer) map.removeLayer(baseLayer);
    if (labelLayer) map.removeLayer(labelLayer);
    const set = S.night ? TILES.night : TILES.day;
    baseLayer = L.tileLayer(set.base, {
      maxZoom: 19,
      maxNativeZoom: 16,
      attribution: "",
    }).addTo(map);
    labelLayer = L.tileLayer(set.ref, {
      maxZoom: 19,
      maxNativeZoom: 16,
      opacity: 0.95,
      pane: "labels",
    }).addTo(map);
    baseLayer.bringToBack();
    document.body.classList.toggle("day", !S.night);
  }

  function initMap() {
    map = L.map("map", {
      zoomControl: false,
      attributionControl: false,
      preferCanvas: true,
      worldCopyJump: true,
      minZoom: 4,
      maxZoom: 19,
    });

    map.createPane("labels");
    map.getPane("labels").style.zIndex = 250;
    map.createPane("traffic");
    map.getPane("traffic").style.zIndex = 400;
    map.createPane("cams");
    map.getPane("cams").style.zIndex = 410;
    map.createPane("alerts");
    map.getPane("alerts").style.zIndex = 620;
    map.createPane("pos");
    map.getPane("pos").style.zIndex = 650;

    setBaseLayer();

    trafficLayer = L.layerGroup().addTo(map);
    alertLayer = L.layerGroup().addTo(map);
    cameraLayer = L.layerGroup().addTo(map);

    const url = URL_PARAMS;
    const saved = JSON.parse(localStorage.getItem(STORE + "pos") || "null");
    const lat = Number(url.get("lat") || (saved && saved.lat) || 32.5093);
    const lon = Number(url.get("lon") || (saved && saved.lon) || -92.1193);
    map.setView([lat, lon], saved || url.get("lat") ? 14 : 12);

    const urlSrc = url.get("src");
    if (SOURCES.includes(urlSrc)) {
      S.source = urlSrc;
      store("src", urlSrc);
    }
    if (saved && !url.get("lat")) {
      S.pos = { lat: saved.lat, lon: saved.lon, acc: saved.acc || null, src: "saved" };
    }
    if (url.get("lat") && url.get("lon")) {
      S.pos = { lat: Number(url.get("lat")), lon: Number(url.get("lon")), acc: null, src: "url" };
    }

    map.on("moveend zoomend", () => {
      scheduleCameraRefresh();
      scheduleAlertRefresh();
    });
    map.on("dragstart", () => { S.follow = false; });

    const youIcon = L.divIcon({ className: "", html: '<div class="you"></div>', iconSize: [24, 24], iconAnchor: [12, 12] });
    youMarker = L.marker([lat, lon], { icon: youIcon, draggable: true, pane: "pos", zIndexOffset: 1000 });
    youMarker.on("dragend", () => {
      const p = youMarker.getLatLng();
      setPosition(p.lat, p.lng, null, "manual");
      S.follow = false;
    });
    if (S.pos) youMarker.addTo(map);

    radiusCircle = L.circle([lat, lon], {
      radius: S.radiusMi * MI,
      color: "#38bdf8",
      weight: 1.4,
      opacity: 0.6,
      fillColor: "#38bdf8",
      fillOpacity: 0.045,
      dashArray: "6 8",
      interactive: false,
    });
    if (S.pos) radiusCircle.addTo(map);

    setBaseLayerTheme();
  }

  function setBaseLayerTheme() {
    document.body.classList.toggle("day", !S.night);
    $("btnNight").classList.toggle("on", !S.night);
  }

  function setPosition(lat, lon, accuracy, source) {
    S.pos = { lat, lon, acc: accuracy, src: source };
    store("pos", JSON.stringify({ lat, lon, acc: accuracy }));
    if (!youMarker) return;
    youMarker.setLatLng([lat, lon]);
    if (!map.hasLayer(youMarker)) youMarker.addTo(map);
    radiusCircle.setLatLng([lat, lon]);
    radiusCircle.setRadius(S.radiusMi * MI);
    if (!map.hasLayer(radiusCircle)) radiusCircle.addTo(map);

    if (S.follow) {
      const cur = map.getCenter();
      if (!cur || hav(cur.lat, cur.lng, lat, lon) > 0.003) {
        map.panTo([lat, lon], { animate: true, duration: 0.5 });
      }
    }

    updateLocationCard();
    updatePills(true);
    updateCounts();
    runCollision();
    lockoutObservePosition(lat, lon);
    lockoutPublishPosition(false);
    loadKaltrix(S.pos);
    schedulePositionFetch(source === "manual");
  }

  function schedulePositionFetch(force) {
    if (!S.pos || !WORKER_URL) {
      updateLive();
      updateCoverageBanner();
      return;
    }
    const moved = S.lastFetchCenter
      ? hav(S.lastFetchCenter.lat, S.lastFetchCenter.lon, S.pos.lat, S.pos.lon) / 1.609344
      : Infinity;
    if (S.fetching) {
      if (force || moved > 2) {
        activeRequest++;
        if (activeController) activeController.abort();
        activeController = null;
        S.fetching = false;
      } else {
        return;
      }
    }
    const now = Date.now();
    if (!force) {
      if (!S.feed && S.lastFetchStart && now - S.lastFetchStart < REFRESH_MS - 2000) return;
      if (S.feedAt && moved < 0.75) return;
      if (S.lastFetchStart && now - S.lastFetchStart < 8000) return;
    }
    clearTimeout(fetchDebounce);
    fetchDebounce = setTimeout(() => {
      fetchDebounce = null;
      loadFeed();
    }, force ? 40 : 300);
  }

  function updateLocationCard() {
    if (!S.pos) {
      $("locTitle").textContent = "Location";
      $("locSub").textContent = "";
      $("locIcon").classList.add("manual");
      return;
    }
    const labels = { gps: "GPS", manual: "Manual", saved: "Saved", url: "URL", demo: "Demo", default: "Default" };
    $("locTitle").textContent = labels[S.pos.src] || "Location";
    const acc = S.pos.acc ? " · ±" + Math.round(S.pos.acc) + " m" : "";
    $("locSub").textContent = S.pos.lat.toFixed(4) + ", " + S.pos.lon.toFixed(4) + acc;
    $("locIcon").classList.toggle("manual", S.pos.src !== "gps");
  }

  function startGPS(silent) {
    if (!navigator.geolocation) {
      if (!silent) toast("No geolocation.");
      if (!S.pos && map) {
        const c = map.getCenter();
        setPosition(c.lat, c.lng, null, "default");
      }
      return;
    }
    if (!silent) toast("Locating…");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        S.follow = true;
        setPosition(p.coords.latitude, p.coords.longitude, p.coords.accuracy, "gps");
        if (!silent) toast("GPS on.");
        if (gpsWatchId === null) {
          gpsWatchId = navigator.geolocation.watchPosition(
            (q) => {
              S.follow = true;
              setPosition(q.coords.latitude, q.coords.longitude, q.coords.accuracy, "gps");
            },
            () => {},
            { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 }
          );
        }
      },
      (err) => {
        const msg = err.code === 1
          ? "Location denied."
          : "Location unavailable.";
        if (S.pos) {
          if (!silent) toast(msg, 5000);
          return;
        }
        toast(msg, 5000);
        const c = map.getCenter();
        setPosition(c.lat, c.lng, null, "default");
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
    );
  }

  function toggleDemo() {
    if (S.demo) {
      clearInterval(S.demo);
      S.demo = null;
      toast("Demo off.");
      return;
    }
    if (!S.pos) {
      const c = map.getCenter();
      setPosition(c.lat, c.lng, null, "demo");
    }
    S.follow = true;
    S.demoAngle = 0;
    toast("Demo on.");
    S.demo = setInterval(() => {
      if (!S.pos) return;
      const r = 2.0 / 69;
      S.demoAngle += 0.012;
      const lat = S.pos.lat + r * Math.cos(S.demoAngle);
      const lon = S.pos.lon + (r / Math.max(0.25, Math.cos((S.pos.lat * Math.PI) / 180))) * Math.sin(S.demoAngle);
      setPosition(lat, lon, null, "demo");
    }, 1000);
  }

  // ------------------------------------------------------- Kaltrix source ---
  function kxTimeMs(v, fallback) {
    if (v == null || v === "") return fallback;
    if (typeof v === "string" && !/^\d+(\.\d+)?$/.test(v.trim())) {
      const p = Date.parse(v);
      return Number.isFinite(p) ? p : fallback;
    }
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
  }

  function kxPoint(p) {
    if (!p) return null;
    let lat, lon;
    if (Array.isArray(p)) {
      lat = Number(p[0]);
      lon = Number(p[1]);
    } else if (typeof p === "object") {
      lat = Number(p.latitude != null ? p.latitude : p.lat);
      lon = Number(p.longitude != null ? p.longitude : p.lng != null ? p.lng : p.lon);
    } else {
      return null;
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    if (Math.abs(lat) < 1e-7 && Math.abs(lon) < 1e-7) return null;
    return { lat, lon };
  }

  function kxPathMid(path) {
    if (!Array.isArray(path) || !path.length) return null;
    return kxPoint(path[Math.floor(path.length / 2)]);
  }

  function kxConfidence(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return null;
    const pct = n <= 1 ? n * 100 : n;
    return Math.round(Math.max(0, Math.min(100, pct)));
  }

  function kxItemFromCluster(c, at, corridor) {
    if (!c || typeof c !== "object") return null;
    const p = corridor ? kxPathMid(c.path) : kxPoint(c.center);
    if (!p) return null;
    const bandRaw = String(c.band || (corridor ? "Laser" : "")).trim();
    const bl = bandRaw.toLowerCase();
    const laser = bl === "laser" || bl === "lidar" || bl === "l" || (!bandRaw && corridor);
    let sub = laser ? "LASER"
      : bl === "ka" ? "KA_BAND"
      : bl === "k" ? "K_BAND"
      : bl === "x" ? "X_BAND"
      : bl ? bl.toUpperCase() + "_BAND" : "KA_BAND";
    const rawKind = String(c.kind || c.sourceKind || "").trim().toLowerCase();
    const police = !laser && (rawKind === "moving" || rawKind === "police" || rawKind === "patrol");
    const kind = police ? "police" : laser ? "laser" : "radar";
    if (police) sub = "KALTRIX_PATROL";
    const now = Date.now();
    const atMs = Number.isFinite(at) && at > 0 ? at : now;
    const lastSeen = kxTimeMs(c.lastSeen != null ? c.lastSeen : c.updatedAt, kxTimeMs(c.firstSeen, atMs));
    const ttl = laser ? KALTRIX_LASER_TTL_MS : KALTRIX_RADAR_TTL_MS;
    const rawId = c.id != null && String(c.id).trim() !== ""
      ? String(c.id).trim()
      : [corridor ? "c" : "k", bandRaw || "x", p.lat.toFixed(4), p.lon.toFixed(4)].join("-");
    const contributors = Array.isArray(c.contributors) ? c.contributors.length : 0;
    const reportCount = Math.round(Number(c.reportCount) || 0);
    const confirmations = Math.max(1, reportCount || contributors || (corridor ? 2 : 1));
    const out = {
      id: "kx:" + (corridor ? "c:" : "k:") + rawId,
      sourceAlertId: rawId,
      kind,
      cls: kind === "police" ? "POLICE" : kind === "laser" ? "LASER" : "RADAR",
      sub,
      subtype: sub,
      lat: p.lat,
      lon: p.lon,
      t: lastSeen,
      observedAt: lastSeen,
      firstSeen: kxTimeMs(c.firstSeen, lastSeen),
      lastSeen,
      expiresAt: lastSeen + ttl,
      thumbs: confirmations,
      confidence: kxConfidence(c.confidence),
      confirmations,
      src: "kaltrix",
      band: bandRaw || (laser ? "Laser" : ""),
    };
    const radius = Number(c.radiusMeters != null ? c.radiusMeters : c.widthMeters);
    if (Number.isFinite(radius) && radius > 0) out.radiusMeters = radius;
    const road = c.road || c.street || c.roadName;
    if (typeof road === "string" && road.trim()) out.street = road.trim();
    const dir = Number(c.heading != null ? c.heading : c.direction);
    if (Number.isFinite(dir)) out.direction = dir;
    return out;
  }

  function kxMapClusters(msg, at) {
    const out = [];
    const seen = new Set();
    for (const c of Array.isArray(msg.clusters) ? msg.clusters : []) {
      const a = kxItemFromCluster(c, at, false);
      if (a && !seen.has(a.id)) { seen.add(a.id); out.push(a); }
    }
    for (const c of Array.isArray(msg.corridors) ? msg.corridors : []) {
      const a = kxItemFromCluster(c, at, true);
      if (a && !seen.has(a.id)) { seen.add(a.id); out.push(a); }
    }
    return out;
  }

  function kaltrixItems() {
    const k = S.kx;
    if (!k || !Array.isArray(k.items)) return [];
    return k.items.filter(notExpired);
  }

  function kxStopPing() {
    if (S.kx.pingTimer) {
      clearInterval(S.kx.pingTimer);
      S.kx.pingTimer = null;
    }
  }

  function kxStartPing() {
    const k = S.kx;
    kxStopPing();
    k.pingTimer = setInterval(() => {
      if (!k.ws || k.ws.readyState !== 1) return;
      if (k.lastMsgAt && Date.now() - k.lastMsgAt > 45000) {
        try { k.ws.close(); } catch (e) {  }
        return;
      }
      try { k.ws.send(JSON.stringify({ type: "ping", at: Date.now() })); } catch (e) {  }
    }, KALTRIX_PING_MS);
  }

  function kxSendSubscribe(force) {
    const k = S.kx;
    if (!k.ws || k.ws.readyState !== 1) return;
    let lat, lon;
    if (S.pos) {
      lat = S.pos.lat; lon = S.pos.lon;
    } else if (map) {
      const c = map.getCenter();
      lat = c.lat; lon = c.lng;
    } else {
      return;
    }
    const radius = Math.round(Math.max(S.radiusMi * MI * 2, 16093));
    const cur = k.center;
    const moved = cur ? hav(cur.latitude, cur.longitude, lat, lon) : Infinity;
    if (!force && k.radiusMeters === radius && moved < 0.3) return;
    k.center = { latitude: lat, longitude: lon };
    k.radiusMeters = radius;
    try {
      k.ws.send(JSON.stringify({
        type: "subscribe",
        viewport: { center: { latitude: lat, longitude: lon }, radiusMeters: radius },
      }));
    } catch (e) {  }
  }

  function kxScheduleReconnect() {
    const k = S.kx;
    if (k.reconnectTimer) return;
    const delay = k.retryDelay || KALTRIX_RECONNECT_MS;
    k.retryDelay = Math.min(KALTRIX_RECONNECT_MAX_MS, Math.round(delay * 1.6));
    k.reconnectTimer = setTimeout(() => {
      k.reconnectTimer = null;
      kxOpen();
    }, delay);
    updateSourceStatus();
  }

  function kxOpen() {
    const k = S.kx;
    if (k.ws && (k.ws.readyState === 0 || k.ws.readyState === 1)) return;
    if (k.reconnectTimer) {
      clearTimeout(k.reconnectTimer);
      k.reconnectTimer = null;
    }
    if (typeof WebSocket === "undefined") {
      k.error = "WebSocket unavailable";
      updateSourceStatus();
      return;
    }
    k.connecting = true;
    k.error = null;
    updateSourceStatus();
    let ws;
    try {
      ws = new WebSocket(KALTRIX_WS_URL);
    } catch (e) {
      k.connecting = false;
      k.error = String((e && e.message) || e || "connect failed");
      kxScheduleReconnect();
      return;
    }
    k.ws = ws;
    ws.onopen = () => {
      if (k.ws !== ws) { try { ws.close(); } catch (e) {  } return; }
      k.connecting = false;
      k.connected = true;
      k.error = null;
      k.lastOpenAt = Date.now();
      k.lastMsgAt = Date.now();
      k.center = null;
      kxSendSubscribe(true);
      kxStartPing();
      updateSourceStatus();
    };
    ws.onmessage = (ev) => {
      if (k.ws !== ws) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (!msg || typeof msg !== "object") return;
      k.lastMsgAt = Date.now();
      k.connected = true;
      k.connecting = false;
      k.error = null;
      k.retryDelay = 0;
      if (msg.type === "pong" || msg.type === "hello") {
        updateSourceStatus();
        return;
      }
      if (msg.type === "clusters") {
        const at = kxTimeMs(msg.at, Date.now());
        const clusters = Array.isArray(msg.clusters) ? msg.clusters : [];
        const corridors = Array.isArray(msg.corridors) ? msg.corridors : [];
        const sig = JSON.stringify([clusters, corridors]);
        k.at = at;
        if (sig !== k.sig) {
          k.sig = sig;
          k.clusters = clusters;
          k.corridors = corridors;
          k.items = kxMapClusters(msg, at);
          rebuildAll();
        } else {
          updateSourceStatus();
        }
        return;
      }
      if (msg.type === "aerial") {
        k.aerial = Array.isArray(msg.zones) ? msg.zones : [];
        return;
      }
      if (msg.type === "hazards") {
        k.hazards = Array.isArray(msg.hazards) ? msg.hazards : [];
        return;
      }
      if (msg.type === "incidents") {
        k.incidents = Array.isArray(msg.incidents) ? msg.incidents : [];
        return;
      }
    };
    ws.onerror = () => {
      if (k.ws !== ws) return;
      k.error = "connection error";
      updateSourceStatus();
    };
    ws.onclose = () => {
      if (k.ws !== ws) return;
      k.ws = null;
      k.connected = false;
      k.connecting = false;
      kxStopPing();
      if (!k.error) k.error = "connection closed";
      updateSourceStatus();
      kxScheduleReconnect();
    };
  }

  function kxEnsureStarted() {
    const k = S.kx;
    if (k.ws && (k.ws.readyState === 0 || k.ws.readyState === 1)) return;
    if (k.reconnectTimer) {
      clearTimeout(k.reconnectTimer);
      k.reconnectTimer = null;
    }
    k.retryDelay = 0;
    kxOpen();
  }

  function kxStop(clear) {
    const k = S.kx;
    if (k.reconnectTimer) {
      clearTimeout(k.reconnectTimer);
      k.reconnectTimer = null;
    }
    kxStopPing();
    const ws = k.ws;
    k.ws = null;
    k.connected = false;
    k.connecting = false;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try { ws.close(); } catch (e) {  }
    }
    if (clear) {
      k.error = null;
      k.lastMsgAt = 0;
      k.lastOpenAt = 0;
      k.at = 0;
      k.sig = "";
      k.center = null;
      k.radiusMeters = 0;
      k.items = [];
      k.clusters = [];
      k.corridors = [];
      k.aerial = [];
      k.hazards = [];
      k.incidents = [];
      k.retryDelay = 0;
      k.cams = [];
      k.camsAt = 0;
      k.camsFetching = false;
      k.camsUnavailable = false;
      k.camsError = null;
      k.camsCenter = null;
    }
  }

  async function loadKaltrixCameras(center) {
    const k = S.kx;
    if (!WORKER_URL || !center) return;
    if (!S.layers.speed && !S.layers.red) return;
    if (k.camsUnavailable || k.camsFetching) return;
    if (k.camsAt && Date.now() - k.camsAt < 30000) return;
    const cur = k.camsCenter;
    if (cur && k.camsAt && hav(cur.lat, cur.lon, center.lat, center.lon) / 1609.344 < 0.75) return;
    k.camsFetching = true;
    k.camsError = null;
    try {
      const res = await fetch(WORKER_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lat: center.lat, lon: center.lon, src: "kaltrixcameras" }),
        cache: "no-store",
      });
      let data = null;
      try { data = await res.json(); } catch (e) {  }
      if (res.status === 400 && data && data.error === "bad_source") {
        k.camsUnavailable = true;
        return;
      }
      if (!res.ok || !data || !data.ok || !Array.isArray(data.cameras)) {
        throw new Error((data && (data.message || data.error)) || ("Kaltrix cameras HTTP " + res.status));
      }
      const cams = [];
      for (const c of data.cameras) {
        const p = kxPoint(c);
        if (!p) continue;
        const type = String((c && c.type) || "").toLowerCase();
        const flags = type === "speed" ? 1 : 2;
        const limit = Number(c && (c.speedLimitMph != null ? c.speedLimitMph : c.speedLimit)) || 0;
        cams.push([p.lat, p.lon, flags, limit, c && typeof c.name === "string" ? c.name : ""]);
      }
      k.cams = cams;
      k.camsAt = Date.now();
      k.camsCenter = center;
      k.camsError = null;
      refreshCameras();
      updateCounts();
      updateSourceStatus();
    } catch (e) {
      k.camsError = String((e && e.message) || e);
    } finally {
      k.camsFetching = false;
    }
  }

  function loadKaltrix(center) {
    if (!center) return;
    kxEnsureStarted();
    kxSendSubscribe(false);
    loadKaltrixCameras(center);
    updateSourceStatus();
  }

  async function loadFeed() {
    if (!S.pos) { updateLive(); return; }
    const center = { lat: S.pos.lat, lon: S.pos.lon };

    loadGmaps(center);
    loadApple(center);
    loadDriveSmarter(center);

    loadFlights(center);
    loadKaltrix(center);

    if (!WORKER_URL) { updateLive(); return; }
    if (S.fetching) return;

    const reqId = ++activeRequest;
    const src = S.source;
    S.fetching = true;
    S.lastFetchStart = Date.now();
    S.lastFetchCenter = center;
    S.errorCode = null;
    updateLive();
    updateCoverageBanner();

    const ctrl = new AbortController();
    activeController = ctrl;
    const timeout = setTimeout(() => ctrl.abort(), 45000);

    try {
      const res = await fetch(WORKER_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lat: center.lat, lon: center.lon, src }),
        cache: "no-store",
        signal: ctrl.signal,
      });
      let data = null;
      try { data = await res.json(); } catch (e) {  }
      if (reqId !== activeRequest || src !== S.source) return;
      if (!res.ok || !data || !data.ok) {
        const err = new Error((data && (data.message || data.error)) || ("Live backend returned HTTP " + res.status));
        err.code = (data && data.error) || "backend_http";
        throw err;
      }
      S.feed = {
        generated: Number(data.generated) || Date.now(),
        src,
        alerts: Array.isArray(data.alerts) ? data.alerts : [],
        total: Number(data.total) || 0,
        radiusMi: data.radiusMi || FETCH_RADIUS_MI,
        center,
      };
      S.feedAt = Date.now();
      S.fetchError = null;
      S.errorCode = null;
      if (feedRetryTimer) {
        clearTimeout(feedRetryTimer);
        feedRetryTimer = null;
      }
      feedRetryDelay = 0;
    } catch (e) {
      if (reqId !== activeRequest) return;
      S.errorCode = (e && e.code) || "network";
      if (e && e.name === "AbortError") {
        S.errorCode = "timeout";
        S.fetchError = "timeout";
      } else {
        S.fetchError = (e && e.message) || "network";
        if (/quota/i.test(S.fetchError)) S.errorCode = "quota";
      }
      // Quick backoff retry for a transient backend error instead of waiting
      // for the next 30 s refresh tick.
      if (!feedRetryTimer && !document.hidden) {
        const delay = feedRetryDelay || 6000;
        feedRetryDelay = Math.min(30000, delay * 2);
        feedRetryTimer = setTimeout(() => {
          feedRetryTimer = null;
          if (!S.fetching && S.pos && !document.hidden) loadFeed();
        }, delay);
      }
    } finally {
      clearTimeout(timeout);
      if (reqId === activeRequest) {
        S.fetching = false;
        activeController = null;
        rebuildAll();
      }
    }
  }

  function scheduleOverlayRetry(state, fn) {
    if (state.retryTimer) return;
    const delay = state.retryDelay || 6000;
    state.retryDelay = Math.min(30000, delay * 2);
    state.retryTimer = setTimeout(() => {
      state.retryTimer = null;
      if (!S.pos) return;
      fn({ lat: S.pos.lat, lon: S.pos.lon });
    }, delay);
  }

  function clearOverlayRetry(state) {
    if (state.retryTimer) {
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
    }
  }

  async function loadGmaps(center) {
    if (!WORKER_URL || !center) { updateSourceStatus(); return; }
    if (S.gmaps.fetching) {
      const cur = S.gmaps.center;
      const moved = cur ? hav(cur.lat, cur.lon, center.lat, center.lon) / 1.609344 : Infinity;
      if (moved > 0.75) {
        gmapsRequest++;
        if (gmapsController) gmapsController.abort();
        gmapsController = null;
        S.gmaps.fetching = false;
      } else {
        return;
      }
    }
    clearOverlayRetry(S.gmaps);
    const reqId = ++gmapsRequest;
    S.gmaps.center = center;
    S.gmaps.fetching = true;
    S.gmaps.error = null;
    updateSourceStatus();
    const ctrl = new AbortController();
    gmapsController = ctrl;
    const timeout = setTimeout(() => ctrl.abort(), 45000);
    try {
      const res = await fetch(WORKER_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lat: center.lat, lon: center.lon, src: "gmaps" }),
        cache: "no-store",
        signal: ctrl.signal,
      });
      let data = null;
      try { data = await res.json(); } catch (e) {  }
      if (reqId !== gmapsRequest) return;
      if (!res.ok || !data || !data.ok || !Array.isArray(data.traffic)) {
        throw new Error((data && (data.message || data.error)) || ("gMaps backend returned HTTP " + res.status));
      }
      S.gmaps.data = {
        traffic: data.traffic,
        heavy: Number(data.heavy) || 0,
        slow: Number(data.slow) || 0,
      };
      S.gmaps.at = Date.now();
      S.gmaps.error = null;
      S.gmaps.retryDelay = 0;
      refreshTraffic();
    } catch (e) {
      if (reqId !== gmapsRequest) return;
      S.gmaps.error = (e && e.message) || "network";
      scheduleOverlayRetry(S.gmaps, loadGmaps);
    } finally {
      clearTimeout(timeout);
      if (reqId === gmapsRequest) {
        S.gmaps.fetching = false;
        gmapsController = null;
        updateSourceStatus();
      }
    }
  }

  async function loadApple(center) {
    if (!WORKER_URL || !center) { updateSourceStatus(); return; }
    if (S.apple.fetching) {
      const cur = S.apple.center;
      const moved = cur ? hav(cur.lat, cur.lon, center.lat, center.lon) / 1.609344 : Infinity;
      if (moved > 0.75) {
        appleRequest++;
        if (appleController) appleController.abort();
        appleController = null;
        S.apple.fetching = false;
      } else {
        return;
      }
    }
    clearOverlayRetry(S.apple);
    const reqId = ++appleRequest;
    S.apple.center = center;
    S.apple.fetching = true;
    S.apple.error = null;
    updateSourceStatus();
    const ctrl = new AbortController();
    appleController = ctrl;
    const timeout = setTimeout(() => ctrl.abort(), 45000);
    try {
      const res = await fetch(WORKER_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lat: center.lat, lon: center.lon, src: "applemaps" }),
        cache: "no-store",
        signal: ctrl.signal,
      });
      let data = null;
      try { data = await res.json(); } catch (e) {  }
      if (reqId !== appleRequest) return;
      if (!res.ok || !data || !data.ok || !Array.isArray(data.traffic)) {
        throw new Error((data && (data.message || data.error)) || ("backend returned HTTP " + res.status));
      }
      S.apple.data = {
        traffic: data.traffic,
        alerts: Array.isArray(data.alerts) ? data.alerts : [],
        heavy: Number(data.heavy) || 0,
        slow: Number(data.slow) || 0,
      };
      S.apple.at = Date.now();
      S.apple.error = null;
      S.apple.retryDelay = 0;
      refreshTraffic();
      rebuildAlerts();
      updatePills(true);
      updateCounts();
    } catch (e) {
      if (reqId !== appleRequest) return;
      S.apple.error = (e && e.message) || "network";
      scheduleOverlayRetry(S.apple, loadApple);
    } finally {
      clearTimeout(timeout);
      if (reqId === appleRequest) {
        S.apple.fetching = false;
        appleController = null;
        updateSourceStatus();
      }
    }
  }

  async function loadDriveSmarter(center) {
    if (!WORKER_URL || !center) { updateSourceStatus(); return; }
    const d = S.ds;
    if (d.fetching) {
      const cur = d.center;
      const moved = cur ? hav(cur.lat, cur.lon, center.lat, center.lon) / 1.609344 : Infinity;
      if (moved > 0.75) {
        dsRequest++;
        if (dsController) dsController.abort();
        dsController = null;
        d.fetching = false;
      } else {
        return;
      }
    }
    clearOverlayRetry(d);
    const reqId = ++dsRequest;
    d.center = center;
    d.fetching = true;
    d.error = null;
    updateSourceStatus();
    const ctrl = new AbortController();
    dsController = ctrl;
    const timeout = setTimeout(() => ctrl.abort(), 45000);
    try {
      const res = await fetch(WORKER_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lat: center.lat, lon: center.lon, src: "drivesmarter" }),
        cache: "no-store",
        signal: ctrl.signal,
      });
      let data = null;
      try { data = await res.json(); } catch (e) {  }
      if (reqId !== dsRequest) return;
      if (!res.ok || !data || !data.ok || !Array.isArray(data.alerts)) {
        throw new Error((data && (data.message || data.error)) || ("DriveSmarter backend returned HTTP " + res.status));
      }
      d.data = { alerts: data.alerts, defender: Number(data.defender) || 0, live: Number(data.live) || 0, defenderAvailable: data.defenderAvailable !== false };
      d.at = Date.now();
      d.error = null;
      d.retryDelay = 0;
      rebuildAlerts();
      updatePills(true);
      updateCounts();
      updateSourceStatus();
    } catch (e) {
      if (reqId !== dsRequest) return;
      d.error = (e && e.message) || "network";
      scheduleOverlayRetry(d, loadDriveSmarter);
      updateSourceStatus();
    } finally {
      clearTimeout(timeout);
      if (reqId === dsRequest) {
        d.fetching = false;
        dsController = null;
        updateSourceStatus();
      }
    }
  }

  async function loadFlights(center) {
    if (!WORKER_URL || !center) { updateSourceStatus(); return; }
    const f = S.flights;
    const now = Date.now();
    if (f.fetching) {
      const cur = f.center;
      const moved = cur ? hav(cur.lat, cur.lon, center.lat, center.lon) / 1.609344 : Infinity;
      if (moved > 2) {
        flightsRequest++;
        if (flightsController) flightsController.abort();
        flightsController = null;
        f.fetching = false;
      } else {
        return;
      }
    }
    const movedSince = f.center ? hav(f.center.lat, f.center.lon, center.lat, center.lon) / 1.609344 : Infinity;
    if (f.at && !f.error && now - f.at < FLIGHT_REFRESH_MS - 5000 && movedSince < 1) return;
    if (!f.at && f.lastAttempt && now - f.lastAttempt < 5000) return;
    clearOverlayRetry(f);
    const reqId = ++flightsRequest;
    f.center = center;
    f.fetching = true;
    f.lastAttempt = now;
    updateSourceStatus();
    const ctrl = new AbortController();
    flightsController = ctrl;
    const timeout = setTimeout(() => ctrl.abort(), 45000);
    try {
      const res = await fetch(WORKER_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lat: center.lat, lon: center.lon, src: "leoflights" }),
        cache: "no-store",
        signal: ctrl.signal,
      });
      let data = null;
      try { data = await res.json(); } catch (e) {  }
      if (reqId !== flightsRequest) return;
      if (!res.ok || !data || !data.ok || !Array.isArray(data.alerts)) {
        throw new Error((data && (data.message || data.error)) || ("backend returned HTTP " + res.status));
      }
      f.data = {
        alerts: data.alerts,
        scanned: Number(data.scanned) || 0,
        flagged: Number(data.flagged) || 0,
        radiusMi: Number(data.radiusMi) || FLIGHT_ALERT_MI,
      };
      f.at = Date.now();
      f.error = null;
      f.retryDelay = 0;
      f.center = center;
      rebuildAll();
    } catch (e) {
      if (reqId !== flightsRequest) return;
      f.error = (e && e.message) || "network";
      scheduleOverlayRetry(f, loadFlights);
      updateSourceStatus();
    } finally {
      clearTimeout(timeout);
      if (reqId === flightsRequest) {
        f.fetching = false;
        flightsController = null;
        updateSourceStatus();
      }
    }
  }

  function refreshTraffic() {
    if (!trafficLayer) return;
    trafficLayer.clearLayers();
    const draw = (data) => {
      if (!data || !Array.isArray(data.traffic)) return;
      for (const seg of data.traffic) {
        if (!seg || !Array.isArray(seg.a) || !Array.isArray(seg.b)) continue;
        const heavy = seg.k === "h";
        L.polyline([seg.a, seg.b], {
          pane: "traffic",
          color: heavy ? "#f05252" : "#fb923c",
          weight: heavy ? 8 : 7,
          opacity: 0.82,
          lineCap: "round",
          lineJoin: "round",
          interactive: false,
        }).addTo(trafficLayer);
      }
    };
    draw(S.gmaps.data);
    draw(S.apple.data);
  }

  async function loadCams() {
    try {
      const res = await fetch(CAMS_URL, { cache: "force-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      S.cams = await res.json();
      S.camsAt = S.cams.generated || Date.now();
      S.camsError = false;
      refreshCameras();
      updateCounts();
    } catch (e) {
      S.cams = null;
      S.camsError = true;
      refreshCameras();
    }
    updateSourceStatus();
  }

  function ageShort(ms) {
    const sec = Math.max(0, Math.round(ms / 1000));
    if (sec < 15) return "just now";
    if (sec < 60) return sec + " s ago";
    const min = Math.round(sec / 60);
    if (min < 60) return min + " min ago";
    const hr = Math.round(min / 60);
    return hr + " hr ago";
  }

  function shortError(code, message) {
    switch (code) {
      case "quota": return "rate limit; retrying";
      case "timeout": return "request timed out";
      case "bad_source": return "unknown source";
      case "bad_position": return "bad location";
      case "drivesmarter_not_configured": return "DriveSmarter not configured";
      case "drivesmarter_disabled": return "DriveSmarter disabled";
      case "drivesmarter_auth": return "DriveSmarter sign-in failed";
      case "upstream": {
        const m = String(message || "").trim();
        return m && m !== "upstream" ? "upstream error (" + m.slice(0, 90) + ")" : "upstream error";
      }
      case "network": return "cannot reach backend";
      default: {
        const m = String(message || "").trim();
        return m ? m.slice(0, 100) : "unknown error";
      }
    }
  }

  function sourceChip(lvl, name, desc, kind) {
    return '<span class="src-chip ' + lvl + '" data-source="' + esc(kind) + '" title="' +
      esc(name + " · " + desc) + '"><i></i><b>' + esc(name) + "</b><span>" + esc(desc) + "</span></span>";
  }

  function gmapsChip() {
    const g = S.gmaps;
    let lvl = "warn";
    let desc = "waiting";
    if (!WORKER_URL) {
      lvl = "off"; desc = "not configured";
    } else if (!S.pos) {
      lvl = "warn"; desc = "waiting for location";
    } else if (g.fetching) {
      lvl = g.data ? "ok" : "warn";
      desc = g.data ? "refreshing…" : "connecting…";
    } else if (g.error) {
      lvl = g.data && g.at ? "warn" : "off";
      desc = g.data && g.at ? "error · retrying" : "unavailable";
    } else if (g.data && g.at) {
      const age = Math.max(0, Date.now() - g.at);
      lvl = age < 90000 ? "ok" : "warn";
      desc = "live · " + ageShort(age);
    }
    return sourceChip(lvl, "Google Maps", desc, "gmaps");
  }

  function appleChip() {
    const a = S.apple;
    let lvl = "warn";
    let desc = "waiting";
    if (!WORKER_URL) {
      lvl = "off"; desc = "not configured";
    } else if (!S.pos) {
      lvl = "warn"; desc = "waiting for location";
    } else if (a.fetching) {
      lvl = a.data ? "ok" : "warn";
      desc = a.data ? "refreshing…" : "connecting…";
    } else if (a.error) {
      lvl = a.data && a.at ? "warn" : "off";
      desc = a.data && a.at ? "error · retrying" : "unavailable";
    } else if (a.data && a.at) {
      const age = Math.max(0, Date.now() - a.at);
      lvl = age < 90000 ? "ok" : "warn";
      desc = "live · " + ageShort(age);
    }
    return sourceChip(lvl, "Apple Maps", desc, "apple");
  }

  function dsChip() {
    const d = S.ds;
    let lvl = "warn";
    let desc = "waiting";
    if (!WORKER_URL) {
      lvl = "off"; desc = "not configured";
    } else if (!S.pos) {
      lvl = "warn"; desc = "waiting for location";
    } else if (d.fetching) {
      lvl = d.data ? "ok" : "warn";
      desc = d.data ? "refreshing…" : "connecting…";
    } else if (d.error) {
      lvl = d.data && d.at ? "warn" : "off";
      desc = d.data && d.at ? "error · retrying" : "unavailable";
    } else if (d.data && d.at) {
      const age = Math.max(0, Date.now() - d.at);
      lvl = age < 90000 ? "ok" : "warn";
      desc = "live · " + ageShort(age);
      if (d.data.defender) desc += " · " + d.data.defender + " Defender";
      if (d.data.defenderAvailable === false) desc += " · Defender off";
    }
    return sourceChip(lvl, SRC_LABEL.drivesmarter || "DriveSmarter", desc, "drivesmarter");
  }

  function flightsChip() {
    const f = S.flights;
    let lvl = "warn";
    let desc = "waiting";
    if (!WORKER_URL) {
      lvl = "off"; desc = "not configured";
    } else if (!S.pos) {
      lvl = "warn"; desc = "waiting for location";
    } else if (f.fetching) {
      lvl = f.data ? "ok" : "warn";
      desc = f.data ? "refreshing…" : "connecting…";
    } else if (f.error) {
      lvl = f.data && f.at ? "warn" : "off";
      desc = f.data && f.at ? "error · retrying" : "unavailable";
    } else if (f.data && f.at) {
      const age = Math.max(0, Date.now() - f.at);
      lvl = age < 150000 ? "ok" : "warn";
      desc = "live · " + ageShort(age);
    }
    return sourceChip(lvl, "VASCAR", desc, "flights");
  }

  function kaltrixChip() {
    const k = S.kx;
    let lvl = "warn";
    let desc = "waiting";
    if (!S.pos) {
      lvl = "warn"; desc = "waiting for location";
    } else if (k.connected) {
      const age = k.lastMsgAt ? Math.max(0, Date.now() - k.lastMsgAt) : 0;
      lvl = age < 60000 ? "ok" : "warn";
      desc = "live · " + (k.lastMsgAt ? ageShort(age) : "connected");
      const n = kaltrixItems().length;
      if (n) desc += " · " + n;
      if (k.cams && k.cams.length) desc += " · " + k.cams.length + " cams";
    } else if (k.connecting) {
      lvl = "warn"; desc = "connecting…";
    } else if (k.error) {
      lvl = "off"; desc = "unavailable · retrying";
    }
    return sourceChip(lvl, SRC_LABEL.kaltrix || "Kaltrix", desc, "kaltrix");
  }

  function updateSourceStatus() {
    const box = $("sourceStatus");
    if (!box) return;
    const srcName = SRC_LABEL[S.source] || S.source;
    let lvl = "warn";
    let desc = "waiting";
    if (!WORKER_URL) {
      lvl = "off"; desc = "not configured";
    } else if (!S.pos) {
      lvl = "warn"; desc = "waiting for location";
    } else if (S.fetchError) {
      lvl = !S.feed || !S.feedAt ? "off" : "warn";
      desc = S.feed && S.feedAt ? "error · retrying" : "retrying";
    } else if (S.fetching) {
      lvl = S.feed ? "ok" : "warn";
      desc = S.feed ? "refreshing…" : "connecting…";
    } else if (S.feed && S.feedAt) {
      const age = Math.max(0, Date.now() - S.feedAt);
      lvl = age < 90000 ? "ok" : "warn";
      desc = "live · " + ageShort(age);
    } else {
      lvl = "warn"; desc = "waiting";
    }
    let html = sourceChip(lvl, srcName, desc, "alerts");
    html += gmapsChip();
    html += appleChip();
    html += dsChip();
    html += flightsChip();
    html += kaltrixChip();
    if (S.layers.speed || S.layers.red) {
      if (S.cams && S.cams.cams) {
        html += sourceChip("ok", "ExCam", S.cams.cams.length.toLocaleString("en-US") + " cams", "cameras");
      } else if (S.camsError) {
        html += sourceChip("off", "ExCam", "unavailable", "cameras");
      } else {
        html += sourceChip("warn", "ExCam", "loading…", "cameras");
      }
    }
    box.innerHTML = '<div class="status-box">' + html + "</div>";
  }

  function updateLive() {
    updateSourceStatus();
    if (!WORKER_URL) { setLive("off", "Not configured"); return; }
    if (!S.pos) { setLive("warn", "Waiting for location"); return; }
    if (S.fetching && !S.feed) { setLive("warn", "Fetching…"); return; }
    if (S.fetchError) {
      if (S.feed && S.feedAt) setLive("warn", "Retrying · " + ageShort(Date.now() - S.feedAt));
      else setLive("off", "No data · retrying");
      return;
    }
    if (!S.feed || !S.feedAt) { setLive("warn", "Waiting…"); return; }
    const age = Math.max(0, Date.now() - S.feedAt);
    if (S.fetching) setLive("ok", "Live · refreshing…");
    else if (age < 50000) setLive("ok", "Live · updated " + ageShort(age));
    else if (age < 300000) setLive("warn", "Live · updated " + ageShort(age));
    else setLive("off", "Updated " + ageShort(age));
  }

  function setLive(kind, text) {
    const dot = $("liveDot");
    dot.className = "live-dot " + (kind === "ok" ? "on" : kind === "warn" ? "warn" : kind === "off" ? "off" : "");
    $("liveText").textContent = text;
  }

  function policeItems() {
    const out = [];
    if (S.feed) out.push(...S.feed.alerts.filter((a) => a.kind === "police" && notExpired(a)));
    out.push(...kaltrixItems().filter((a) => a.kind === "police"));
    return out;
  }

  function defenderItems() {
    const alerts = S.ds && S.ds.data && Array.isArray(S.ds.data.alerts) ? S.ds.data.alerts : [];
    const seen = new Map();
    for (const a of alerts) {
      if (!a || a.kind !== "camera" || a.database !== "defender") continue;
      if (seen.has(a.id)) continue;
      seen.set(a.id, a);
    }
    return Array.from(seen.values());
  }

  // ------------------------------------------------------- V1G2 live feed ---
  // The Orange Pi publishes the Valentine One Gen 2 state as a retained MQTT
  // message (and also tries the Worker /v1 ingest). The page subscribes over
  // WebSocket for instant updates and keeps polling /v1/live as a fallback;
  // whichever source is fresher feeds the detector HUD panel.

  function v1Current() {
    const v = S.v1;
    const now = Date.now();
    const mqttFresh = !!v.mqtt && now - v.mqttAt <= V1_STALE_MS;
    const d = v.data;
    const httpFresh = !!d && !!d.live && !d.stale;
    if (mqttFresh) {
      const st = v.mqtt;
      return { st, fresh: !!st.connected && !st.demo, stale: false, at: v.mqttAt, source: "mqtt" };
    }
    if (httpFresh) {
      const st = d.live;
      return { st, fresh: !!st.connected && !st.demo, stale: false, at: v.at, source: "worker" };
    }
    if (v.mqtt) return { st: v.mqtt, fresh: false, stale: true, at: v.mqttAt, source: "mqtt" };
    if (d && d.live) return { st: d.live, fresh: false, stale: true, at: v.at, source: "worker" };
    return null;
  }

  function v1DirText(dir) {
    const s = String(dir || "").toLowerCase();
    if (s === "front") return "FRONT";
    if (s === "rear") return "REAR";
    if (s === "side") return "SIDE";
    return "";
  }

  function v1DirKey(dir) {
    const s = String(dir || "").toLowerCase();
    return s === "front" || s === "rear" || s === "side" ? s : "none";
  }

  function v1ModeText(mode) {
    const m = Math.round(Number(mode) || 1);
    return m === 2 ? "LOGIC" : m === 3 ? "ADV LOGIC" : "ALL BOGEYS";
  }

  function v1FreqGhz(freqMhz) {
    const f = Number(freqMhz) || 0;
    return f > 0 ? (f / 1000).toFixed(3) : "--.---";
  }

  function v1BandShort(band) {
    const s = String(band || "");
    return s.toLowerCase() === "laser" ? "LZR" : s.toUpperCase();
  }

  function v1BandKey(band) {
    const s = String(band || "").toLowerCase();
    return s === "ka" ? "ka" : s === "k" ? "k" : s === "x" ? "x" : s === "laser" ? "laser" : "ku";
  }

  // V1G2 voice: Ka band only, never K band. Format:
  //   "Ka band 34.712, ahead[, 2 bogeys]."
  // The bogey count is omitted when there is only one bogey. A key is kept
  // active while the threat is present so streaming MQTT frames do not repeat
  // the announcement; the short spoken cooldown also guards against a single
  // dropped frame re-triggering the same signal.
  const V1_KA_VOICE_DIR = { front: "ahead", rear: "behind", side: "to side" };
  const V1_KA_VOICE_REPEAT_MS = 15000;

  function v1KaThreatKey(t) {
    return Math.round(Number(t.f)) + ":" + (String(t.d || "").toLowerCase() || "none");
  }

  function v1KaSpeech(t, bogey) {
    const dir = V1_KA_VOICE_DIR[String(t.d || "").toLowerCase()] || "ahead";
    const n = Math.max(0, Math.round(Number(bogey) || 0));
    return "Ka band " + v1FreqGhz(t.f) + ", " + dir +
      (n > 1 ? ", " + n + " bogeys" : "") + ".";
  }

  function announceV1Ka(st, retained) {
    if (!st || typeof st !== "object") return;
    const threats = Array.isArray(st.threats) ? st.threats.filter(Boolean) : [];
    const ka = threats.filter((t) => String(t.b || "").toLowerCase() === "ka" && Number(t.f) > 0);
    const keys = new Set(ka.map(v1KaThreatKey));
    if (!st.connected || st.demo || retained) {
      // Never speak a retained snapshot delivered on subscribe/reconnect;
      // remember its Ka signals so the next live frame does not suddenly
      // announce an old alert, while a genuinely new Ka signal still will.
      v1KaActive = keys;
      return;
    }
    for (const k of Array.from(v1KaActive)) {
      if (!keys.has(k)) v1KaActive.delete(k);
    }
    if (!ka.length || !S.voice) return;
    const now = Date.now();
    const fresh = [];
    for (const t of ka) {
      const key = v1KaThreatKey(t);
      if (v1KaActive.has(key)) continue;
      v1KaActive.add(key);
      const last = v1KaSpokenAt.get(key) || 0;
      if (now - last < V1_KA_VOICE_REPEAT_MS) continue;
      v1KaSpokenAt.set(key, now);
      fresh.push(t);
    }
    if (!fresh.length) return;
    for (const [k, at] of v1KaSpokenAt) {
      if (now - at > 120000) v1KaSpokenAt.delete(k);
    }
    const count = Math.max(1, Math.round(Number(st.bogey) || 0), threats.length, ka.length);
    speakUrgent(fresh.map((t) => v1KaSpeech(t, count)).join(" "));
  }

  function v1BarsHtml(value) {
    const n = Math.max(0, Math.min(8, Math.round(Number(value) || 0)));
    let html = '<span class="v1-bars">';
    for (let i = 1; i <= 8; i++) html += "<i" + (i <= n ? ' class="on"' : "") + "></i>";
    return html + "</span>";
  }

  function updateV1MuteButton() {
    const muteBig = $("v1MuteBig");
    if (!muteBig) return;
    const cur = S.layers.v1 ? v1Current() : null;
    const st = cur && cur.st;
    const threats = st && Array.isArray(st.threats) ? st.threats : [];
    const show = !!cur && !!cur.fresh && threats.length > 0;
    muteBig.hidden = !show;
    if (!show) return;
    const label = v1MutePending
      ? (v1MutePending.want ? "MUTING" : "UNMUTING")
      : (st.muted ? "UNMUTE" : "MUTE");
    if (muteBig.textContent !== label) muteBig.textContent = label;
    muteBig.classList.toggle("on", !!st.muted);
    muteBig.classList.toggle("pending", !!v1MutePending);
    muteBig.dataset.band = v1BandKey(threats[0].b);
    muteBig.setAttribute("aria-pressed", st.muted ? "true" : "false");
  }

  function updateV1Panel() {
    const panel = $("v1Panel");
    if (!panel) return;
    const cur = S.layers.v1 ? v1Current() : null;
    const st = cur && cur.st;
    const stale = !!(cur && cur.stale);
    const linkDown = stale && v1MqttLinkDead();
    const muteBig = $("v1MuteBig");
    if (!S.layers.v1 || !st) {
      panel.hidden = true;
      panel.innerHTML = "";
      if (muteBig) muteBig.hidden = true;
      return;
    }
    const fresh = !!cur.fresh;
    const threats = Array.isArray(st.threats) ? st.threats : [];
    const top = threats[0] || null;
    const bandKey = top ? v1BandKey(top.b) : "none";
    const vol = Number(st.voltage) > 0 ? (Number(st.voltage) / 10).toFixed(1) + "V" : "";
    updateV1MuteButton();
    let status = "LIVE";
    let statusCls = "live";
    if (st.demo && st.connected) { status = "DEMO"; statusCls = "warn"; }
    if (!st.connected) { status = "SEARCHING"; statusCls = "warn"; }
    if (stale) {
      status = linkDown ? "RECONNECTING" : "PI OFFLINE";
      statusCls = linkDown ? "warn" : "off";
    }

    let body = "";
    if (!fresh || !top) {
      let line = "";
      if (stale) line = linkDown ? "Reconnecting to live feed..." : "";
      else if (!st.connected) line = "Waiting for V1G2...";
      else if (st.demo) line = "Simulator is running on the Pi";
      else line = v1ModeText(st.mode) + (vol ? " - " + vol : "");
      const subLine = line ? '<div class="v1-standby-sub">' + esc(line) + "</div>" : "";
      body =
        '<div class="v1-main v1-standby">' +
        '<div class="v1-arrow" data-dir="none"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor"/><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-opacity=".35" stroke-width="1.5"/></svg></div>' +
        '<div class="v1-readout"><div class="v1-standby-title">' + (stale ? (linkDown ? "RECONNECTING" : "OFFLINE") : st.connected ? "STANDBY" : "SEARCHING") + "</div>" +
        subLine + "</div></div>";
    } else {
      const isLaser = String(top.b || "").toLowerCase() === "laser";
      const dirKey = v1DirKey(top.d);
      const dirText = v1DirText(top.d);
      const freqHtml = isLaser
        ? '<span class="v1-freq-word">LASER</span>'
        : esc(v1FreqGhz(top.f)) + "<span>GHz</span>";
      const others = threats.slice(1, 5).map((t) => {
        const laser = String(t.b || "").toLowerCase() === "laser";
        const dk = v1DirKey(t.d);
        return '<div class="v1-other" data-band="' + v1BandKey(t.b) + '">' +
          '<span class="v1-oband">' + esc(v1BandShort(t.b)) + "</span>" +
          '<span class="v1-ofreq">' + (laser ? "LASER" : esc(v1FreqGhz(t.f))) + "</span>" +
          '<span class="v1-odir" data-dir="' + dk + '">' + (v1DirText(t.d) || "—") + "</span>" +
          (Number(t.p) ? '<span class="v1-oprio">P</span>' : "") +
          v1BarsHtml(Math.max(Number(t.fs) || 0, Number(t.rs) || 0)) + "</div>";
      }).join("");
      body =
        '<div class="v1-main">' +
        '<div class="v1-arrow" data-dir="' + dirKey + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l7 9h-4v11h-6V11H5z" fill="currentColor"/></svg></div>' +
        '<div class="v1-readout">' +
        '<div class="v1-band-row"><span class="v1-band">' + esc(v1BandShort(top.b)) + "</span>" +
        (dirText ? '<span class="v1-dir">' + dirText + "</span>" : "") +
        (top.p ? '<span class="v1-prio">PRIORITY</span>' : "") + "</div>" +
        '<div class="v1-freq">' + freqHtml + "</div>" +
        '<div class="v1-meter"><span class="v1-meter-label">F</span>' + v1BarsHtml(top.fs) +
        '<span class="v1-meter-label">R</span>' + v1BarsHtml(top.rs) + "</div>" +
        "</div></div>" +
        (others ? '<div class="v1-others">' + others + "</div>" : "") +
        '<div class="v1-foot"><span>' + esc(v1ModeText(st.mode)) + "</span><span>" +
        (Number(st.bogey) || threats.length || 0) + (Number(st.bogey) === 1 || (!st.bogey && threats.length === 1) ? " bogey" : " bogeys") +
        "</span>" + (st.muted ? '<span class="v1-mute">MUTED</span>' : "") +
        (vol ? "<span>" + esc(vol) + "</span>" : "") + "</div>";
    }

    panel.hidden = false;
    panel.className = "v1-panel" + (fresh ? " is-live" : " is-idle");
    panel.dataset.band = bandKey;
    panel.dataset.dir = top ? v1DirKey(top.d) : "none";
    panel.innerHTML =
      '<div class="v1-head"><span class="v1-brand">V1G2</span>' +
      '<span class="v1-status ' + statusCls + '"><i></i>' + status + "</span>" +
      (v1Link && fresh ? '<span class="v1-route">' + (S.v1.direct ? "DIRECT" : "VIA INTERNET") + "</span>" : "") + "</div>" +
      body;
  }

  function v1Changed() {
    updateV1Panel();
  }

  // Only what the panel actually shows. The Pi stamps every message with the
  // time, so comparing whole messages rebuilt the panel on every heartbeat.
  function v1ViewKey(st) {
    const threats = Array.isArray(st.threats) ? st.threats : [];
    return JSON.stringify([
      !!st.connected, !!st.demo, !!st.muted, st.mode, st.voltage, st.bogey, threats.length,
      threats.slice(0, 5).map((t) => t && [t.b, t.f, t.fs, t.rs, t.d, t.p]),
    ]);
  }

  function v1Refresh() {
    const cur = S.layers.v1 ? v1Current() : null;
    const linkDown = !!cur && cur.stale && v1MqttLinkDead();
    const key = cur
      ? [cur.source, cur.stale ? "1" : "0", cur.fresh ? "1" : "0", linkDown ? "1" : "0", S.v1.direct ? "d" : "", v1ViewKey(cur.st)].join("|")
      : "";
    if (key === S.v1.lastView) return;
    S.v1.lastView = key;
    v1Changed();
  }

  // ------------------------------------------------- V1G2 MQTT subscriber ---
  // Minimal MQTT 3.1.1 client over a WebSocket: CONNECT, SUBSCRIBE (QoS 0),
  // parse PUBLISH, and a PINGREQ every 2.5s. Reconnects across the fallback
  // brokers listed in config.js.

  let v1MqttWs = null;
  let v1MqttOnline = false; // broker accepted us (CONNACK), so packets may be sent
  let v1MqttUrlIndex = 0;
  let v1MqttTries = 0;
  let v1MqttRetryTimer = null;
  let v1MqttPingTimer = null;
  let v1MqttLastRx = 0;
  let v1MqttLastData = 0;
  let v1MqttKill = null;
  let v1MqttProbeTimer = null;
  // Once the primary broker (or any broker that actually delivers V1 data)
  // accepts us, stay on it: the Pi publishes the V1 feed only to
  // broker.emqx.io, so rotating to a fallback broker after a dropped socket
  // would "reconnect" into an empty topic and freeze the HUD. Fallbacks are
  // probed briefly and then dropped if they stay silent.
  let v1MqttSticky = false;

  function v1MqttPacket(type, body) {
    const rl = [];
    let x = body.length;
    do {
      let b = x % 128;
      x = Math.floor(x / 128);
      if (x > 0) b |= 128;
      rl.push(b);
    } while (x > 0);
    const out = new Uint8Array(1 + rl.length + body.length);
    out[0] = type;
    for (let i = 0; i < rl.length; i++) out[1 + i] = rl[i];
    out.set(body, 1 + rl.length);
    return out;
  }

  function v1MqttUtf8(str) {
    const bytes = new TextEncoder().encode(str);
    const out = new Uint8Array(2 + bytes.length);
    out[0] = bytes.length >> 8;
    out[1] = bytes.length & 255;
    out.set(bytes, 2);
    return out;
  }

  function v1MqttPublish(topic, payload, retain) {
    const ws = v1MqttWs;
    if (!ws || ws.readyState !== 1 || !topic) return false;
    const tb = new TextEncoder().encode(String(topic));
    const pb = new TextEncoder().encode(String(payload));
    if (tb.length > 65535) return false;
    const body = new Uint8Array(2 + tb.length + pb.length);
    body[0] = tb.length >> 8;
    body[1] = tb.length & 255;
    body.set(tb, 2);
    body.set(pb, 2 + tb.length);
    try {
      ws.send(v1MqttPacket(retain ? 0x31 : 0x30, body));
      return true;
    } catch (e) {
      return false;
    }
  }

  function v1MqttSubscribe(name) {
    const ws = v1MqttWs;
    if (!ws || ws.readyState !== 1 || !v1MqttOnline) return;
    const topic = v1MqttUtf8(name);
    const sb = new Uint8Array(2 + topic.length + 1);
    sb[0] = 0; sb[1] = 1;
    sb.set(topic, 2);
    sb[sb.length - 1] = 0;
    ws.send(v1MqttPacket(0x82, sb));
  }

  // A mute crosses the broker twice (command out, new state back) plus the V1's
  // own reaction time, so the button shows "MUTING" straight away and settles
  // when the V1 reports the change. The command is a toggle, so while one is
  // pending further taps are ignored: a second tap would undo the first. For
  // the same reason it is never re-sent automatically.
  let v1MutePending = null;
  const V1_MUTE_CONFIRM_MS = 2000;

  function v1SendMute() {
    if (!V1_CMD_TOPIC || v1MutePending) return false;
    const cur = v1Current();
    if (!cur || !cur.st) return false;
    const want = !cur.st.muted;
    const at = Date.now();
    // "want" lets the Pi set the state outright instead of toggling; a Pi
    // that doesn't know the field just ignores it.
    // One route only: both would reach the Pi as two toggles.
    const command = { cmd: "mute", action: "toggle", want: want ? "on" : "off", at };
    const ok = (v1Link && v1Link.send({ t: "cmd", ...command })) ||
      v1MqttPublish(V1_CMD_TOPIC, JSON.stringify(command), false);
    if (!ok) {
      toast("V1G2 link not ready - try again.");
      return false;
    }
    v1MutePending = {
      want,
      t0: performance.now(),
      timer: setTimeout(() => {
        v1MutePending = null;
        v1Stats.muteMs = null;
        updateV1MuteButton();
        toast("V1G2 did not confirm - tap to try again.");
      }, V1_MUTE_CONFIRM_MS),
    };
    updateV1MuteButton();
    return true;
  }

  function v1SettleMute(st) {
    if (!v1MutePending) return;
    const ended = !Array.isArray(st.threats) || !st.threats.length;
    if (!ended && !!st.muted !== v1MutePending.want) return;
    if (!ended) v1Stats.muteMs = Math.round(performance.now() - v1MutePending.t0);
    clearTimeout(v1MutePending.timer);
    v1MutePending = null;
    updateV1MuteButton();
  }

  // Link timings, shown on screen with ?v1debug=1. "broker" is the round trip
  // to the MQTT broker, so one direction is about half of it.
  const V1_DEBUG = URL_PARAMS.get("v1debug") === "1";
  const v1Stats = { pingAt: 0, brokerMs: null, muteMs: undefined, frameGapMs: null, frameAt: 0 };

  function v1ShowStats() {
    if (!V1_DEBUG) return;
    let el = $("v1Debug");
    if (!el) {
      el = document.createElement("div");
      el.id = "v1Debug";
      el.className = "v1-debug";
      document.body.appendChild(el);
    }
    const ms = (v) => (v == null ? "--" : v + " ms");
    el.textContent = "route " + (S.v1.direct ? "direct " + ms(v1Link && v1Link.rtt) : "internet") +
      (v1Link && v1Link.reason ? " (" + v1Link.reason + ")" : "") + " | broker " + ms(v1Stats.brokerMs) +
      " | Pi update gap " + ms(v1Stats.frameGapMs) +
      " | last mute " + (v1Stats.muteMs === null ? "not confirmed" : ms(v1Stats.muteMs));
  }

  function scheduleV1MqttRetry() {
    if (v1MqttRetryTimer) return;
    v1MqttTries++;
    if (!v1MqttSticky) {
      v1MqttUrlIndex = (v1MqttUrlIndex + 1) % Math.max(1, V1_MQTT_URLS.length);
    }
    const delay = v1MqttSticky
      ? Math.min(5000, 400 * v1MqttTries)
      : Math.min(15000, 1200 * v1MqttTries);
    v1MqttRetryTimer = setTimeout(() => {
      v1MqttRetryTimer = null;
      v1MqttConnect();
    }, delay);
  }

  // A WebSocket can stay "open" while the car browser sleeps or Wi-Fi roams,
  // so no error or close event ever fires. The Pi publishes at least every
  // couple of seconds and answers PINGREQ, so if nothing has arrived for a
  // while the link is dead even though readyState still says OPEN. Treat that
  // as a broken link so the HUD says RECONNECTING instead of PI OFFLINE.
  function v1MqttLinkDead() {
    const ws = v1MqttWs;
    if (!ws || ws.readyState !== 1) return true;
    return v1MqttLastRx > 0 && Date.now() - v1MqttLastRx > 8000;
  }

  // Called when the page wakes up or regains focus: if the WebSocket died
  // silently (common in car browsers after sleep or a network change) tear it
  // down and reconnect immediately instead of waiting for the next retry.
  function v1MqttKick() {
    if (!V1_MQTT_TOPIC || !V1_MQTT_URLS.length) return;
    const ws = v1MqttWs;
    const now = Date.now();
    const dead = !ws || ws.readyState > 1 ||
      (ws.readyState === 1 && v1MqttLastRx > 0 && now - v1MqttLastRx > 8000);
    if (!dead) return;
    if (v1MqttKill) { try { v1MqttKill(); } catch (e) {  } }
    if (v1MqttRetryTimer) { clearTimeout(v1MqttRetryTimer); v1MqttRetryTimer = null; }
    v1MqttTries = 0;
    v1MqttConnect();
  }

  function v1OnMqttState(st, retained, direct) {
    if (!st || typeof st !== "object") return;
    const now = Date.now();
    if (direct) {
      v1Direct.at = now;
      v1Direct.sentAt = Number(st.sentAt) || 0;
    } else if (now - v1Direct.at < V1_DIRECT_FRESH_MS && !(Number(st.sentAt) > v1Direct.sentAt)) {
      // The same update already arrived over the direct link; this is the
      // slower copy. If the direct link stalls, broker copies become the newer
      // ones and are used straight away, so there's no gap while it's noticed.
      return;
    }
    S.v1.direct = !!direct;
    let at = retained ? now - (V1_STALE_MS - V1_RETAINED_GRACE_MS) : now;
    // Only trust the Pi's clock for the retained snapshot delivered on
    // subscribe (approximate age); live publishes are timed on arrival so
    // a Pi whose clock drifted after a reboot still shows as online.
    if (retained) {
      const sent = Number(st.sentAt) || 0;
      // A plausible epoch is authoritative even when it is hours old. The
      // broker keeps the last snapshot forever, so a Pi that dropped off the
      // network would otherwise look like a live "waiting for V1G2" frame and
      // the HUD could never say PI OFFLINE. Fall back to the grace window only
      // when the clock was never set (a Pi without an RTC can report 2023).
      if (sent > 1700000000000 && sent < now + 60000) at = Math.min(now, sent);
    }
    S.v1.mqtt = st;
    S.v1.mqttAt = at;
    // Draw first; voice and lockout learning (which writes to localStorage)
    // must not hold up the alert.
    if (!retained) v1SettleMute(st);
    v1Refresh();
    if (!retained) {
      S.v1.mqttLive = st;
      S.v1.mqttLiveAt = now;
      lockoutObserve(st);
    }
    announceV1Ka(st, retained);
    if (!retained) {
      if (v1Stats.frameAt) v1Stats.frameGapMs = now - v1Stats.frameAt;
      v1Stats.frameAt = now;
      v1ShowStats();
    }
  }

  // ------------------------------------------- direct link to the Pi ---
  // Experimental and off by default. Runs alongside the broker connection,
  // which stays subscribed the whole time as the fallback. See js/v1local.js.
  const V1_DIRECT_FRESH_MS = 2500;
  const v1Direct = { at: 0, sentAt: 0 };
  let v1Link = null;

  const V1_LINK_TEXT = {
    "no-broker": "Waiting for the internet link to introduce the Pi.",
    "no-answer": "The Pi isn't answering. Check the code, and that the Pi app supports the direct link.",
    "blocked": "The Pi answered, but this Wi-Fi or browser blocks the direct route.",
    "lost": "Direct link dropped, reconnecting.",
    "error": "This browser couldn't start a direct link.",
  };

  function v1LinkStatus() {
    const el = $("localStatus");
    if (!el) return;
    let text = "";
    if (S.local.on) {
      if (!window.V1Local || !V1Local.supported) text = "This browser doesn't support direct links. Using the internet route.";
      else if (!v1Link) text = "Enter the " + V1Local.CODE_LENGTH + "-character code shown on the Pi.";
      else if (v1Link.state === "up") {
        text = "Connected directly" + (v1Link.path ? " over " + v1Link.path : "") + (v1Link.rtt ? ", " + v1Link.rtt + " ms round trip." : ".");
      } else text = (V1_LINK_TEXT[v1Link.reason] || "Connecting...") + " Using the internet route.";
    }
    if (el.textContent !== text) el.textContent = text;
  }

  function v1LinkStart() {
    if (v1Link) { v1Link.stop(); v1Link = null; }
    v1Direct.at = 0;
    S.v1.direct = false;
    const lib = window.V1Local;
    const code = lib ? lib.cleanCode(S.local.code) : "";
    if (S.local.on && lib && lib.supported && V1_MQTT_TOPIC && code.length === lib.CODE_LENGTH) {
      let wasUp = false;
      v1Link = lib.create({
        role: "car",
        code,
        topic: V1_MQTT_TOPIC,
        publish: (topic, text) => v1MqttOnline && v1MqttPublish(topic, text, false),
        onMessage: (m) => { if (m.t === "s") v1OnMqttState(m.st, false, true); },
        onChange: (link) => {
          v1LinkStatus();
          v1ShowStats();
          const up = link.state === "up";
          if (up && !wasUp) {
            lockoutPublishLockouts();
            lockoutPublishPosition(true);
          }
          wasUp = up;
        },
      });
      v1MqttSubscribe(v1Link.inTopic);
      v1Link.kick();
    }
    v1LinkStatus();
    v1Refresh();
  }

  // ------------------------------------------- K-band auto lockouts (web) ---
  // A K-band false is learned when three distinct visits to the same area
  // (within LOCKOUT_RADIUS_M of the cluster centre) each see a K-band alert
  // within +/- LOCKOUT_FREQ_MHZ of the original frequency. Leaving the area
  // re-arms the visit counter. Locked areas are published to the Orange Pi
  // over MQTT (retained), and the current position is published live so the
  // Pi can mute only the matching signal locally.

  let lockoutUnits = null;
  let lockoutLastPosPub = 0;

  function lockoutLoad() {
    if (lockoutUnits) return lockoutUnits;
    lockoutUnits = [];
    try {
      const raw = JSON.parse(localStorage.getItem(STORE + LOCKOUT_STORE) || "[]");
      if (Array.isArray(raw)) {
        for (const u of raw) {
          if (!u || !isFinite(Number(u.lat)) || !isFinite(Number(u.lon)) || !(Number(u.f) > 0)) continue;
          lockoutUnits.push({
            id: String(u.id || ("lo-" + lockoutUnits.length)),
            lat: Number(u.lat),
            lon: Number(u.lon),
            f: Math.round(Number(u.f)),
            r: Number(u.r) > 0 ? Number(u.r) : LOCKOUT_RADIUS_M,
            visits: Math.max(1, Math.round(Number(u.visits) || 1)),
            locked: !!u.locked,
            away: !!u.away,
            createdAt: Number(u.createdAt) || Date.now(),
          });
        }
      }
    } catch (e) {
      lockoutUnits = [];
    }
    return lockoutUnits;
  }

  function lockoutSave() {
    try {
      localStorage.setItem(STORE + LOCKOUT_STORE, JSON.stringify(lockoutUnits || []));
    } catch (e) {  }
  }

  function lockoutDistanceM(u, lat, lon) {
    return hav(u.lat, u.lon, lat, lon) * 1000;
  }

  function lockoutObservePosition(lat, lon) {
    const units = lockoutLoad();
    if (!units.length) return;
    let changed = false;
    for (const u of units) {
      if (!u.away && lockoutDistanceM(u, lat, lon) > Math.max(u.r, LOCKOUT_RADIUS_M) + (LOCKOUT_LEAVE_M - LOCKOUT_RADIUS_M)) {
        u.away = true;
        changed = true;
      }
    }
    if (changed) lockoutSave();
  }

  function lockoutObserve(st) {
    if (!st || !st.connected || st.demo || !S.pos) return;
    if (!Array.isArray(st.threats) || !st.threats.length) return;
    const kThreats = st.threats.filter((t) => t && String(t.b || "").toUpperCase() === "K" && Number(t.f) > 0);
    if (!kThreats.length) return;

    const units = lockoutLoad();
    const touched = new Set();
    const now = Date.now();
    let changed = false;
    let lockedNew = false;

    for (const t of kThreats) {
      const f = Math.round(Number(t.f));
      if (!f) continue;
      let best = null;
      let bestD = Infinity;
      for (const u of units) {
        if (Math.abs(f - u.f) > LOCKOUT_FREQ_MHZ) continue;
        const d = lockoutDistanceM(u, S.pos.lat, S.pos.lon);
        if (d <= Math.max(u.r, LOCKOUT_RADIUS_M) && d < bestD) {
          best = u;
          bestD = d;
        }
      }
      if (!best) {
        best = {
          id: "lo-" + now.toString(36) + "-" + Math.floor(Math.random() * 46656).toString(36),
          lat: S.pos.lat,
          lon: S.pos.lon,
          f,
          r: LOCKOUT_RADIUS_M,
          visits: 1,
          locked: false,
          away: false,
          createdAt: now,
        };
        units.push(best);
        touched.add(best.id);
        changed = true;
        continue;
      }
      if (touched.has(best.id)) continue;
      touched.add(best.id);
      if (best.away) {
        const prev = Math.max(1, best.visits);
        best.visits = prev + 1;
        best.lat = (best.lat * prev + S.pos.lat) / best.visits;
        best.lon = (best.lon * prev + S.pos.lon) / best.visits;
        best.away = false;
        changed = true;
        if (!best.locked && best.visits >= LOCKOUT_VISITS) {
          best.locked = true;
          lockedNew = true;
        }
      }
    }

    if (units.length > LOCKOUT_MAX) {
      units.sort((a, b) => (a.locked === b.locked ? a.createdAt - b.createdAt : a.locked ? -1 : 1));
      lockoutUnits = units.slice(0, LOCKOUT_MAX);
      changed = true;
    }
    if (changed) lockoutSave();
    if (changed || lockedNew) {
      if (lockedNew) lockoutPublishLockouts();
    }
  }

  function lockoutPublishLockouts() {
    if (!V1_LOCKOUT_TOPIC) return false;
    const list = lockoutLoad().filter((u) => u.locked).map((u) => ({
      id: u.id,
      lat: Number(u.lat.toFixed(6)),
      lon: Number(u.lon.toFixed(6)),
      f: Math.round(u.f),
      r: Math.round(u.r),
      hits: u.visits,
    }));
    const registry = { v: 1, at: Date.now(), lockouts: list };
    if (v1Link) v1Link.send({ t: "lockouts", ...registry });
    return v1MqttPublish(V1_LOCKOUT_TOPIC, JSON.stringify(registry), true);
  }

  function lockoutPublishPosition(force) {
    if (!V1_POS_TOPIC || !S.pos) return false;
    const now = Date.now();
    if (!force && now - lockoutLastPosPub < LOCKOUT_POS_PUBLISH_MS) return false;
    const fix = {
      lat: Number(S.pos.lat.toFixed(6)),
      lon: Number(S.pos.lon.toFixed(6)),
      at: now,
    };
    // While the direct link is up the car's position stays off the broker.
    if (!(v1Link && v1Link.send({ t: "pos", ...fix })) &&
        !v1MqttPublish(V1_POS_TOPIC, JSON.stringify(fix), false)) return false;
    lockoutLastPosPub = now;
    return true;
  }

  function v1MqttConnect() {
    if (!V1_MQTT_TOPIC || !V1_MQTT_URLS.length || v1MqttWs) return;
    const url = V1_MQTT_URLS[v1MqttUrlIndex % V1_MQTT_URLS.length];
    const primary = v1MqttUrlIndex % V1_MQTT_URLS.length === 0;
    let ws;
    try {
      ws = new WebSocket(url, "mqtt");
    } catch (e) {
      scheduleV1MqttRetry();
      return;
    }
    ws.binaryType = "arraybuffer";
    v1MqttWs = ws;
    v1MqttOnline = false;
    v1MqttLastRx = 0;
    v1Stats.pingAt = 0;
    v1Stats.frameAt = 0;
    let buf = new Uint8Array(0);
    const clientId = "sentinelmap-" + Math.random().toString(36).slice(2, 10);
    let connectTimer = setTimeout(() => { if (v1MqttWs === ws) teardown(); }, 10000);
    let handshakeTimer = null;
    const teardown = () => {
      if (v1MqttWs !== ws) return;
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      if (handshakeTimer) { clearTimeout(handshakeTimer); handshakeTimer = null; }
      if (v1MqttProbeTimer) { clearTimeout(v1MqttProbeTimer); v1MqttProbeTimer = null; }
      if (v1MqttPingTimer) { clearInterval(v1MqttPingTimer); v1MqttPingTimer = null; }
      if (v1MqttKill === teardown) v1MqttKill = null;
      v1MqttWs = null;
      try { ws.close(); } catch (e) {  }
      scheduleV1MqttRetry();
    };
    v1MqttKill = teardown;
    ws.onopen = () => {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      v1MqttTries = 0;
      const cid = new TextEncoder().encode(clientId);
      const body = new Uint8Array(10 + 2 + cid.length);
      body.set([0, 4, 77, 81, 84, 84, 4, 2, 0, 60], 0);
      body[10] = cid.length >> 8;
      body[11] = cid.length & 255;
      body.set(cid, 12);
      try { ws.send(v1MqttPacket(0x10, body)); } catch (e) { teardown(); return; }
      handshakeTimer = setTimeout(() => {
        if (v1MqttWs === ws && !v1MqttLastRx) teardown();
      }, 8000);
    };
    ws.onmessage = (ev) => {
      if (v1MqttWs !== ws) return;
      if (!(ev.data instanceof ArrayBuffer)) return;
      v1MqttLastRx = Date.now();
      const chunk = new Uint8Array(ev.data);
      const merged = new Uint8Array(buf.length + chunk.length);
      merged.set(buf);
      merged.set(chunk, buf.length);
      buf = merged;
      while (buf.length >= 2) {
        let mult = 1, len = 0, p = 1, b;
        do {
          if (p >= buf.length) return;
          b = buf[p++];
          len += (b & 127) * mult;
          mult *= 128;
          if (mult > 2097152) return;
        } while (b & 128);
        if (buf.length < p + len) return;
        const header = buf[0];
        const type = header & 0xf0;
        const flags = header & 0x0f;
        const body = buf.subarray(p, p + len);
        buf = buf.slice(p + len);
        if (type === 0x20) {
          if (body.length < 2 || body[1] !== 0) { teardown(); return; }
          if (handshakeTimer) { clearTimeout(handshakeTimer); handshakeTimer = null; }
          v1MqttSticky = primary;
          v1MqttTries = 0;
          if (!primary) {
            // A fallback broker has no V1 feed unless the Pi bridges to it.
            // Give it a short chance to deliver retained data, then move on
            // so a transient primary outage cannot pin the HUD to an empty
            // topic forever.
            const probeStart = Date.now();
            if (v1MqttProbeTimer) clearTimeout(v1MqttProbeTimer);
            v1MqttProbeTimer = setTimeout(() => {
              v1MqttProbeTimer = null;
              if (v1MqttWs === ws && v1MqttLastData < probeStart) teardown();
            }, 10000);
          }
          v1MqttOnline = true;
          try {
            v1MqttSubscribe(V1_MQTT_TOPIC);
            if (v1Link) v1MqttSubscribe(v1Link.inTopic);
          } catch (e) { teardown(); return; }
          if (v1Link) v1Link.kick();
          // Push the retained lockout registry and live position once online.
          lockoutPublishLockouts();
          lockoutPublishPosition(true);
          if (v1MqttPingTimer) clearInterval(v1MqttPingTimer);
          v1MqttPingTimer = setInterval(() => {
            if (v1MqttWs !== ws || ws.readyState !== 1) { teardown(); return; }
            // A dead half-open socket never delivers PINGRESP; if nothing has
            // arrived for a while, drop it and reconnect.
            if (v1MqttLinkDead()) { teardown(); return; }
            try {
              ws.send(new Uint8Array([0xc0, 0x00]));
              if (!v1Stats.pingAt) v1Stats.pingAt = performance.now();
            } catch (e) { teardown(); }
          }, 2500);
        } else if (type === 0xd0) {
          if (v1Stats.pingAt) v1Stats.brokerMs = Math.round(performance.now() - v1Stats.pingAt);
          v1Stats.pingAt = 0;
          v1ShowStats();
        } else if (type === 0x30) {
          if (body.length < 2) continue;
          const tl = (body[0] << 8) | body[1];
          if (body.length < 2 + tl) continue;
          const topic = new TextDecoder().decode(body.subarray(2, 2 + tl));
          if (v1Link && topic === v1Link.inTopic) {
            v1Link.onSignal(new TextDecoder().decode(body.subarray(2 + tl)));
            continue;
          }
          if (topic !== V1_MQTT_TOPIC) continue;
          v1MqttLastData = Date.now();
          v1MqttSticky = true;
          try {
            const st = JSON.parse(new TextDecoder().decode(body.subarray(2 + tl)));
            if (st && typeof st === "object") v1OnMqttState(st, !!(flags & 1));
          } catch (e) {  }
        }
      }
    };
    ws.onerror = () => { teardown(); };
    ws.onclose = () => { teardown(); };
  }

  function startV1Mqtt() {
    if (!V1_MQTT_TOPIC || !V1_MQTT_URLS.length) return;
    v1MqttConnect();
  }

  async function loadV1() {
    if (!WORKER_URL || v1InFlight) return;
    v1InFlight = true;
    let delay = 1500;
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 4000);
    try {
      const res = await fetch(WORKER_URL + "/v1/live", { cache: "no-store", signal: ctrl.signal });
      let data = null;
      try { data = await res.json(); } catch (e) {  }
      if (!res.ok || !data || !data.ok) {
        throw new Error((data && (data.message || data.error)) || ("HTTP " + res.status));
      }
      S.v1.data = data;
      S.v1.at = Date.now();
      S.v1.error = null;
      // Older Worker deploys (without /v1/ingest) answer {"ok":true} with no
      // live field; MQTT stays primary, so poll those only slowly.
      const unsupported = !("live" in data) && !("stale" in data);
      S.v1.httpUnsupported = unsupported;
      v1Refresh();
      const mqttOpen = !!v1MqttWs && v1MqttWs.readyState === 1;
      delay = mqttOpen ? 5000 : unsupported ? 30000 : (data.live && data.live.connected && !data.stale ? 650 : 1500);
    } catch (e) {
      S.v1.error = String((e && e.message) || e);
      v1Refresh();
      delay = 2000;
    } finally {
      clearTimeout(timeout);
      v1InFlight = false;
      if (v1Timer !== null) { clearTimeout(v1Timer); v1Timer = null; }
      v1Timer = setTimeout(v1Poll, delay);
    }
  }

  function v1Poll() {
    v1Timer = null;
    v1Refresh();
    if (document.hidden) {
      v1Timer = setTimeout(v1Poll, 1200);
      return;
    }
    loadV1();
  }

  function startV1Poll() {
    if (WORKER_URL) loadV1();
    startV1Mqtt();
    v1LinkStart();
  }

  // Alert pill band filter: X band is hidden completely; K band only shows
  // once at least two sources have confirmed the alert (Ka/laser pass through).
  function pillBandAllowed(a) {
    if (!a || a.kind !== "radar") return true;
    const sub = String(a.sub || "").toUpperCase();
    if (sub === "POP") return false;
    if (sub === "X_BAND") return false;
    if (sub === "K_BAND") return Math.round(Number(a.confirmations) || 0) >= 2;
    return true;
  }

  function driveSmarterItems() {
    const alerts = S.ds && S.ds.data && Array.isArray(S.ds.data.alerts) ? S.ds.data.alerts : [];
    const seen = new Map();
    for (const a of alerts) {
      if (!a || (a.kind !== "radar" && a.kind !== "laser")) continue;
      if (String(a.sub || "").toUpperCase() === "POP" || Number(a.typeCode) === 504) continue;
      if (!notExpired(a) || seen.has(a.id)) continue;
      seen.set(a.id, a);
    }
    return Array.from(seen.values());
  }

  function trafficCategory(a) {
    const s = (String(a.cls || "") + " " + String(a.sub || "")).toUpperCase();
    if (/ACCIDENT|CRASH/.test(s)) return "accident";
    if (/CONSTRUCTION|ROADWORK/.test(s)) return "construction";
    if (/LANE_CLOS|LANE_CLOSURE|ROAD_CLOSED|TURN_CLOSED|CLOSURE/.test(s)) return "closure";
    if (/HAZARD|OBJECT|POT_HOLE|ICE|OIL|ANIMALS|WEATHER|EMERGENCY/.test(s)) return "hazard";
    return "";
  }

  function trafficItems() {
    const byId = new Map();
    if (S.feed) {
      for (const a of S.feed.alerts) {
        if (a.kind !== "traffic" || byId.has(a.id)) continue;
        byId.set(a.id, a);
      }
    }
    const list = Array.from(byId.values());
    const apple = S.apple && S.apple.data && Array.isArray(S.apple.data.alerts) ? S.apple.data.alerts : [];
    for (const a of apple) {
      if (!a || a.kind !== "traffic" || !notExpired(a)) continue;
      list.push(a);
    }
    list.sort((a, b) => (b.t || 0) - (a.t || 0));

    const kept = [];
    for (const a of list) {
      const cat = trafficCategory(a);
      const twin = kept.some((k) => {
        if (k.cls === a.cls && k.sub === a.sub) return hav(k.lat, k.lon, a.lat, a.lon) < 0.25 * 1.609344;
        if (a.src === "applemaps" && k.src !== "applemaps" && cat && trafficCategory(k) === cat) {
          return hav(k.lat, k.lon, a.lat, a.lon) < 0.22 * 1.609344;
        }
        return false;
      });
      if (!twin) kept.push(a);
    }
    return kept;
  }

  function wazeCameraItems() {
    if (!S.feed) return [];
    const seen = new Map();
    for (const a of S.feed.alerts) {
      if (a.kind !== "camera" || seen.has(a.id)) continue;
      seen.set(a.id, a);
    }
    return Array.from(seen.values());
  }

  function flightItems() {
    const f = S.flights;
    return f && f.data && Array.isArray(f.data.alerts) ? f.data.alerts : [];
  }

  function itemSource(a) {
    if (a.src === "drivesmarter") {
      return a.database === "defender" ? "Defender Database" : "Drive Smarter community";
    }
    return SRC_LABEL[a.src] || SRC_LABEL[S.source] || "Waze";
  }

  const PIN_SVG = {
    police: '<svg viewBox="0 0 24 24"><path d="M12 2l8 3.6v6.6c0 4.9-3.3 8.4-8 9.8-4.7-1.4-8-4.9-8-9.8V5.6z" fill="currentColor"/><circle cx="12" cy="11.4" r="2.6" fill="rgba(0,0,0,.45)"/></svg>',
    traffic: '<svg viewBox="0 0 24 24"><path d="M12 3l10 18H2z" fill="currentColor"/><path d="M12 9v5" stroke="#161008" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="17.6" r="1.2" fill="#161008"/></svg>',
    camera: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="12" height="10" rx="2" fill="currentColor"/><path d="M15 10l6-3v10l-6-3z" fill="currentColor"/></svg>',
    flight: '<svg viewBox="0 0 24 24"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z" fill="currentColor"/></svg>',
    radar: '<svg viewBox="0 0 24 24"><path d="M12 4a8 8 0 108 8h-2a6 6 0 11-6-6z" fill="currentColor"/><path d="M12 8a4 4 0 104 4h-2a2 2 0 11-2-2z" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/></svg>',
    laser: '<svg viewBox="0 0 24 24"><path d="M13 2L4 14h6l-1 8 9-12h-6z" fill="currentColor"/></svg>',
  };

  function pinFor(a) {
    let cls = a.kind === "flight" ? "flight"
      : a.kind === "police" ? "police"
      : a.kind === "radar" ? "radar"
      : a.kind === "laser" ? "laser"
      : a.kind === "traffic" ? "traffic"
      : "cam";
    if (a.sub === "POLICE_HIDING") cls += " hiding";
    if (a.sub === "POLICE_WITH_MOBILE_CAMERA") cls += " mobile";
    if (a.sub === "ACCIDENT_MAJOR" || a.sub === "ROAD_CLOSED_EVENT") cls += " major";
    if (a.kind === "camera" && a.database === "defender") {
      cls += " def " + (a.pin === "red" ? "red" : a.pin === "air" ? "air" : a.pin === "hov" ? "hov" : "speed");
    }
    return L.divIcon({
      className: "",
      html: '<div class="pin ' + cls + '">' + (PIN_SVG[a.kind] || PIN_SVG.camera) + "</div>",
      iconSize: [30, 30],
      iconAnchor: [15, 15],
      popupAnchor: [0, -16],
    });
  }

  function alertItems() {
    const list = [];
    list.push(...flightItems());
    if (S.layers.police) list.push(...policeItems());
    list.push(...kaltrixItems().filter((a) => a.kind === "radar" || a.kind === "laser"));
    if (S.layers.ds) {
      list.push(...driveSmarterItems());
      list.push(...defenderItems());
    }
    if (S.layers.traffic) list.push(...trafficItems());
    list.push(...wazeCameraItems());
    return list;
  }

  function kindRank(a) {
    if (a.kind === "flight") return 0;
    if (a.kind === "police") return 1;
    if (a.kind === "radar" || a.kind === "laser") return 2;
    if (a.kind === "traffic") return 3;
    return 4;
  }

  const MARKER_LIMIT = 340;

  function rebuildAlerts() {
    if (!alertLayer || !map) return;
    alertLayer.clearLayers();
    alertMarkers = [];

    const bounds = map.getBounds().pad(0.2);
    const center = map.getCenter();
    const prio = kindRank;
    const cands = alertItems().filter((a) => {
      if (!bounds.contains([a.lat, a.lon])) return false;
      if (!S.pos || a.kind === "flight") return true;
      return hav(S.pos.lat, S.pos.lon, a.lat, a.lon) <= FETCH_RADIUS_MI * 1.609344;
    });
    cands.sort((a, b) => {
      const pa = prio(a), pb = prio(b);
      if (pa !== pb) return pa - pb;
      return hav(center.lat, center.lng, a.lat, a.lon) - hav(center.lat, center.lng, b.lat, b.lon);
    });

    for (const a of cands.slice(0, MARKER_LIMIT)) {
      const m = L.marker([a.lat, a.lon], { icon: pinFor(a), pane: "alerts", riseOnHover: true });
      m._item = a;
      m.on("click", () => showItem(a));
      m.addTo(alertLayer);
      alertMarkers.push(m);
    }
    updateCounts();
    runCollision();
  }

  function runCollision() {
    if (!map || !alertMarkers.length) return;
    const bounds = map.getBounds().pad(0.05);
    const priority = kindRank;
    const visible = alertMarkers
      .filter((m) => bounds.contains(m.getLatLng()))
      .sort((a, b) => priority(a._item) - priority(b._item));
    const kept = [];
    for (const m of visible) {
      const p = map.latLngToContainerPoint(m.getLatLng());
      const clash = kept.some((k) => Math.abs(k.x - p.x) < 32 && Math.abs(k.y - p.y) < 32);
      const icon = m.getElement();
      if (icon) icon.style.visibility = clash ? "hidden" : "";
      m._clash = clash;
      if (!clash) kept.push(p);
    }
    for (const m of alertMarkers) {
      if (!bounds.contains(m.getLatLng())) {
        const icon = m.getElement();
        if (icon) icon.style.visibility = "hidden";
      }
    }
  }

  function showItem(a) {
    const dist = S.pos ? hav(S.pos.lat, S.pos.lon, a.lat, a.lon) : null;
    let html;
    if (a.kind === "flight") {
      const extra = [];
      if (a.operator) extra.push(esc(a.operator));
      if (a.highway) extra.push("near " + esc(a.highway));
      if (a.aircraftClass) extra.push(esc(String(a.aircraftClass).replace(/_/g, " ")));
      if (a.altitudeFt) extra.push(Math.round(a.altitudeFt).toLocaleString("en-US") + " ft");
      html = '<div class="popup"><b>' + esc(titleFor(a)) + "</b><br>" +
        esc(itemSource(a)) + (dist != null ? " · " + (dist / 1.609344).toFixed(1) + " mi" : "") +
        "<br>Speed enforcement " + Math.round(Number(a.speedEnforcement) || 0) + "% · Road proximity " +
        Math.round(Number(a.roadProximity) || 0) + "%" +
        (extra.length ? "<br>" + extra.join(" · ") : "") +
        "<br><small>seen " + ageText(a.t) + "</small></div>";
    } else if (a.kind === "camera" && a.database === "defender") {
      const extra = [];
      if (a.speedLimitMph != null && a.speedLimitMph !== "") extra.push("Limit " + Math.round(Number(a.speedLimitMph)) + " mph");
      if (a.zoneSize > 1) {
        if (a.zoneRole === "START") extra.push("Average speed zone start (" + a.zoneSize + " points)");
        else if (a.zoneRole === "END") extra.push("Average speed zone end (" + a.zoneSize + " points)");
        else if (a.zoneRole === "MIDDLE") extra.push("Average speed zone midpoint (" + a.zoneSize + " points)");
      }
      if (a.direction != null) extra.push("Heading " + Math.round(Number(a.direction)) + "°");
      html = '<div class="popup"><b>' + esc(titleFor(a)) + "</b><br>" +
        esc(itemSource(a)) + (dist != null ? " · " + (dist / 1.609344).toFixed(1) + " mi" : "") +
        (extra.length ? "<br>" + extra.join(" · ") : "") +
        "<br><small>Fixed camera · historical database</small></div>";
    } else {
      const extra = [];
      if (a.kind === "radar" || a.kind === "laser") {
        if (a.sub && a.sub !== "LASER") extra.push(esc(bandLabel(a)));
      }
      if (a.src === "kaltrix" && a.band && a.kind === "police") extra.push(esc(String(a.band)) + " band");
      if (a.confidence != null) extra.push("Confidence " + Math.round(Number(a.confidence) || 0) + "%");
      if (a.confirmations != null) {
        const n = Math.round(Number(a.confirmations) || 0);
        extra.push(n + (n === 1 ? " confirmation" : " confirmations"));
      }
      if (a.direction != null) extra.push("Heading " + Math.round(Number(a.direction)) + "°");
      html = '<div class="popup"><b>' + esc(titleFor(a)) + "</b><br>" +
        esc(itemSource(a)) + (dist != null ? " · " + (dist / 1.609344).toFixed(1) + " mi" : "") +
        (extra.length ? "<br>" + extra.join(" · ") : "") +
        (a.street ? "<br>" + esc(a.street + (a.city ? ", " + a.city : "")) : "") +
        "<br><small>" + ageText(a.t) + (a.thumbs ? " · 👍 " + a.thumbs : "") + "</small></div>";
    }
    L.popup({ closeButton: true, autoPan: true })
      .setLatLng([a.lat, a.lon])
      .setContent(html)
      .openOn(map);
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function cameraColor(flags) {
    if (flags & 2) return { color: "#f05252", fillColor: "#f05252" };
    return { color: "#fbbf24", fillColor: "#fbbf24" };
  }

  function refreshCameras() {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      if (!cameraLayer || !map) return;
      cameraLayer.clearLayers();
      const exCams = S.cams && Array.isArray(S.cams.cams) ? S.cams.cams : [];
      const kxCams = S.kx && Array.isArray(S.kx.cams) ? S.kx.cams : [];
      if (!exCams.length && !kxCams.length) return;
      if (!S.layers.speed && !S.layers.red) return;
      const cams = exCams.slice();
      for (const c of kxCams) {
        const row = c.slice();
        row[6] = "Kaltrix";
        cams.push(row);
      }

      const bounds = map.getBounds().pad(0.15);
      const south = bounds.getSouth(), north = bounds.getNorth();
      const west = bounds.getWest(), east = bounds.getEast();
      const center = map.getCenter();
      const pts = [];
      const alertPts = alertMarkers.map((m) => map.latLngToContainerPoint(m.getLatLng()));
      // Runs over every US camera on each map move, and alerts wait behind it:
      // plain number checks first, no Leaflet objects per camera.
      for (const c of cams) {
        if (c[0] < south || c[0] > north || c[1] < west || c[1] > east) continue;
        const flags = c[2];
        const speed = !!(flags & 1);
        const red = !!(flags & 2);
        if (speed && !S.layers.speed) continue;
        if (red && !S.layers.red) continue;
        const lat = c[0], lon = c[1];
        pts.push({ c, d: Math.abs(lat - center.lat) + Math.abs(lon - center.lng) });
      }
      pts.sort((a, b) => a.d - b.d);
      const limit = Math.min(pts.length, 600);
      for (let i = 0; i < limit; i++) {
        const { c } = pts[i];
        const p = map.latLngToContainerPoint([c[0], c[1]]);
        if (alertPts.some((q) => Math.abs(q.x - p.x) < 22 && Math.abs(q.y - p.y) < 22)) continue;
        const col = cameraColor(c[2]);
        const cm = L.circleMarker([c[0], c[1]], {
          pane: "cams",
          radius: 5,
          weight: 1.5,
          color: col.color,
          fillColor: col.fillColor,
          fillOpacity: 0.85,
        });
        cm.bindPopup(
          "<b>" + (c[2] & 2 ? "Red-light camera" : "Speed camera") + "</b><br>" +
          (c[5] ? esc(c[5]) + "<br>" : "") +
          (c[3] ? "Limit " + c[3] + "<br>" : "") +
          '<small>Source: ' + esc(c[6] || "ExCam (wzSabre)") + '</small>'
        );
        cm.addTo(cameraLayer);
      }
      updateCounts();
    }, 120);
  }

  function scheduleCameraRefresh() {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(refreshCameras, 160);
  }

  function nearestCamera() {
    if (!map) return null;
    const c = map.getCenter();
    let best = null, bestD = Infinity;
    if (S.cams && S.cams.cams) {
      for (const cam of S.cams.cams) {
        const flags = cam[2];
        if ((flags & 1) && !S.layers.speed) continue;
        if ((flags & 2) && !S.layers.red) continue;
        const d = hav(c.lat, c.lng, cam[0], cam[1]);
        if (d < bestD) { bestD = d; best = [cam[0], cam[1]]; }
      }
    }
    if (S.kx && Array.isArray(S.kx.cams)) {
      for (const cam of S.kx.cams) {
        const flags = cam[2];
        if ((flags & 1) && !S.layers.speed) continue;
        if ((flags & 2) && !S.layers.red) continue;
        const d = hav(c.lat, c.lng, cam[0], cam[1]);
        if (d < bestD) { bestD = d; best = [cam[0], cam[1]]; }
      }
    }
    if (S.layers.ds) {
      for (const cam of defenderItems()) {
        const d = hav(c.lat, c.lng, cam.lat, cam.lon);
        if (d < bestD) { bestD = d; best = [cam.lat, cam.lon]; }
      }
    }
    return best;
  }

  let alertTimer = null;
  function scheduleAlertRefresh() {
    clearTimeout(alertTimer);
    alertTimer = setTimeout(rebuildAlerts, 180);
  }

  function pillKey(a) {
    return a.src + ":" + a.id;
  }

  function makePill(a) {
    const el = document.createElement("div");
    const kindClass = a.kind === "camera" ? "cam" : a.kind;
    const dsCommunity = a.src === "drivesmarter" && a.database !== "defender";
    el.className = "pill " + kindClass + (dsCommunity ? " ds" : "") + " pill-new" +
      (a.kind === "camera" && a.database === "defender" && a.pin === "red" ? " red" : "");
    setTimeout(() => el.classList.remove("pill-new"), 240);
    el.innerHTML =
      '<div class="pill-arrow"><svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M12 2l7 9h-4v11h-6V11H5z" fill="currentColor"/></svg></div>' +
      '<div class="pill-body">' +
      '<div class="pill-top"><span class="badge"></span><span class="age"></span></div>' +
      '<div class="pill-title"></div>' +
      '<div class="pill-meta"><span class="thumbs"></span><span class="street"></span><span class="pill-dist"></span></div>' +
      "</div>";
    el.addEventListener("click", () => {
      map.setView([a.lat, a.lon], Math.max(map.getZoom(), 15), { animate: true });
      S.follow = false;
      showItem(a);
    });
    return el;
  }

  function updatePills(announce) {
    const tray = $("pillTray");
    if (!tray) return;
    const nowIn = new Set();
    const items = [];
    items.push(...flightItems());
    if (S.layers.police) items.push(...policeItems());
    items.push(...kaltrixItems().filter((a) =>
      a.kind === "laser" || (a.kind === "radar" && pillBandAllowed(a))
    ));
    if (S.layers.ds) {
      items.push(...driveSmarterItems().filter(pillBandAllowed));
      items.push(...defenderItems());
    }
    if (S.layers.traffic) items.push(...trafficItems());

    const inAlertRange = (a) => {
      if (!S.pos) return false;
      const limitMi = a.kind === "flight"
        ? FLIGHT_ALERT_MI + 0.1
        : a.kind === "police"
          ? POLICE_ALERT_MI
          : OTHER_ALERT_MI;
      // Small hysteresis band so GPS jitter at the radius edge does not make
      // an already visible pill drop out and immediately re-enter.
      const slackMi = lastPills.has(pillKey(a)) ? 0.12 : 0;
      return hav(S.pos.lat, S.pos.lon, a.lat, a.lon) <= (limitMi + slackMi) * 1.609344;
    };

    const nearby = items
      .filter(inAlertRange)
      .sort((a, b) => {
        const pa = kindRank(a);
        const pb = kindRank(b);
        if (pa !== pb) return pa - pb;
        return hav(S.pos.lat, S.pos.lon, a.lat, a.lon) - hav(S.pos.lat, S.pos.lon, b.lat, b.lon);
      });

    const shown = [];
    let flightCount = 0;
    let policeCount = 0;
    let trafficCount = 0;
    let cameraCount = 0;
    for (const a of nearby) {
      if (a.kind === "flight" && flightCount < 4) { shown.push(a); flightCount++; }
      else if (a.kind === "police" && policeCount < 8) { shown.push(a); policeCount++; }
      else if ((a.kind === "traffic" || a.kind === "radar" || a.kind === "laser") && trafficCount < 5) { shown.push(a); trafficCount++; }
      else if (a.kind === "camera" && a.database === "defender" && cameraCount < 2) { shown.push(a); cameraCount++; }
    }

    const desired = [];
    for (const a of shown) {
      const key = pillKey(a);
      nowIn.add(key);
      let el = pillEls.get(key);
      if (!el) {
        el = makePill(a);
        pillEls.set(key, el);
      } else if (el._dying) {
        clearTimeout(el._outTimer);
        el._outTimer = null;
        el._dying = false;
        el.classList.remove("out");
      }

      desired.push(el);
      const isFixedCam = a.kind === "camera" && a.database === "defender";
      const dist = hav(S.pos.lat, S.pos.lon, a.lat, a.lon) / 1.609344;
      const bearing = bearingTo(S.pos.lat, S.pos.lon, a.lat, a.lon);
      el.querySelector(".pill-arrow svg").style.transform = "rotate(" + Math.round(bearing) + "deg)";
      el.querySelector(".badge").textContent = itemSource(a);
      el.querySelector(".age").textContent = isFixedCam ? "fixed" : ageText(a.t);
      if (a.kind === "flight") {
        const name = a.tail || a.callsign || (a.hex ? String(a.hex).toUpperCase() : "");
        el.querySelector(".pill-title").innerHTML = "Suspicious aircraft" +
          (name ? ' <span class="sub">' + esc(name) + "</span>" : "");
        el.querySelector(".thumbs").innerHTML = "<strong>Speed Enforcement " +
          Math.round(Number(a.speedEnforcement) || 0) + "%</strong>";
        el.querySelector(".street").textContent = "· Road Proximity " +
          Math.round(Number(a.roadProximity) || 0) + "%" +
          (a.operator ? " · " + a.operator : "") + (a.highway ? " · " + a.highway : "");
      } else if (a.kind === "radar" || a.kind === "laser") {
        el.querySelector(".pill-title").textContent = titleFor(a);
        const conf = Math.round(Number(a.confidence) || 0);
        el.querySelector(".thumbs").innerHTML = "<strong>Confidence " + conf + "%</strong>";
        const bits = [];
        const n = Math.max(1, Math.round(Number(a.confirmations) || 1));
        bits.push(n + (n === 1 ? " confirmation" : " confirmations"));
        if (a.direction != null) bits.push("Heading " + Math.round(Number(a.direction)) + "°");
        el.querySelector(".street").textContent = "· " + bits.join(" · ");
      } else if (a.kind === "camera" && a.database === "defender") {
        el.querySelector(".pill-title").textContent = titleFor(a);
        el.querySelector(".thumbs").innerHTML = a.speedLimitMph != null && a.speedLimitMph !== ""
          ? "<strong>Limit " + Math.round(Number(a.speedLimitMph)) + " mph</strong>"
          : "<strong>Fixed camera</strong>";
        const bits = ["Defender Database"];
        if (a.zoneSize > 1) {
          if (a.zoneRole === "START") bits.push("avg-speed zone start");
          else if (a.zoneRole === "END") bits.push("avg-speed zone end");
        }
        el.querySelector(".street").textContent = "· " + bits.join(" · ");
      } else if (a.src === "kaltrix") {
        el.querySelector(".pill-title").textContent = titleFor(a);
        el.querySelector(".thumbs").innerHTML = a.confidence != null
          ? "<strong>Confidence " + Math.round(Number(a.confidence) || 0) + "%</strong>"
          : "<strong>Police patrol</strong>";
        const bits = [];
        if (a.band) bits.push(a.band + " band");
        const n = Math.max(1, Math.round(Number(a.confirmations) || 1));
        bits.push(n + (n === 1 ? " confirmation" : " confirmations"));
        el.querySelector(".street").textContent = "· " + bits.join(" · ");
      } else {
        el.querySelector(".pill-title").innerHTML = esc(titleFor(a)) +
          (a.sub && a.kind === "traffic" && TYPE_LABEL[a.sub] && a.cls !== "JAM" ? "" : "");
        const meta = el.querySelector(".thumbs");
        if (a.src === "drivesmarter") {
          const conf = a.confidence != null ? Math.round(Number(a.confidence)) + "% confidence" : "";
          meta.textContent = conf + (conf && a.thumbs ? " · " : "") + (a.thumbs ? "👍 " + a.thumbs : "");
        } else if (a.src === "applemaps") {
          meta.textContent = a.thumbs ? "👍 " + a.thumbs + (a.thumbs === 1 ? " report" : " reports") : "Apple Maps";
        } else {
          meta.textContent = a.thumbs ? "👍 " + a.thumbs : "No votes yet";
        }
        const street = el.querySelector(".street");
        street.textContent = a.street ? "· " + a.street + (a.city ? ", " + a.city : "") : "";
      }
      el.querySelector(".pill-dist").textContent = dist.toFixed(1) + " mi";
      el.classList.toggle("pill-stale", !isFixedCam && Date.now() - (a.fa || a.t) > 45 * 60000);
    }

    // Keep DOM order matching nearest-first order, but only move nodes that
    // are actually out of place. Re-appending every pill on each GPS tick
    // restarts the entrance animation and makes the tray flash.
    let cursor = tray.firstElementChild;
    for (const el of desired) {
      if (el === cursor) {
        cursor = cursor.nextElementSibling;
        continue;
      }
      tray.insertBefore(el, cursor);
    }

    for (const [key, el] of pillEls) {
      if (nowIn.has(key) || el._dying) continue;
      el._dying = true;
      el.classList.add("out");
      el._outTimer = setTimeout(() => {
        el._dying = false;
        el._outTimer = null;
        if (el.parentNode) el.parentNode.removeChild(el);
        if (pillEls.get(key) === el) pillEls.delete(key);
      }, 190);
    }
    if (announce) {
      announcePolice(shown);
      announceFlights(shown);
      announceTraffic(shown);
      announceDriveSmarter(shown);
      announceKaltrix(shown);
    }
    lastPills = nowIn;
  }

  function policeSpeech(a, distMi) {
    if (a.src === "kaltrix") {
      const bits = [];
      if (a.band) bits.push(String(a.band) + " band");
      if (a.confidence != null) bits.push(Math.round(Number(a.confidence) || 0) + "% confidence");
      return "Police reported " + distMi.toFixed(1) + " miles ahead" +
        (bits.length ? ", " + bits.join(", ") : "") + ".";
    }
    const road = String(a.street || "").trim() || "UNKNOWN";
    const mins = Math.max(0, Math.round((Date.now() - (Number(a.t) || Date.now())) / 60000));
    const n = Math.max(0, Math.round(Number(a.thumbs) || 0));
    const votes = n > 0 ? n + (n === 1 ? " thumb up" : " thumbs up") : "UNCONFIRMED";
    return "Police reported " + distMi.toFixed(1) + " miles ahead on " + road + ", " +
      mins + " minutes ago, " + votes + ".";
  }

  function announcePolice(shown) {
    if (!S.pos) return;
    const fresh = [];
    for (const a of shown) {
      if (a.kind !== "police" || a.src === "kaltrix") continue;
      const key = pillKey(a);
      if (alertedPolice.has(key)) continue;
      const dist = hav(S.pos.lat, S.pos.lon, a.lat, a.lon) / 1.609344;
      if (dist > POLICE_ALERT_MI) continue;
      alertedPolice.add(key);
      fresh.push({ a, dist });
    }
    if (!fresh.length) return;
    fresh.sort((x, y) => x.dist - y.dist);
    if (S.sound) chime();
    if (S.voice) speakText(fresh.map((f) => policeSpeech(f.a, f.dist)).join(" "));
  }

  function trafficSpeech(a, distMi) {
    const road = String(a.street || "").trim() || "UNKNOWN";
    return "Traffic alert: " + titleFor(a) + " " + distMi.toFixed(1) + " miles ahead on " + road + ".";
  }

  function announceTraffic(shown) {
    if (!S.pos) return;
    const fresh = [];
    for (const a of shown) {
      if (a.kind !== "traffic") continue;
      const key = pillKey(a);
      if (alertedTraffic.has(key)) continue;
      const dist = hav(S.pos.lat, S.pos.lon, a.lat, a.lon) / 1.609344;
      if (dist > OTHER_ALERT_MI) continue;
      alertedTraffic.add(key);
      fresh.push({ a, dist });
    }
    if (!fresh.length) return;
    fresh.sort((x, y) => x.dist - y.dist);
    if (S.sound) chime();
    if (S.voice) speakText(fresh.map((f) => trafficSpeech(f.a, f.dist)).join(" "));
  }

  function flightSpeech(a, distMi) {
    const pct = Math.max(0, Math.round(Number(a.speedEnforcement) || 0));
    return "Suspicious aircraft above, " + distMi.toFixed(1) + " miles away, " + pct + "% confident.";
  }

  function announceFlights(shown) {
    if (!S.pos) return;
    const fresh = [];
    for (const a of shown) {
      if (a.kind !== "flight") continue;
      const key = String(a.hex || a.id || "").toLowerCase();
      if (!key || alertedFlights.has(key)) continue;
      const dist = hav(S.pos.lat, S.pos.lon, a.lat, a.lon) / 1.609344;
      if (dist > FLIGHT_ALERT_MI + 0.1) continue;
      alertedFlights.add(key);
      fresh.push({ a, dist });
    }
    if (!fresh.length) return;
    fresh.sort((x, y) => x.dist - y.dist);
    if (S.sound) chime();
    if (S.voice) speakText(fresh.map((f) => flightSpeech(f.a, f.dist)).join(" "));
  }

  function driveSmarterSpeech(a, distMi) {
    const kind = a.kind === "laser" ? "Laser alert" : "Radar alert";
    const band = a.kind === "radar" && a.sub ? bandLabel(a) : "";
    const pct = Math.max(0, Math.round(Number(a.confidence) || 0));
    const n = Math.max(1, Math.round(Number(a.confirmations) || 1));
    return kind + (band ? ", " + band : "") + ", " + distMi.toFixed(1) + " miles ahead, " +
      pct + "% confidence, " + n + (n === 1 ? " confirmation." : " confirmations.");
  }

  function announceDriveSmarter(shown) {
    if (!S.pos) return;
    const fresh = [];
    for (const a of shown) {
      if (a.src !== "drivesmarter") continue;
      if (a.kind !== "radar" && a.kind !== "laser") continue;
      if (String(a.sub || "").toUpperCase() === "POP" || Number(a.typeCode) === 504) continue;
      const key = pillKey(a);
      if (alertedEnforcement.has(key)) continue;
      const dist = hav(S.pos.lat, S.pos.lon, a.lat, a.lon) / 1.609344;
      if (dist > OTHER_ALERT_MI) continue;
      alertedEnforcement.add(key);
      fresh.push({ a, dist });
    }
    if (!fresh.length) return;
    fresh.sort((x, y) => x.dist - y.dist);
    if (S.sound) chime();
    if (S.voice) speakText(fresh.map((f) => driveSmarterSpeech(f.a, f.dist)).join(" "));
  }

  function kaltrixSpeech(a, distMi) {
    const kind = a.kind === "laser" ? "Laser alert" : "Radar alert";
    const band = a.kind === "radar" && a.sub ? bandLabel(a) : "";
    const pct = Math.max(0, Math.round(Number(a.confidence) || 0));
    const n = Math.max(1, Math.round(Number(a.confirmations) || 1));
    return kind + (band ? ", " + band : "") + ", " + distMi.toFixed(1) + " miles ahead, " +
      pct + "% confidence, " + n + (n === 1 ? " confirmation." : " confirmations.");
  }

  function announceKaltrix(shown) {
    if (!S.pos) return;
    const fresh = [];
    for (const a of shown) {
      if (a.src !== "kaltrix") continue;
      if (a.kind !== "radar" && a.kind !== "laser" && a.kind !== "police") continue;
      const key = pillKey(a);
      if (alertedKaltrix.has(key)) continue;
      const dist = hav(S.pos.lat, S.pos.lon, a.lat, a.lon) / 1.609344;
      const limitMi = a.kind === "police" ? POLICE_ALERT_MI : OTHER_ALERT_MI;
      if (dist > limitMi) continue;
      alertedKaltrix.add(key);
      fresh.push({ a, dist });
    }
    if (!fresh.length) return;
    fresh.sort((x, y) => x.dist - y.dist);
    if (S.sound) chime();
    if (S.voice) {
      speakText(fresh.map((f) => {
        const line = f.a.kind === "police" ? policeSpeech(f.a, f.dist) : kaltrixSpeech(f.a, f.dist);
        return line;
      }).join(" "));
    }
  }

  // Voice output. Tesla's Chromium exposes speechSynthesis but commonly has
  // no installed TTS voices, so speak() silently does nothing. Play the
  // announcement as an MP3 from Google Translate TTS through an
  // HTMLAudioElement (unlocked by the access-code gesture), then fall back
  // to speechSynthesis when audio playback or the network is unavailable.
  const TTS_HOSTS = [
    "https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=en&q=",
    "https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=en&q=",
  ];
  const TTS_SILENT_WAV = "data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA";
  const TTS_QUEUE_MAX = 8;
  let ttsQueue = [];
  let ttsBusy = false;
  let ttsAudio = null;
  let ttsUtterance = null;
  let ttsPrimed = false;
  let ttsPriming = false;
  let ttsGen = 0;
  let ttsCancelCurrent = null;

  function ttsEnsureAudio() {
    if (!ttsAudio) {
      ttsAudio = new Audio();
      ttsAudio.preload = "auto";
      ttsAudio.setAttribute("playsinline", "");
    }
    return ttsAudio;
  }

  function ttsChunks(text) {
    const s = String(text || "").replace(/\s+/g, " ").trim();
    if (!s) return [];
    const out = [];
    let rest = s;
    while (rest.length > 180) {
      let cut = rest.lastIndexOf(" ", 180);
      if (cut < 60) cut = 180;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
    return out;
  }

  function ttsNativeSpeak(text) {
    if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") return;
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.02;
      u.lang = "en-US";
      const voices = typeof speechSynthesis.getVoices === "function" ? speechSynthesis.getVoices() : [];
      const voice = voices.find((v) => /^en[-_]/i.test(String(v.lang || ""))) ||
        voices.find((v) => /english/i.test(String(v.name || "")));
      if (voice) u.voice = voice;
      ttsUtterance = u;
      speechSynthesis.speak(u);
    } catch (e) {  }
  }

  function ttsPlayText(text) {
    return new Promise((resolve) => {
      let hostIdx = 0;
      const audio = ttsEnsureAudio();
      const attempt = () => {
        let done = false;
        let startTimer = null;
        let endTimer = null;
        let cancel = null;
        const finish = (ok, cancelled) => {
          if (done) return;
          done = true;
          if (startTimer) { clearTimeout(startTimer); startTimer = null; }
          if (endTimer) { clearTimeout(endTimer); endTimer = null; }
          audio.onplaying = null;
          audio.onended = null;
          audio.onerror = null;
          if (ttsCancelCurrent === cancel) ttsCancelCurrent = null;
          if (cancelled) { resolve(false); return; }
          if (ok) { resolve(true); return; }
          if (hostIdx + 1 < TTS_HOSTS.length) {
            hostIdx++;
            attempt();
            return;
          }
          resolve(false);
        };
        cancel = () => {
          try { audio.pause(); } catch (e) {  }
          finish(false, true);
        };
        ttsCancelCurrent = cancel;
        try {
          audio.onplaying = () => {
            if (startTimer) { clearTimeout(startTimer); startTimer = null; }
          };
          audio.onended = () => finish(true);
          audio.onerror = () => finish(false);
          audio.muted = false;
          audio.src = TTS_HOSTS[hostIdx] + encodeURIComponent(text);
          const p = audio.play();
          if (p && typeof p.then === "function") p.catch(() => finish(false));
          startTimer = setTimeout(() => {
            try { audio.pause(); } catch (e) {  }
            finish(false);
          }, 7000);
          endTimer = setTimeout(() => {
            try { audio.pause(); } catch (e) {  }
            finish(false);
          }, 30000);
        } catch (e) {
          finish(false);
        }
      };
      attempt();
    });
  }

  async function ttsPlayNext() {
    if (ttsBusy) return;
    const text = ttsQueue.shift();
    if (!text) return;
    const gen = ttsGen;
    ttsBusy = true;
    ttsNowUrgent = !!ttsUrgentText && ttsUrgentText.replace(/\s+/g, " ").includes(text);
    const ok = await ttsPlayText(text);
    if (gen !== ttsGen) return;
    ttsBusy = false;
    if (!ok) ttsNativeSpeak(text);
    if (ttsQueue.length) setTimeout(ttsPlayNext, ok ? 35 : 0);
  }

  function speakText(text) {
    if (!S.voice) return;
    for (const chunk of ttsChunks(text)) ttsQueue.push(chunk);
    while (ttsQueue.length > TTS_QUEUE_MAX) ttsQueue.shift();
    ttsPlayNext();
  }

  // Live Ka from the detector: say it now, dropping whatever map
  // announcement is playing or queued rather than waiting behind it. Never
  // cuts off another Ka callout: a tracked signal's frequency wanders, and
  // each new reading would otherwise interrupt the one being spoken.
  let ttsUrgentText = "";
  let ttsNowUrgent = false;

  function speakUrgent(text) {
    if (!S.voice) return;
    const speaking = ttsBusy || ("speechSynthesis" in window && speechSynthesis.speaking);
    if (speaking && ttsNowUrgent) {
      ttsQueue = []; // Only the newest reading is worth saying next.
    } else {
      ttsStop();
    }
    ttsUrgentText = text;
    speakText(text);
  }

  function ttsStop() {
    ttsGen++;
    ttsQueue = [];
    if (ttsCancelCurrent) {
      const cancel = ttsCancelCurrent;
      ttsCancelCurrent = null;
      try { cancel(); } catch (e) {  }
    }
    if (ttsAudio) {
      try { ttsAudio.pause(); } catch (e) {  }
    }
    ttsBusy = false;
    try { if ("speechSynthesis" in window) speechSynthesis.cancel(); } catch (e) {  }
  }

  // Called from the first user gesture (code entry / touch) so the car
  // browser allows audio playback for later alert announcements.
  function primeVoice() {
    if (ttsPrimed || ttsPriming) return;
    ttsPriming = true;
    try {
      // Unlock the same <audio> element that ttsPlayText will later reuse;
      // some car browsers only permit playback on an element that has
      // already been started inside a user gesture.
      const a = ttsEnsureAudio();
      a.muted = true;
      const ok = () => {
        ttsPriming = false;
        ttsPrimed = true;
        if (a.src === TTS_SILENT_WAV) {
          try { a.pause(); } catch (e) {  }
        }
        a.muted = false;
      };
      const fail = () => { ttsPriming = false; a.muted = false; };
      a.src = TTS_SILENT_WAV;
      const p = a.play();
      if (p && typeof p.then === "function") p.then(ok).catch(fail);
      else ok();
    } catch (e) {
      ttsPriming = false;
    }
    try {
      if ("speechSynthesis" in window && typeof speechSynthesis.getVoices === "function") {
        speechSynthesis.getVoices();
      }
    } catch (e) {  }
  }

  function chime() {
    try {
      if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        audioCtx = new Ctx();
      }
      if (audioCtx.state === "suspended") audioCtx.resume();
      const t0 = audioCtx.currentTime;
      [880, 1174].forEach((f, i) => {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        o.type = "sine";
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0 + i * 0.16);
        g.gain.exponentialRampToValueAtTime(0.18, t0 + i * 0.16 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.16 + 0.16);
        o.connect(g).connect(audioCtx.destination);
        o.start(t0 + i * 0.16);
        o.stop(t0 + i * 0.16 + 0.18);
      });
    } catch (e) {  }
  }

  function updateCounts() {
    $("countPolice").textContent = policeItems().length;
    $("countTraffic").textContent = trafficItems().length;
    let cams = 0;
    const b = map ? map.getBounds().pad(0.15) : null;
    if (S.cams && S.cams.cams) {
      if (b) {
        for (const c of S.cams.cams) {
          if (b.contains([c[0], c[1]])) cams++;
        }
      }
    }
    if (S.layers.ds) {
      for (const c of defenderItems()) {
        if (!b || b.contains([c.lat, c.lon])) cams++;
      }
    }
    if (S.kx && Array.isArray(S.kx.cams)) {
      for (const c of S.kx.cams) {
        const flags = c[2];
        if ((flags & 1) && !S.layers.speed) continue;
        if ((flags & 2) && !S.layers.red) continue;
        if (!b || b.contains([c[0], c[1]])) cams++;
      }
    }
    $("countCams").textContent = cams;
  }

  function setBannerLink(text, href, handler) {
    const link = $("coverageLink");
    if (!link) return;
    link.textContent = text;
    link.href = href;
    link.onclick = handler || null;
    if (handler) {
      link.target = "_self";
      link.removeAttribute("rel");
    } else {
      link.target = "_blank";
      link.rel = "noopener";
    }
  }

  function updateCoverageBanner() {
    const banner = $("coverageBanner");
    if (!banner) return;
    const setBanner = (on) => {
      banner.hidden = !on;
      document.body.classList.toggle("has-banner", on);
    };

    if (!WORKER_URL) {
      setBanner(true);
      $("coverageText").textContent = "Not configured.";
      setBannerLink("", "#", null);
      return;
    }
    if (!S.pos) { setBanner(false); return; }

    if (S.fetchError) {
      setBanner(true);
      const prefix = S.feedAt ? "Showing data from " + ageShort(Date.now() - S.feedAt) + ". " : "";
      const detail = shortError(S.errorCode, S.fetchError);
      $("coverageText").textContent = prefix + "Refresh failed: " + detail + ". Retrying every 30 s.";
      setBannerLink("Retry", "#", (e) => {
        e.preventDefault();
        if (!S.fetching) loadFeed();
      });
      return;
    }
    setBanner(false);
  }

  function rebuildAll() {
    rebuildAlerts();
    refreshTraffic();
    updateCounts();
    updatePills(true);
    updateCoverageBanner();
    updateSourceUI();
    refreshCameras();
    updateLive();
    updateSourceStatus();
  }

  function setSource(src) {
    if (!SOURCES.includes(src) || src === S.source) {
      updateSourceUI();
      return;
    }

    S.source = src;
    store("src", src);
    activeRequest++;
    if (activeController) activeController.abort();
    activeController = null;
    S.fetching = false;
    S.feed = null;
    S.feedAt = 0;
    S.fetchError = null;
    S.errorCode = null;
    S.lastFetchCenter = null;
    S.lastFetchStart = 0;
    alertedPolice.clear();
    alertedTraffic.clear();
    alertedEnforcement.clear();
    lastPills = new Set();
    updateSourceUI();
    rebuildAll();
    loadFeed();
  }

  function updateSourceUI() {
    document.querySelectorAll("#sourceSeg button").forEach((b) => {
      b.classList.toggle("on", b.dataset.src === S.source);
      b.setAttribute("aria-checked", b.dataset.src === S.source ? "true" : "false");
    });
    const note = $("sourceNote");
    if (note) note.textContent = "";

    $("tgPolice").checked = S.layers.police;
    $("tgTraffic").checked = S.layers.traffic;
    $("tgSpeed").checked = S.layers.speed;
    $("tgRed").checked = S.layers.red;
    $("tgDS").checked = S.layers.ds;
    $("tgV1").checked = S.layers.v1;
    $("tgSound").checked = S.sound;
    $("tgVoice").checked = S.voice;
    document.querySelectorAll("#radiusSeg button").forEach((b) => {
      b.classList.toggle("on", Number(b.dataset.mi) === S.radiusMi);
      b.setAttribute("aria-checked", Number(b.dataset.mi) === S.radiusMi ? "true" : "false");
    });

  }

  function openSheet() {
    $("sheet").hidden = false;
    $("sheetBackdrop").hidden = false;
    updateSourceUI();
  }
  function closeSheet() {
    $("sheet").hidden = true;
    $("sheetBackdrop").hidden = true;
  }

  function setLayer(name, on) {
    S.layers[name] = on;
    store("l." + name, on ? "1" : "0");
    if (name === "speed" || name === "red") {
      refreshCameras();
      if (on && S.pos) loadKaltrixCameras(S.pos);
    }
    rebuildAlerts();
    updatePills(true);
    updateCounts();
    updateV1Panel();
    updateSourceStatus();
  }

  function setRadius(mi) {
    S.radiusMi = mi === 3 ? 3 : FETCH_RADIUS_MI;
    store("radius", S.radiusMi);
    if (radiusCircle) radiusCircle.setRadius(S.radiusMi * MI);
    kxSendSubscribe(false);
    updateSourceUI();
    updatePills(true);
  }

  function bindUI() {
    $("btnLayers").onclick = openSheet;
    $("btnCloseSheet").onclick = closeSheet;
    $("sheetBackdrop").onclick = closeSheet;
    $("btnLocate").onclick = () => {
      if (S.pos) {
        S.follow = true;
        map.setView([S.pos.lat, S.pos.lon], Math.max(map.getZoom(), 14), { animate: true });
        toast("Centered on your position.");
      }
      startGPS(false);
    };
    $("btnNight").onclick = () => {
      S.night = !S.night;
      store("night", S.night ? "night" : "day");
      setBaseLayer();
      setBaseLayerTheme();
    };
    $("btnFull").onclick = () => {
      if (!document.fullscreenElement) {
        (document.documentElement.requestFullscreen || function () {}).call(document.documentElement);
      } else {
        document.exitFullscreen && document.exitFullscreen();
      }
    };

    $("zoomIn").onclick = () => map.zoomIn(1);
    $("zoomOut").onclick = () => map.zoomOut(1);

    document.addEventListener("click", (e) => {
      const btn = e.target && e.target.closest ? e.target.closest("[data-v1-act='mute']") : null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      // Touch and mouse already acted on pointerdown; detail 0 is a keyboard press.
      if (e.detail === 0 || !window.PointerEvent) v1SendMute();
    });
    // Act the moment the finger lands instead of when it lifts.
    $("v1MuteBig").addEventListener("pointerdown", (e) => {
      if (e.isPrimary && e.button === 0) v1SendMute();
    });

    document.querySelectorAll("#sourceSeg button").forEach((b) => {
      b.onclick = () => setSource(b.dataset.src);
    });
    document.querySelectorAll("#radiusSeg button").forEach((b) => {
      b.onclick = () => setRadius(Number(b.dataset.mi));
    });

    $("tgPolice").onchange = (e) => setLayer("police", e.target.checked);
    $("tgTraffic").onchange = (e) => setLayer("traffic", e.target.checked);
    $("tgSpeed").onchange = (e) => setLayer("speed", e.target.checked);
    $("tgRed").onchange = (e) => setLayer("red", e.target.checked);
    $("tgDS").onchange = (e) => setLayer("ds", e.target.checked);
    $("tgV1").onchange = (e) => setLayer("v1", e.target.checked);
    $("tgLocal").checked = S.local.on;
    $("localCode").value = S.local.code;
    $("tgLocal").onchange = (e) => {
      S.local.on = e.target.checked;
      store("local", S.local.on ? "1" : "0");
      v1LinkStart();
    };
    $("localCode").onchange = (e) => {
      S.local.code = window.V1Local ? V1Local.cleanCode(e.target.value) : "";
      e.target.value = S.local.code;
      store("local.code", S.local.code);
      v1LinkStart();
    };
    setInterval(v1LinkStatus, 1000);
    $("tgSound").onchange = (e) => { S.sound = e.target.checked; store("sound", S.sound ? "1" : "0"); if (S.sound) chime(); };
    $("tgVoice").onchange = (e) => {
      S.voice = e.target.checked;
      store("voice", S.voice ? "1" : "0");
      if (!S.voice) ttsStop();
    };

    document.querySelectorAll("[data-jump]").forEach((b) => {
      b.onclick = () => {
        const kind = b.dataset.jump;
        if (kind === "cameras") {
          const c = nearestCamera();
          if (!c) { toast("No cameras."); return; }
          S.follow = false;
          map.setView([c[0], c[1]], Math.max(map.getZoom(), 16));
          return;
        }
        const items = kind === "police" ? policeItems() : trafficItems();
        if (!items.length) {
          toast(kind === "police" ? "None." : "None.");
          return;
        }
        let target = items[0];
        if (S.pos) {
          const p = S.pos;
          target = items.slice().sort((a, c) => hav(p.lat, p.lon, a.lat, a.lon) - hav(p.lat, p.lon, c.lat, c.lon))[0];
        }
        S.follow = false;
        map.setView([target.lat, target.lon], Math.max(map.getZoom(), 13));
      };
    });

    document.addEventListener("pointerdown", () => {
      primeVoice();
      if (!audioCtx) chime();
    }, { once: true, capture: true });
    document.addEventListener("keydown", primeVoice, { once: true, capture: true });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      v1MqttKick();
      if (v1Link) v1Link.kick();
      v1Refresh();
      if (!S.kx.ws) kxEnsureStarted();
      else kxSendSubscribe(true);
      if (!S.pos) return;
      if (Date.now() - S.lastFetchStart >= REFRESH_MS - 1000) loadFeed();
      if (WORKER_URL && !v1InFlight) loadV1();
    });
    window.addEventListener("online", () => {
      v1MqttKick();
      if (!S.kx.ws) kxEnsureStarted();
      else kxSendSubscribe(true);
      if (S.pos) loadFeed();
    });
    window.addEventListener("pageshow", () => {
      v1MqttKick();
      v1Refresh();
    });
    window.addEventListener("focus", () => {
      v1MqttKick();
    });

    if (URL_PARAMS.get("demo") === "1") setTimeout(toggleDemo, 800);
  }

  function start() {
    if (started) return;
    started = true;
    initMap();
    bindUI();
    updateLocationCard();

    if (!S.pos) {
      const fallback = { lat: 32.5093, lon: -92.1193 };
      map.setView([fallback.lat, fallback.lon], 12);
    } else {
      youMarker.addTo(map);
      radiusCircle.addTo(map);
      map.setView([S.pos.lat, S.pos.lon], 14);
    }

    loadCams();
    updateSourceUI();
    updateLive();
    updateCoverageBanner();
    startV1Poll();

    if (S.pos) loadFeed();
    startGPS(true);

    setInterval(() => {
      if (S.pos) loadFeed();
      if (!S.cams || Date.now() - S.camsAt > 24 * 3600 * 1000) loadCams();
    }, REFRESH_MS);

    setInterval(() => {
      updateLive();
      updateCoverageBanner();
      updateSourceUI();
      v1Refresh();
      lockoutPublishPosition(false);
      kxSendSubscribe(false);
      rebuildAlerts();
      if (S.pos) updatePills(false);
    }, 5000);

    setInterval(lockoutPublishPosition, 2500);
  }

  function boot() {
    const gate = $("codeGate");
    const input = $("codeInput");
    const btn = $("codeBtn");
    const err = $("codeErr");
    if (!gate || !input || !btn) { start(); return; }
    const tryUnlock = () => {
      if (String(input.value || "").trim() === GATE_CODE) {
        err.textContent = "";
        gate.hidden = true;
        primeVoice();
        start();
        return;
      }
      err.textContent = "Incorrect code. Try again.";
      input.value = "";
      input.focus();
      const card = gate.querySelector(".code-card");
      if (card) {
        card.classList.remove("shake");
        void card.offsetWidth;
        card.classList.add("shake");
      }
    };
    input.addEventListener("input", () => {
      input.value = input.value.replace(/\D/g, "").slice(0, 4);
      err.textContent = "";
      if (input.value.length === 4) tryUnlock();
    });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") tryUnlock(); });
    btn.addEventListener("click", tryUnlock);
    input.focus();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
