/* Sentinel Map — static map app for police, traffic and camera alerts.
   Data is produced by .github/workflows/refresh.yml (Waze RT + ExCam). */

(function () {
  "use strict";

  const FEED_URL = "data/feed.json";
  const CAMS_URL = "data/cameras-us.json";
  const MI = 1609.344;
  const POLICE_ALERT_MI = 3;
  const REFRESH_MS = 60000;
  const STORE = "sentinel.v1.";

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
    trafficjson: "Traffic.json",
    wzsabre: "wzSabre",
    excam: "ExCam",
  };

  const $ = (id) => document.getElementById(id);

  const S = {
    feed: null,
    feedAt: 0,
    cams: null,
    camsAt: 0,
    pos: null,
    follow: true,
    armSetLoc: false,
    policeSrc: localStorage.getItem(STORE + "src") || "trafficjson",
    radiusMi: Number(localStorage.getItem(STORE + "radius") || 3),
    night: localStorage.getItem(STORE + "night") !== "day",
    layers: {
      police: localStorage.getItem(STORE + "l.police") !== "0",
      traffic: localStorage.getItem(STORE + "l.traffic") !== "0",
      speed: localStorage.getItem(STORE + "l.speed") !== "0",
      red: localStorage.getItem(STORE + "l.red") !== "0",
      coverage: localStorage.getItem(STORE + "l.cover") === "1",
    },
    sound: localStorage.getItem(STORE + "sound") !== "0",
    voice: localStorage.getItem(STORE + "voice") === "1",
    demo: null,
    demoAngle: 0,
  };

  let map, youMarker, radiusCircle, alertLayer, cameraLayer, coverageLayer;
  let alertMarkers = [];
  let pillEls = new Map();
  let lastPills = new Set();
  let audioCtx = null;
  let refreshTimer = null;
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
  const ATTRIB = 'Tiles &copy; <a href="https://www.esri.com/">Esri</a> &middot; HERE, Garmin, OpenStreetMap contributors';

  let baseLayer, labelLayer;

  function setBaseLayer() {
    if (baseLayer) map.removeLayer(baseLayer);
    if (labelLayer) map.removeLayer(labelLayer);
    const set = S.night ? TILES.night : TILES.day;
    baseLayer = L.tileLayer(set.base, {
      maxZoom: 19,
      maxNativeZoom: 16,
      attribution: ATTRIB,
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
      attributionControl: true,
      preferCanvas: true,
      worldCopyJump: true,
      minZoom: 4,
      maxZoom: 19,
    });

    map.createPane("labels");
    map.getPane("labels").style.zIndex = 250;
    map.createPane("cams");
    map.getPane("cams").style.zIndex = 410;
    map.createPane("alerts");
    map.getPane("alerts").style.zIndex = 620;
    map.createPane("pos");
    map.getPane("pos").style.zIndex = 650;

    setBaseLayer();

    alertLayer = L.layerGroup().addTo(map);
    cameraLayer = L.layerGroup().addTo(map);
    coverageLayer = L.layerGroup().addTo(map);

    const url = new URLSearchParams(location.search);
    const saved = JSON.parse(localStorage.getItem(STORE + "pos") || "null");
    const lat = Number(url.get("lat") || (saved && saved.lat) || 32.5093);
    const lon = Number(url.get("lon") || (saved && saved.lon) || -92.1193);
    map.setView([lat, lon], saved || url.get("lat") ? 14 : 12);

    if (url.get("src") === "trafficjson" || url.get("src") === "wzsabre") {
      S.policeSrc = url.get("src");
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
      updateCoverageBanner();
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
    updateCoverageBanner();
    runCollision();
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
    try {
      const res = await fetch(FEED_URL + "?t=" + Date.now(), { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      S.feed = data;
      S.feedAt = Date.now();
      store("feed", JSON.stringify(data));
      store("feedAt", S.feedAt);
      rebuildAll();
      updateLive();
    } catch (e) {
      const cached = localStorage.getItem(STORE + "feed");
      if (cached && !S.feed) {
        try {
          S.feed = JSON.parse(cached);
          S.feedAt = Number(localStorage.getItem(STORE + "feedAt")) || 0;
          rebuildAll();
          setLive("warn", "Offline · cached feed");
          return;
        } catch (err) { /* ignore */ }
      }
      setLive("off", "Feed unavailable");
    }
  }

  async function loadCams() {
    try {
      const res = await fetch(CAMS_URL, { cache: "force-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      S.cams = await res.json();
      S.camsAt = S.cams.generated || Date.now();
      refreshCameras();
      updateCounts();
    } catch (e) {
      S.cams = null;
      refreshCameras();
    }
  }

  function updateLive() {
    if (!S.feed) return;
    const gen = S.feed.generated || S.feedAt;
    const age = Date.now() - gen;
    if (age < 75 * 60000) setLive("ok", "Live · updated " + ageText(gen));
    else if (age < 6 * 3600000) setLive("warn", "Feed is " + ageText(gen));
    else setLive("off", "Feed is " + ageText(gen));
  }

  function setLive(kind, text) {
    const dot = $("liveDot");
    dot.className = "live-dot " + (kind === "ok" ? "on" : kind === "warn" ? "warn" : kind === "off" ? "off" : "");
    $("liveText").textContent = text;
  }

  /* ------------------------------------------------------------- selectors */

  function policeItems() {
    if (!S.feed) return [];
    return S.feed.alerts.filter((a) => a.kind === "police" && a.src === S.policeSrc);
  }

  function trafficItems() {
    if (!S.feed) return [];
    const byId = new Map();
    for (const a of S.feed.alerts) {
      if (a.kind !== "traffic") continue;
      const cur = byId.get(a.id);
      if (!cur || (cur.src === "trafficjson" && a.src === "wzsabre")) byId.set(a.id, a);
    }
    // The two pipelines often carry the same report under different ids; keep
    // the wzSabre copy and drop anything sitting on top of it.
    const list = Array.from(byId.values()).sort((a, b) => (a.src === "wzsabre" ? -1 : 1));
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
      if (a.kind !== "camera") continue;
      if (!seen.has(a.id)) seen.set(a.id, a);
    }
    return Array.from(seen.values());
  }

  function itemSource(a) {
    return SRC_LABEL[a.src] || a.src || "Waze";
  }

  function sourceNote() {
    return S.policeSrc === "trafficjson"
      ? "Traffic.json recipe: one wide MapDisplayed viewport per city, decoded from Waze's protobuf feed. Thinner detail, closer to what the template does."
      : "wzSabre recipe: five shrinking viewports per city and merged add/remove deltas. Usually the denser of the two.";
  }

  /* ------------------------------------------------------------- markers */

  const PIN_SVG = {
    police: '<svg viewBox="0 0 24 24"><path d="M12 2l8 3.6v6.6c0 4.9-3.3 8.4-8 9.8-4.7-1.4-8-4.9-8-9.8V5.6z" fill="currentColor"/><circle cx="12" cy="11.4" r="2.6" fill="rgba(0,0,0,.45)"/></svg>',
    traffic: '<svg viewBox="0 0 24 24"><path d="M12 3l10 18H2z" fill="currentColor"/><path d="M12 9v5" stroke="#161008" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="17.6" r="1.2" fill="#161008"/></svg>',
    camera: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="12" height="10" rx="2" fill="currentColor"/><path d="M15 10l6-3v10l-6-3z" fill="currentColor"/></svg>',
  };

  function pinFor(a) {
    let cls = a.kind === "police" ? "police" : a.kind === "traffic" ? "traffic" : "cam";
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
    const prio = (a) => (a.kind === "police" ? 0 : a.kind === "traffic" ? 1 : 2);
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
    const priority = (a) => (a.kind === "police" ? 0 : a.kind === "traffic" ? 1 : 2);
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
    const html = '<div class="popup"><b>' + esc(titleFor(a)) + "</b><br>" +
      esc(itemSource(a)) + (dist != null ? " · " + (dist / 1.609344).toFixed(1) + " mi" : "") +
      (a.street ? "<br>" + esc(a.street + (a.city ? ", " + a.city : "")) : "") +
      "<br><small>" + ageText(a.t) + (a.thumbs ? " · 👍 " + a.thumbs : "") + "</small></div>";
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

  function inRadius(a) {
    if (!S.pos) return false;
    return hav(S.pos.lat, S.pos.lon, a.lat, a.lon) <= S.radiusMi * 1.609344;
  }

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
    if (S.layers.police) items.push(...policeItems());
    if (S.layers.traffic) items.push(...trafficItems());

    const nearby = items
      .filter(inRadius)
      .sort((a, b) => {
        const pa = a.kind === "police" ? 0 : 1;
        const pb = b.kind === "police" ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return hav(S.pos.lat, S.pos.lon, a.lat, a.lon) - hav(S.pos.lat, S.pos.lon, b.lat, b.lon);
      });

    const shown = [];
    let policeCount = 0;
    let trafficCount = 0;
    for (const a of nearby) {
      if (a.kind === "police" && policeCount < 8) { shown.push(a); policeCount++; }
      else if (a.kind === "traffic" && trafficCount < 5) { shown.push(a); trafficCount++; }
    }

    for (const a of shown) {
      const key = pillKey(a);
      nowIn.add(key);
      let el = pillEls.get(key);
      if (!el) {
        el = makePill(a);
        pillEls.set(key, el);
        tray.appendChild(el);
        if (announce && lastPills.size && a.kind === "police" && !lastPills.has(key)) {
          alertNewPolice(a);
        }
      }
      const dist = hav(S.pos.lat, S.pos.lon, a.lat, a.lon) / 1.609344;
      const bearing = bearingTo(S.pos.lat, S.pos.lon, a.lat, a.lon);
      el.querySelector(".pill-arrow svg").style.transform = "rotate(" + Math.round(bearing) + "deg)";
      el.querySelector(".badge").textContent = itemSource(a);
      el.querySelector(".age").textContent = ageText(a.t);
      el.querySelector(".pill-title").innerHTML = esc(titleFor(a)) +
        (a.sub && a.kind === "traffic" && TYPE_LABEL[a.sub] && a.cls !== "JAM" ? "" : "");
      const meta = el.querySelector(".thumbs");
      meta.textContent = a.thumbs ? "👍 " + a.thumbs : "No votes yet";
      const street = el.querySelector(".street");
      street.textContent = a.street ? "· " + a.street + (a.city ? ", " + a.city : "") : "";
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
    lastPills = nowIn;
  }

  function alertNewPolice(a) {
    // A police report only speaks up inside three miles of the pin; the pill
    // itself stays on screen while it is inside the selected radius.
    const dist = S.pos ? hav(S.pos.lat, S.pos.lon, a.lat, a.lon) / 1.609344 : null;
    if (dist !== null && dist > POLICE_ALERT_MI) return;
    if (S.sound) chime();
    if (S.voice && "speechSynthesis" in window) {
      try {
        const u = new SpeechSynthesisUtterance("Police reported" + (dist !== null ? ", " + dist.toFixed(1) + " miles away" : " nearby"));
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

  /* --------------------------------------------------------------- coverage */

  function nearestRegion() {
    if (!S.feed || !S.feed.regions || !S.pos) return null;
    let best = null;
    for (const r of S.feed.regions) {
      const d = hav(S.pos.lat, S.pos.lon, r.lat, r.lon);
      if (!best || d < best.d) best = { ...r, d };
    }
    return best;
  }

  function regionFetchedAt(r) {
    const srcs = r.srcs || {};
    const at = srcs[S.policeSrc] || Math.max.apply(null, Object.values(srcs).concat([r.fetchedAt || 0]));
    return at || 0;
  }

  function requestUrl() {
    const label = S.pos ? "Near " + S.pos.lat.toFixed(3) + ", " + S.pos.lon.toFixed(3) : "New area";
    const body = [
      "Please add live coverage for this spot.",
      "",
      "lat: " + (S.pos ? S.pos.lat.toFixed(5) : ""),
      "lon: " + (S.pos ? S.pos.lon.toFixed(5) : ""),
      "label: " + label,
      "",
      "The bot will fetch police, traffic and cameras for this point and add it to the feed.",
    ].join("\n");
    return repoBase() + "/issues/new?title=" + encodeURIComponent("Coverage request: " + label) +
      "&body=" + encodeURIComponent(body) + "&labels=coverage";
  }

  function updateCoverageBanner() {
    const banner = $("coverageBanner");
    if (!banner) return;
    if (!S.feed || !S.pos || !S.feed.regions || !S.feed.regions.length) {
      banner.hidden = true;
      return;
    }
    const r = nearestRegion();
    if (!r) { banner.hidden = true; return; }

    const reach = (r.radiusKm || 40) + 70;
    if (r.d > reach) {
      banner.hidden = false;
      $("coverageText").textContent =
        "No live coverage within " + Math.round(reach / 1.609344) + " mi. Nearest covered city is " +
        r.name + ", " + Math.round(r.d / 1.609344) + " mi away.";
      $("coverageLink").textContent = "Request coverage here";
      $("coverageLink").href = requestUrl();
      return;
    }

    const age = Date.now() - regionFetchedAt(r);
    if (age > 75 * 60000) {
      banner.hidden = false;
      $("coverageText").textContent =
        r.name + " feed was last refreshed " + ageText(regionFetchedAt(r)) +
        ". The next scheduled pass replaces it; pins from the old pass are marked stale.";
      $("coverageLink").textContent = "Coverage list";
      $("coverageLink").href = repoBase() + "/edit/main/scripts/regions.json";
      return;
    }
    banner.hidden = true;
  }

  function rebuildCoverage() {
    coverageLayer.clearLayers();
    if (!S.feed || !S.feed.regions) return;
    if (!S.layers.coverage) return;
    for (const r of S.feed.regions) {
      L.circle([r.lat, r.lon], {
        radius: (r.radiusKm || 40) * 1000,
        color: "#7dd3fc",
        weight: 1,
        opacity: 0.5,
        fillColor: "#38bdf8",
        fillOpacity: 0.04,
        interactive: false,
        dashArray: "3 7",
      }).addTo(coverageLayer);
    }
  }

  /* --------------------------------------------------------------- rebuild */

  function rebuildAll() {
    rebuildAlerts();
    rebuildCoverage();
    updateCounts();
    updatePills(false);
    updateCoverageBanner();
    updateSourceUI();
    refreshCameras();
  }

  /* --------------------------------------------------------------- UI */

  function setPoliceSource(src) {
    S.policeSrc = src;
    store("src", src);
    updateSourceUI();
    rebuildAlerts();
    updatePills(true);
    updateCounts();
  }

  function updateSourceUI() {
    document.querySelectorAll("#policeSource button").forEach((b) => {
      b.classList.toggle("on", b.dataset.src === S.policeSrc);
      b.setAttribute("aria-checked", b.dataset.src === S.policeSrc ? "true" : "false");
    });
    $("policeSourceNote").textContent = sourceNote();

    $("tgPolice").checked = S.layers.police;
    $("tgTraffic").checked = S.layers.traffic;
    $("tgSpeed").checked = S.layers.speed;
    $("tgRed").checked = S.layers.red;
    $("tgCoverage").checked = S.layers.coverage;
    $("tgSound").checked = S.sound;
    $("tgVoice").checked = S.voice;
    document.querySelectorAll("#radiusSeg button").forEach((b) => {
      b.classList.toggle("on", Number(b.dataset.mi) === S.radiusMi);
    });

    if (S.feed) {
      const n = S.feed.regions.length;
      const home = S.feed.regions.filter((r) => r.tier === "home").map((r) => r.name.split(",")[0]);
      const nearest = nearestRegion();
      const parts = [];
      parts.push(n + " coverage areas live");
      if (nearest) {
        parts.push("nearest: " + nearest.name + " (" + Math.round(nearest.d / 1.609344) + " mi, " +
          ageText(regionFetchedAt(nearest)) + ")");
      }
      parts.push("home tier refreshes every run: " + home.slice(0, 6).join(", ") +
        (home.length > 6 ? " +" + (home.length - 6) : ""));
      $("coverageInfo").textContent = parts.join(" · ") + ". Cameras are nationwide.";
      $("requestArea").href = requestUrl();
    } else {
      $("coverageInfo").textContent = "Waiting for the first feed…";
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
    if (name === "coverage") rebuildCoverage();
    if (name === "speed" || name === "red") refreshCameras();
    rebuildAlerts();
    updatePills(true);
    updateCounts();
  }

  function setRadius(mi) {
    S.radiusMi = mi;
    store("radius", mi);
    if (radiusCircle) radiusCircle.setRadius(mi * MI);
    updateSourceUI();
    updatePills(true);
    updateCoverageBanner();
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

    document.querySelectorAll("#policeSource button").forEach((b) => {
      b.onclick = () => setPoliceSource(b.dataset.src);
    });
    document.querySelectorAll("#radiusSeg button").forEach((b) => {
      b.onclick = () => setRadius(Number(b.dataset.mi));
    });

    $("tgPolice").onchange = (e) => setLayer("police", e.target.checked);
    $("tgTraffic").onchange = (e) => setLayer("traffic", e.target.checked);
    $("tgSpeed").onchange = (e) => setLayer("speed", e.target.checked);
    $("tgRed").onchange = (e) => setLayer("red", e.target.checked);
    $("tgCoverage").onchange = (e) => setLayer("coverage", e.target.checked);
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
        if (!items.length) { toast("Nothing in the feed for that layer."); return; }
        if (!S.pos) {
          map.setView([items[0].lat, items[0].lon], 13);
        } else {
          const inr = items.filter(inRadius);
          if (inr.length) map.setView([inr[0].lat, inr[0].lon], Math.max(map.getZoom(), 13));
          else map.setView([items[0].lat, items[0].lon], 12);
        }
      };
    });

    document.addEventListener("pointerdown", () => {
      if (!audioCtx) chime();
    }, { once: true });

    const repo = repoBase();
    if (repo) {
      $("editRegions").href = repo + "/edit/main/scripts/regions.json";
      $("coverageLink").href = repo + "/edit/main/scripts/regions.json";
    }

    const params = new URLSearchParams(location.search);
    if (params.get("demo") === "1") setTimeout(toggleDemo, 800);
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
      // Center on the first coverage city until a position is known.
      const fallback = { lat: 32.5093, lon: -92.1193 };
      map.setView([fallback.lat, fallback.lon], 12);
    } else {
      youMarker.addTo(map);
      radiusCircle.addTo(map);
      map.setView([S.pos.lat, S.pos.lon], 14);
    }

    loadFeed().then(() => {
      if (!S.pos && S.feed && S.feed.regions && S.feed.regions[0]) {
        const r = S.feed.regions[0];
        map.setView([r.lat, r.lon], 12);
        updateCoverageBanner();
      }
      updateSourceUI();
    });
    loadCams();

    if (!S.pos) {
      // Try geolocation once; if it fails the user can tap Set location.
      startGPS();
    } else {
      updateCoverageBanner();
    }

    refreshTimer = setInterval(() => {
      loadFeed();
      if (!S.cams || Date.now() - S.camsAt > 24 * 3600 * 1000) loadCams();
    }, REFRESH_MS);

    setInterval(() => {
      updateLive();
      if (S.pos) updatePills(false);
    }, 30000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
