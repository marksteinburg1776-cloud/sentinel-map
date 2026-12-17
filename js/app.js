/* Sentinel Map - on-demand live map for police, traffic, camera and LEO flight
   alerts. Every open map asks the Cloudflare Worker (worker/worker.js) for
   alerts within 5 miles of the shown position, from the one selected Waze
   source, plus the built-in gMaps/Apple traffic layers, and repeats every 30
   seconds; the LEO flight tracker checks a 10-mile radius every 60 seconds.
   Nothing is scheduled or prefetched. */

(function () {
  "use strict";

  const URL_PARAMS = new URLSearchParams(location.search);
  const CAMS_URL = "data/cameras-us.json";
  const WORKER_URL = String(
    URL_PARAMS.get("worker") ||
    (window.SENTINEL_CONFIG && window.SENTINEL_CONFIG.workerUrl) ||
    ""
  ).replace(/\/+$/, "");
  const MI = 1609.344;
  const FETCH_RADIUS_MI = 5;
  const POLICE_ALERT_MI = 3;
  const FLIGHT_ALERT_MI = 10;
  const REFRESH_MS = 30000;
  const FLIGHT_REFRESH_MS = 60000;
  const STORE = "sentinel.v1.";
  const SOURCES = ["trafficjson", "wzsabre"];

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
  };

  const SRC_LABEL = {
    trafficjson: "wzTesla",
    wzsabre: "wzSabre",
    gmaps: "gMaps",
    applemaps: "Apple",
    leoflights: "LEO flights",
    excam: "ExCam",
  };

  const $ = (id) => document.getElementById(id);

  const savedSrc = localStorage.getItem(STORE + "src");
  const savedRadius = Number(localStorage.getItem(STORE + "radius") || FETCH_RADIUS_MI);
  const S = {
    feed: null,
    feedAt: 0,
    fetchError: null,
    errorCode: null,
    fetching: false,
    lastFetchStart: 0,
    lastFetchCenter: null,
    // Built-in traffic layers (always on, never selectable sources).
    gmaps: { data: null, at: 0, error: null, fetching: false, center: null },
    apple: { data: null, at: 0, error: null, fetching: false, center: null },
    // On-demand LEO flight tracker (10-mile radius, refreshed every 60 s).
    flights: { data: null, at: 0, error: null, fetching: false, center: null, lastAttempt: 0 },
    cams: null,
    camsAt: 0,
    camsError: false,
    pos: null,
    follow: true,
    armSetLoc: false,
    source: SOURCES.includes(savedSrc) ? savedSrc : "trafficjson",
    radiusMi: savedRadius === 3 ? 3 : FETCH_RADIUS_MI,
    night: localStorage.getItem(STORE + "night") !== "day",
    layers: {
      police: localStorage.getItem(STORE + "l.police") !== "0",
      traffic: localStorage.getItem(STORE + "l.traffic") !== "0",
      speed: localStorage.getItem(STORE + "l.speed") !== "0",
      red: localStorage.getItem(STORE + "l.red") !== "0",
    },
    sound: localStorage.getItem(STORE + "sound") !== "0",
    voice: localStorage.getItem(STORE + "voice") === "1",
    demo: null,
    demoAngle: 0,
  };

  let map, youMarker, radiusCircle, alertLayer, cameraLayer, trafficLayer;
  let alertMarkers = [];
  let gmapsController = null;
  let gmapsRequest = 0;
  let appleController = null;
  let appleRequest = 0;
  let flightsController = null;
  let flightsRequest = 0;
  let pillEls = new Map();
  let lastPills = new Set();
  let alertedPolice = new Set();
  let alertedFlights = new Set();
  let audioCtx = null;
  let activeController = null;
  let activeRequest = 0;
  let fetchDebounce = null;
  let moveTimer = null;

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

  const titleFor = (a) => {
    if (a.kind === "flight") {
      const name = a.tail || a.callsign || (a.hex ? String(a.hex).toUpperCase() : "");
      return "Suspicious aircraft" + (name ? " · " + name : "");
    }
    if (a.kind === "police") return TYPE_LABEL[a.sub] || "Police reported";
    if (a.kind === "camera") return "Mobile camera";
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
    try { localStorage.setItem(STORE + k, String(v)); } catch (e) { /* private mode */ }
  }

  /* ------------------------------------------------------------- map setup */

  // Esri's world canvas tiles are free and keyless, and stay readable on a car
  // screen. Labels ride in a separate reference layer so the map keeps names
  // at every zoom.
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

    map.on("click", onMapClick);
    map.on("moveend zoomend", () => {
      scheduleCameraRefresh();
      scheduleAlertRefresh();
    });
    map.on("dragstart", () => { S.follow = false; });

    // You marker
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

  function onMapClick(e) {
    if (S.armSetLoc) {
      S.armSetLoc = false;
      $("btnSetLoc").classList.remove("on");
      setPosition(e.latlng.lat, e.latlng.lng, null, "manual");
      S.follow = false;
      toast("Location set. Tap Set location again to move it.");
      return;
    }
  }

  /* ------------------------------------------------------------- position */

  function setPosition(lat, lon, accuracy, source) {
    S.pos = { lat, lon, acc: accuracy, src: source };
    store("pos", JSON.stringify({ lat, lon, acc: accuracy }));
    if (!youMarker) return;
    youMarker.setLatLng([lat, lon]);
    if (!map.hasLayer(youMarker)) youMarker.addTo(map);
    radiusCircle.setLatLng([lat, lon]);
    radiusCircle.setRadius(S.radiusMi * MI);
    if (!map.hasLayer(radiusCircle)) radiusCircle.addTo(map);

    if (S.follow) map.panTo([lat, lon], { animate: true, duration: 0.5 });

    updateLocationCard();
    updatePills(true);
    updateCounts();
    runCollision();
    schedulePositionFetch(source === "manual");
  }

  // Fetch only when there is a position and only if we have no feed yet, moved
  // enough to matter, or the user just placed themselves somewhere new.
  function schedulePositionFetch(force) {
    if (!S.pos || !WORKER_URL) {
      updateLive();
      updateCoverageBanner();
      return;
    }
    const moved = S.lastFetchCenter
      ? hav(S.lastFetchCenter.lat, S.lastFetchCenter.lon, S.pos.lat, S.pos.lon) / MI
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
      if (!S.lastFetchStart || now - S.lastFetchStart < 8000) return;
    }
    clearTimeout(fetchDebounce);
    fetchDebounce = setTimeout(() => {
      fetchDebounce = null;
      loadFeed();
    }, force ? 40 : 300);
  }

  function updateLocationCard() {
    if (!S.pos) {
      $("locTitle").textContent = "Location unknown";
      $("locSub").textContent = "Allow location, or tap Set location";
      $("locIcon").classList.add("manual");
      return;
    }
    const labels = { gps: "GPS", manual: "Manual position", saved: "Last known", url: "From link", demo: "Demo drive" };
    $("locTitle").textContent = labels[S.pos.src] || "Location";
    const acc = S.pos.acc ? " · ±" + Math.round(S.pos.acc) + " m" : "";
    $("locSub").textContent = S.pos.lat.toFixed(4) + ", " + S.pos.lon.toFixed(4) + acc;
    $("locIcon").classList.toggle("manual", S.pos.src !== "gps");
  }

  function startGPS() {
    if (!navigator.geolocation) {
      toast("This browser has no geolocation. Use Set location.");
      return;
    }
    toast("Requesting location…");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        S.follow = true;
        setPosition(p.coords.latitude, p.coords.longitude, p.coords.accuracy, "gps");
        toast("Following your location.");
        navigator.geolocation.watchPosition(
          (q) => setPosition(q.coords.latitude, q.coords.longitude, q.coords.accuracy, "gps"),
          () => {},
          { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 }
        );
      },
      (err) => {
        const msg = err.code === 1
          ? "Location permission denied. Tap Set location, or open this page on a phone."
          : "Location unavailable. Tap Set location to place yourself.";
        toast(msg, 5000);
        $("locSub").textContent = msg;
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
    );
  }

  function toggleDemo() {
    if (S.demo) {
      clearInterval(S.demo);
      S.demo = null;
      $("btnDemo").classList.remove("on");
      $("btnDemo").textContent = "Demo drive";
      toast("Demo drive stopped.");
      return;
    }
    if (!S.pos) {
      const c = map.getCenter();
      setPosition(c.lat, c.lng, null, "demo");
    }
    S.follow = true;
    S.demoAngle = 0;
    $("btnDemo").classList.add("on");
    $("btnDemo").textContent = "Stop demo";
    toast("Demo drive: moving around a 2-mile loop.");
    S.demo = setInterval(() => {
      if (!S.pos) return;
      const r = 2.0 / 69; // ~2 miles in degrees latitude
      S.demoAngle += 0.012;
      const lat = S.pos.lat + r * Math.cos(S.demoAngle);
      const lon = S.pos.lon + (r / Math.max(0.25, Math.cos((S.pos.lat * Math.PI) / 180))) * Math.sin(S.demoAngle);
      setPosition(lat, lon, null, "demo");
    }, 1000);
  }

  /* ------------------------------------------------------------- data load */

  async function loadFeed() {
    if (!WORKER_URL || !S.pos) { updateLive(); return; }
    const center = { lat: S.pos.lat, lon: S.pos.lon };
    // The built-in traffic layers refresh on the same on-demand cycle,
    // independent of which Waze source is selected (and even if that fails).
    loadGmaps(center);
    loadApple(center);
    // LEO flights self-throttle to once every 60 s on this on-demand cycle.
    loadFlights(center);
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
      try { data = await res.json(); } catch (e) { /* not JSON */ }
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
    } finally {
      clearTimeout(timeout);
      if (reqId === activeRequest) {
        S.fetching = false;
        activeController = null;
        rebuildAll();
      }
    }
  }

  async function loadGmaps(center) {
    if (!WORKER_URL || !center) { updateSourceStatus(); return; }
    if (S.gmaps.fetching) {
      const cur = S.gmaps.center;
      const moved = cur ? hav(cur.lat, cur.lon, center.lat, center.lon) / MI : Infinity;
      if (moved > 0.75) {
        gmapsRequest++;
        if (gmapsController) gmapsController.abort();
        gmapsController = null;
        S.gmaps.fetching = false;
      } else {
        return;
      }
    }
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
      try { data = await res.json(); } catch (e) { /* not JSON */ }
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
      refreshTraffic();
    } catch (e) {
      if (reqId !== gmapsRequest) return;
      S.gmaps.error = (e && e.message) || "network";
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
      const moved = cur ? hav(cur.lat, cur.lon, center.lat, center.lon) / MI : Infinity;
      if (moved > 0.75) {
        appleRequest++;
        if (appleController) appleController.abort();
        appleController = null;
        S.apple.fetching = false;
      } else {
        return;
      }
    }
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
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      if (reqId !== appleRequest) return;
      if (!res.ok || !data || !data.ok || !Array.isArray(data.traffic)) {
        throw new Error((data && (data.message || data.error)) || ("Apple backend returned HTTP " + res.status));
      }
      S.apple.data = {
        traffic: data.traffic,
        heavy: Number(data.heavy) || 0,
        slow: Number(data.slow) || 0,
      };
      S.apple.at = Date.now();
      S.apple.error = null;
      refreshTraffic();
    } catch (e) {
      if (reqId !== appleRequest) return;
      S.apple.error = (e && e.message) || "network";
    } finally {
      clearTimeout(timeout);
      if (reqId === appleRequest) {
        S.apple.fetching = false;
        appleController = null;
        updateSourceStatus();
      }
    }
  }

  // LEO flight tracker: spectrenav.com/leoflights via the worker. Polls at
  // most once every 60 s while the page is open, for a 10-mile radius around
  // the visitor (independent of the 3/5-mile police pill radius). Aircraft
  // flagged by the feed (speed enforcement >= 50% or road proximity >= 85%)
  // come back as pill-ready alerts; failures never touch Waze or the traffic
  // layers.
  async function loadFlights(center) {
    if (!WORKER_URL || !center) { updateSourceStatus(); return; }
    const f = S.flights;
    const now = Date.now();
    if (f.fetching) {
      const cur = f.center;
      const moved = cur ? hav(cur.lat, cur.lon, center.lat, center.lon) / MI : Infinity;
      if (moved > 2) {
        flightsRequest++;
        if (flightsController) flightsController.abort();
        flightsController = null;
        f.fetching = false;
      } else {
        return;
      }
    }
    const movedSince = f.center ? hav(f.center.lat, f.center.lon, center.lat, center.lon) / MI : Infinity;
    if (f.at && !f.error && now - f.at < FLIGHT_REFRESH_MS - 5000 && movedSince < 1) return;
    if (!f.at && f.lastAttempt && now - f.lastAttempt < 10000) return;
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
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      if (reqId !== flightsRequest) return;
      if (!res.ok || !data || !data.ok || !Array.isArray(data.alerts)) {
        throw new Error((data && (data.message || data.error)) || ("LEO flights backend returned HTTP " + res.status));
      }
      f.data = {
        alerts: data.alerts,
        scanned: Number(data.scanned) || 0,
        flagged: Number(data.flagged) || 0,
        radiusMi: Number(data.radiusMi) || FLIGHT_ALERT_MI,
      };
      f.at = Date.now();
      f.error = null;
      f.center = center;
      rebuildAll();
    } catch (e) {
      if (reqId !== flightsRequest) return;
      f.error = (e && e.message) || "network";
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

  // Paint the built-in traffic road segments (gMaps + Apple): heavy = red,
  // moderate/slow = orange. These are road highlights, never pins or pills.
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
      case "quota": return "Waze rate limit; retrying";
      case "timeout": return "live backend timed out";
      case "bad_source": return "unknown source";
      case "bad_position": return "bad location";
      case "upstream": {
        const m = String(message || "").trim();
        return m && m !== "upstream" ? "Waze upstream error (" + m.slice(0, 90) + ")" : "Waze upstream error";
      }
      case "network": return "cannot reach live backend";
      default: {
        const m = String(message || "").trim();
        return m ? m.slice(0, 100) : "unknown error";
      }
    }
  }

  // Corner connection pills: the selected Waze source (police + traffic), the
  // built-in gMaps and Apple traffic layers, the LEO flight tracker (all always
  // on), and ExCam when shown.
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
    return sourceChip(lvl, "Apple", desc, "apple");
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
    html += flightsChip();
    if (S.layers.speed || S.layers.red) {
      if (S.cams && S.cams.cams) {
        html += sourceChip("ok", "ExCam", S.cams.cams.length.toLocaleString("en-US") + " cams", "cameras");
      } else if (S.camsError) {
        html += sourceChip("off", "ExCam", "unavailable", "cameras");
      } else {
        html += sourceChip("warn", "ExCam", "loading…", "cameras");
      }
    }
    box.innerHTML = html;
  }

  function updateLive() {
    updateSourceStatus();
    if (!WORKER_URL) { setLive("off", "On-demand backend not configured"); return; }
    if (!S.pos) { setLive("warn", "Waiting for location"); return; }
    if (S.fetching && !S.feed) { setLive("warn", "Fetching within 5 mi…"); return; }
    if (S.fetchError) {
      if (S.feed && S.feedAt) setLive("warn", "Refresh failed · showing " + ageShort(Date.now() - S.feedAt));
      else setLive("off", "No live data · retrying");
      return;
    }
    if (!S.feed || !S.feedAt) { setLive("warn", "Waiting for first fetch…"); return; }
    const age = Math.max(0, Date.now() - S.feedAt);
    if (S.fetching) setLive("ok", "Live · 5 mi · refreshing…");
    else if (age < 50000) setLive("ok", "Live · 5 mi · updated " + ageShort(age));
    else if (age < 300000) setLive("warn", "Live · 5 mi · updated " + ageShort(age));
    else setLive("off", "Data is " + ageShort(age) + " old");
  }

  function setLive(kind, text) {
    const dot = $("liveDot");
    dot.className = "live-dot " + (kind === "ok" ? "on" : kind === "warn" ? "warn" : kind === "off" ? "off" : "");
    $("liveText").textContent = text;
  }

  /* ------------------------------------------------------------- selectors */

  function policeItems() {
    if (!S.feed) return [];
    return S.feed.alerts.filter((a) => a.kind === "police");
  }

  function trafficItems() {
    if (!S.feed) return [];
    const byId = new Map();
    for (const a of S.feed.alerts) {
      if (a.kind !== "traffic" || byId.has(a.id)) continue;
      byId.set(a.id, a);
    }
    const list = Array.from(byId.values()).sort((a, b) => (b.t || 0) - (a.t || 0));
    // Waze often repeats the same hazard/jam a few metres apart. Never stack
    // two traffic pins on one spot.
    const kept = [];
    for (const a of list) {
      const twin = kept.some((k) => k.cls === a.cls && k.sub === a.sub &&
        hav(k.lat, k.lon, a.lat, a.lon) < 0.25);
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

  // Flagged LEO aircraft from the on-demand SpectreNav flight feed (always on,
  // independent of the selected Waze source and Waze layer toggles).
  function flightItems() {
    const f = S.flights;
    return f && f.data && Array.isArray(f.data.alerts) ? f.data.alerts : [];
  }

  function itemSource(a) {
    return SRC_LABEL[a.src] || SRC_LABEL[S.source] || "Waze";
  }

  function sourceNote() {
    return S.source === "trafficjson"
      ? "wzTesla (Traffic.json): one wide 5-mile MapDisplayed viewport per request. Fewer Waze queries; closer to the original template."
      : "wzSabre: five shrinking viewports inside the same 5 miles, merged add/remove deltas. Denser detail, more Waze queries.";
  }

  /* ------------------------------------------------------------- markers */

  const PIN_SVG = {
    police: '<svg viewBox="0 0 24 24"><path d="M12 2l8 3.6v6.6c0 4.9-3.3 8.4-8 9.8-4.7-1.4-8-4.9-8-9.8V5.6z" fill="currentColor"/><circle cx="12" cy="11.4" r="2.6" fill="rgba(0,0,0,.45)"/></svg>',
    traffic: '<svg viewBox="0 0 24 24"><path d="M12 3l10 18H2z" fill="currentColor"/><path d="M12 9v5" stroke="#161008" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="17.6" r="1.2" fill="#161008"/></svg>',
    camera: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="12" height="10" rx="2" fill="currentColor"/><path d="M15 10l6-3v10l-6-3z" fill="currentColor"/></svg>',
    flight: '<svg viewBox="0 0 24 24"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z" fill="currentColor"/></svg>',
  };

  function pinFor(a) {
    let cls = a.kind === "flight" ? "flight" : a.kind === "police" ? "police" : a.kind === "traffic" ? "traffic" : "cam";
    if (a.sub === "POLICE_HIDING") cls += " hiding";
    if (a.sub === "POLICE_WITH_MOBILE_CAMERA") cls += " mobile";
    if (a.sub === "ACCIDENT_MAJOR" || a.sub === "ROAD_CLOSED_EVENT") cls += " major";
    return L.divIcon({
      className: "",
      html: '<div class="pin ' + cls + '">' + PIN_SVG[a.kind] + "</div>",
      iconSize: [30, 30],
      iconAnchor: [15, 15],
      popupAnchor: [0, -16],
    });
  }

  function alertItems() {
    const list = [];
    list.push(...flightItems());
    if (S.layers.police) list.push(...policeItems());
    if (S.layers.traffic) list.push(...trafficItems());
    list.push(...wazeCameraItems());
    return list;
  }

  // Only pins inside the viewport become DOM nodes, capped so a Tesla browser
  // stays smooth even with a nationwide feed loaded.
  const MARKER_LIMIT = 340;

  function rebuildAlerts() {
    if (!alertLayer || !map) return;
    alertLayer.clearLayers();
    alertMarkers = [];
    if (!S.feed) { updateCounts(); return; }

    const bounds = map.getBounds().pad(0.2);
    const center = map.getCenter();
    const prio = (a) => (a.kind === "flight" ? 0 : a.kind === "police" ? 1 : a.kind === "traffic" ? 2 : 3);
    const cands = alertItems().filter((a) => bounds.contains([a.lat, a.lon]));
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
    const priority = (a) => (a.kind === "flight" ? 0 : a.kind === "police" ? 1 : a.kind === "traffic" ? 2 : 3);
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
    } else {
      html = '<div class="popup"><b>' + esc(titleFor(a)) + "</b><br>" +
        esc(itemSource(a)) + (dist != null ? " · " + (dist / 1.609344).toFixed(1) + " mi" : "") +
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

  /* ------------------------------------------------------------- cameras */

  function cameraColor(flags) {
    if (flags & 2) return { color: "#f05252", fillColor: "#f05252" };
    return { color: "#fbbf24", fillColor: "#fbbf24" };
  }

  function refreshCameras() {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      if (!cameraLayer || !map) return;
      cameraLayer.clearLayers();
      if (!S.cams || !S.cams.cams) return;
      if (!S.layers.speed && !S.layers.red) return;

      const bounds = map.getBounds().pad(0.15);
      const center = map.getCenter();
      const pts = [];
      const alertPts = alertMarkers.map((m) => map.latLngToContainerPoint(m.getLatLng()));
      for (const c of S.cams.cams) {
        const flags = c[2];
        const speed = !!(flags & 1);
        const red = !!(flags & 2);
        if (speed && !S.layers.speed) continue;
        if (red && !S.layers.red) continue;
        const lat = c[0], lon = c[1];
        if (!bounds.contains([lat, lon])) continue;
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
          '<small>Source: ExCam (wzSabre)</small>'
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
    if (!S.cams || !S.cams.cams || !map) return null;
    const c = map.getCenter();
    let best = null, bestD = Infinity;
    for (const cam of S.cams.cams) {
      const flags = cam[2];
      if ((flags & 1) && !S.layers.speed) continue;
      if ((flags & 2) && !S.layers.red) continue;
      const d = hav(c.lat, c.lng, cam[0], cam[1]);
      if (d < bestD) { bestD = d; best = cam; }
    }
    return best;
  }

  let alertTimer = null;
  function scheduleAlertRefresh() {
    clearTimeout(alertTimer);
    alertTimer = setTimeout(rebuildAlerts, 180);
  }

  /* --------------------------------------------------------------- pills */

  function pillKey(a) {
    return a.src + ":" + a.id;
  }

  function makePill(a) {
    const el = document.createElement("div");
    el.className = "pill " + a.kind;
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
    if (S.layers.traffic) items.push(...trafficItems());

    // Flights alert out to 10 miles regardless of the 3/5-mile pill radius.
    const inAlertRange = (a) => {
      if (!S.pos) return false;
      const limitMi = a.kind === "flight" ? FLIGHT_ALERT_MI + 0.1 : S.radiusMi;
      return hav(S.pos.lat, S.pos.lon, a.lat, a.lon) <= limitMi * 1.609344;
    };

    const nearby = items
      .filter(inAlertRange)
      .sort((a, b) => {
        const rank = (x) => (x.kind === "flight" ? 0 : x.kind === "police" ? 1 : 2);
        const pa = rank(a);
        const pb = rank(b);
        if (pa !== pb) return pa - pb;
        return hav(S.pos.lat, S.pos.lon, a.lat, a.lon) - hav(S.pos.lat, S.pos.lon, b.lat, b.lon);
      });

    const shown = [];
    let flightCount = 0;
    let policeCount = 0;
    let trafficCount = 0;
    for (const a of nearby) {
      if (a.kind === "flight" && flightCount < 4) { shown.push(a); flightCount++; }
      else if (a.kind === "police" && policeCount < 8) { shown.push(a); policeCount++; }
      else if (a.kind === "traffic" && trafficCount < 5) { shown.push(a); trafficCount++; }
    }

    for (const a of shown) {
      const key = pillKey(a);
      nowIn.add(key);
      let el = pillEls.get(key);
      if (!el) {
        el = makePill(a);
        pillEls.set(key, el);
      }
      // Keep DOM order = priority order, so police pills always sit above
      // traffic / construction pills even when new ones arrive later.
      tray.appendChild(el);
      const dist = hav(S.pos.lat, S.pos.lon, a.lat, a.lon) / 1.609344;
      const bearing = bearingTo(S.pos.lat, S.pos.lon, a.lat, a.lon);
      el.querySelector(".pill-arrow svg").style.transform = "rotate(" + Math.round(bearing) + "deg)";
      el.querySelector(".badge").textContent = itemSource(a);
      el.querySelector(".age").textContent = ageText(a.t);
      if (a.kind === "flight") {
        const name = a.tail || a.callsign || (a.hex ? String(a.hex).toUpperCase() : "");
        el.querySelector(".pill-title").innerHTML = "Suspicious aircraft" +
          (name ? ' <span class="sub">' + esc(name) + "</span>" : "");
        el.querySelector(".thumbs").textContent = "Speed " + Math.round(Number(a.speedEnforcement) || 0) + "%";
        el.querySelector(".street").textContent = "· Road " + Math.round(Number(a.roadProximity) || 0) + "%" +
          (a.operator ? " · " + a.operator : "") + (a.highway ? " · " + a.highway : "");
      } else {
        el.querySelector(".pill-title").innerHTML = esc(titleFor(a)) +
          (a.sub && a.kind === "traffic" && TYPE_LABEL[a.sub] && a.cls !== "JAM" ? "" : "");
        const meta = el.querySelector(".thumbs");
        meta.textContent = a.thumbs ? "👍 " + a.thumbs : "No votes yet";
        const street = el.querySelector(".street");
        street.textContent = a.street ? "· " + a.street + (a.city ? ", " + a.city : "") : "";
      }
      el.querySelector(".pill-dist").textContent = dist.toFixed(1) + " mi";
      el.classList.toggle("pill-stale", Date.now() - (a.fa || a.t) > 45 * 60000);
    }

    for (const [key, el] of pillEls) {
      if (!nowIn.has(key)) {
        el.classList.add("out");
        setTimeout(() => {
          if (el.parentNode) el.parentNode.removeChild(el);
        }, 180);
        pillEls.delete(key);
      }
    }
    if (announce) {
      announcePolice(shown);
      announceFlights(shown);
    }
    lastPills = nowIn;
  }

  // Spoken form, exactly one sentence per new police report:
  // "Police reported <x> miles ahead on <road or UNKNOWN>, <x> minutes ago,
  //  <x> thumbs up" or "UNCONFIRMED" when the report has no thumbs-up votes.
  function policeSpeech(a, distMi) {
    const road = String(a.street || "").trim() || "UNKNOWN";
    const mins = Math.max(0, Math.round((Date.now() - (Number(a.t) || Date.now())) / 60000));
    const n = Math.max(0, Math.round(Number(a.thumbs) || 0));
    const votes = n > 0 ? n + (n === 1 ? " thumb up" : " thumbs up") : "UNCONFIRMED";
    return "Police reported " + distMi.toFixed(1) + " miles ahead on " + road + ", " +
      mins + " minutes ago, " + votes + ".";
  }

  // A police report notifies once when it is (or comes) within 3 miles of the
  // viewer, whether the selected pill radius is 3 or 5 miles.
  function announcePolice(shown) {
    if (!S.pos) return;
    const fresh = [];
    for (const a of shown) {
      if (a.kind !== "police") continue;
      const key = pillKey(a);
      if (alertedPolice.has(key)) continue;
      const dist = hav(S.pos.lat, S.pos.lon, a.lat, a.lon) / MI;
      if (dist > POLICE_ALERT_MI) continue;
      alertedPolice.add(key);
      fresh.push({ a, dist });
    }
    if (!fresh.length) return;
    fresh.sort((x, y) => x.dist - y.dist);
    if (S.sound) chime();
    if (S.voice && "speechSynthesis" in window) {
      try {
        const text = fresh.map((f) => policeSpeech(f.a, f.dist)).join(" ");
        const u = new SpeechSynthesisUtterance(text);
        u.rate = 1.02;
        speechSynthesis.speak(u);
      } catch (e) { /* ignore */ }
    }
  }

  // Spoken form for a flagged aircraft, using its speed-enforcement
  // confidence (never the road-proximity value):
  // "Suspicious aircraft above, <x> miles away, <x>% confident."
  function flightSpeech(a, distMi) {
    const pct = Math.max(0, Math.round(Number(a.speedEnforcement) || 0));
    return "Suspicious aircraft above, " + distMi.toFixed(1) + " miles away, " + pct + "% confident.";
  }

  // Notify once per aircraft (hex) while it is flagged within 10 miles.
  function announceFlights(shown) {
    if (!S.pos) return;
    const fresh = [];
    for (const a of shown) {
      if (a.kind !== "flight") continue;
      const key = String(a.hex || a.id || "").toLowerCase();
      if (!key || alertedFlights.has(key)) continue;
      const dist = hav(S.pos.lat, S.pos.lon, a.lat, a.lon) / MI;
      if (dist > FLIGHT_ALERT_MI + 0.1) continue;
      alertedFlights.add(key);
      fresh.push({ a, dist });
    }
    if (!fresh.length) return;
    fresh.sort((x, y) => x.dist - y.dist);
    if (S.sound) chime();
    if (S.voice && "speechSynthesis" in window) {
      try {
        const text = fresh.map((f) => flightSpeech(f.a, f.dist)).join(" ");
        const u = new SpeechSynthesisUtterance(text);
        u.rate = 1.02;
        speechSynthesis.speak(u);
      } catch (e) { /* ignore */ }
    }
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
    } catch (e) { /* ignore */ }
  }

  /* --------------------------------------------------------------- counts */

  function updateCounts() {
    if (!S.feed) {
      $("countPolice").textContent = "0";
      $("countTraffic").textContent = "0";
      $("countCams").textContent = "0";
      return;
    }
    $("countPolice").textContent = policeItems().length;
    $("countTraffic").textContent = trafficItems().length;
    let cams = 0;
    if (S.cams && S.cams.cams) {
      const b = map ? map.getBounds().pad(0.15) : null;
      if (b) {
        for (const c of S.cams.cams) {
          if (b.contains([c[0], c[1]])) cams++;
        }
      }
    }
    $("countCams").textContent = cams;
  }

  /* ----------------------------------------------------- status banner --- */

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
      $("coverageText").textContent =
        "On-demand live data needs the bundled Cloudflare Worker (worker/worker.js). " +
        "Deploy it once, then put its https://…workers.dev URL in js/config.js.";
      setBannerLink("Setup guide", repoBase() + "/blob/main/README.md#deploy", null);
      return;
    }
    if (!S.pos) { setBanner(false); return; }

    if (S.fetchError) {
      setBanner(true);
      const prefix = S.feedAt ? "Showing alerts from " + ageShort(Date.now() - S.feedAt) + ". " : "";
      const detail = shortError(S.errorCode, S.fetchError);
      $("coverageText").textContent =
        prefix + "On-demand refresh failed: " + detail + ". Retrying automatically every 30 s.";
      setBannerLink("Retry now", "#", (e) => {
        e.preventDefault();
        if (!S.fetching) loadFeed();
      });
      return;
    }
    setBanner(false);
  }

  /* --------------------------------------------------------------- rebuild */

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

  /* --------------------------------------------------------------- UI */

  function setSource(src) {
    if (!SOURCES.includes(src) || src === S.source) {
      updateSourceUI();
      return;
    }
    // One source at a time: cancel any request for the old source, drop its
    // alerts, then ask the worker for the newly selected source only.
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
    $("sourceNote").textContent = sourceNote();

    $("tgPolice").checked = S.layers.police;
    $("tgTraffic").checked = S.layers.traffic;
    $("tgSpeed").checked = S.layers.speed;
    $("tgRed").checked = S.layers.red;
    $("tgSound").checked = S.sound;
    $("tgVoice").checked = S.voice;
    document.querySelectorAll("#radiusSeg button").forEach((b) => {
      b.classList.toggle("on", Number(b.dataset.mi) === S.radiusMi);
      b.setAttribute("aria-checked", Number(b.dataset.mi) === S.radiusMi ? "true" : "false");
    });

    const info = $("coverageInfo");
    if (!WORKER_URL) {
      info.textContent = "No backend URL configured. Deploy worker/worker.js to Cloudflare Workers (free), then set workerUrl in js/config.js.";
    } else if (!S.pos) {
      info.textContent = "Waiting for a location. Once known, only alerts within 5 miles of that point are fetched, and the request repeats every 30 seconds while this page stays open.";
    } else if (S.feed) {
      info.textContent =
        "Last fetched " + ageShort(Date.now() - S.feedAt) + " for " + S.pos.lat.toFixed(3) + ", " + S.pos.lon.toFixed(3) +
        " (within 5 mi). Next refresh in up to 30 s while this page stays open. Source: " +
        (SRC_LABEL[S.source] || S.source) + " only, plus the built-in gMaps and Apple traffic layers and the 10-mile LEO flight tracker.";
    } else {
      info.textContent = "Requesting alerts within 5 miles of your position from " + (SRC_LABEL[S.source] || S.source) + "…";
    }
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
    if (name === "speed" || name === "red") refreshCameras();
    rebuildAlerts();
    updatePills(true);
    updateCounts();
  }

  function setRadius(mi) {
    S.radiusMi = mi === 3 ? 3 : FETCH_RADIUS_MI;
    store("radius", S.radiusMi);
    if (radiusCircle) radiusCircle.setRadius(S.radiusMi * MI);
    updateSourceUI();
    updatePills(true);
  }

  /* --------------------------------------------------------------- init */

  function bindUI() {
    $("btnLayers").onclick = openSheet;
    $("btnCloseSheet").onclick = closeSheet;
    $("sheetBackdrop").onclick = closeSheet;
    $("btnLocate").onclick = () => {
      if (S.pos) {
        S.follow = true;
        map.setView([S.pos.lat, S.pos.lon], Math.max(map.getZoom(), 14), { animate: true });
        toast("Centered on your position.");
      } else {
        startGPS();
      }
    };
    $("btnSetLoc").onclick = () => {
      S.armSetLoc = !S.armSetLoc;
      $("btnSetLoc").classList.toggle("on", S.armSetLoc);
      toast(S.armSetLoc ? "Tap the map to place yourself." : "Cancelled.");
    };
    $("btnDemo").onclick = toggleDemo;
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
    $("tgSound").onchange = (e) => { S.sound = e.target.checked; store("sound", S.sound); if (S.sound) chime(); };
    $("tgVoice").onchange = (e) => { S.voice = e.target.checked; store("voice", S.voice); };

    document.querySelectorAll("[data-jump]").forEach((b) => {
      b.onclick = () => {
        const kind = b.dataset.jump;
        if (kind === "cameras") {
          const c = nearestCamera();
          if (!c) { toast("No cameras in view. Zoom out or move the map."); return; }
          S.follow = false;
          map.setView([c[0], c[1]], Math.max(map.getZoom(), 16));
          return;
        }
        const items = kind === "police" ? policeItems() : trafficItems();
        if (!items.length) {
          toast(kind === "police" ? "No police reports within 5 miles." : "No traffic reports within 5 miles.");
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
      if (!audioCtx) chime();
    }, { once: true });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden || !S.pos) return;
      if (Date.now() - S.lastFetchStart >= REFRESH_MS - 1000) loadFeed();
    });
    window.addEventListener("online", () => {
      if (S.pos) loadFeed();
    });

    if (URL_PARAMS.get("demo") === "1") setTimeout(toggleDemo, 800);
  }

  function repoBase() {
    const host = location.hostname;
    if (/\.github\.io$/i.test(host)) {
      const owner = host.split(".")[0];
      const repo = location.pathname.split("/").filter(Boolean)[0];
      if (owner && repo) return "https://github.com/" + owner + "/" + repo;
    }
    return "https://github.com";
  }

  function start() {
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

    if (!S.pos) {
      // Ask for GPS once; if it fails the user can tap Set location or drag
      // the blue dot. No position means no request to the backend.
      startGPS();
    } else {
      loadFeed();
    }

    setInterval(() => {
      if (S.pos) loadFeed();
      if (!S.cams || Date.now() - S.camsAt > 24 * 3600 * 1000) loadCams();
    }, REFRESH_MS);

    setInterval(() => {
      updateLive();
      updateCoverageBanner();
      updateSourceUI();
      if (S.pos) updatePills(false);
    }, 5000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
