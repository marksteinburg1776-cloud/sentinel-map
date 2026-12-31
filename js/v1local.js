// Experimental direct link between this page and the Pi over the car's own
// Wi-Fi/hotspot, so V1 data doesn't have to go out to the internet and back.
//
// Why WebRTC: Tesla's browser won't open pages or plain connections on local
// addresses, and an https page may not make insecure local requests anyway.
// WebRTC data channels are allowed to reach local peers from an https page. It
// also tries every address both sides have, including IPv6, which is what
// still works between two devices on an iPhone hotspot.
//
// The MQTT broker is used only to introduce the two sides (one small message
// each way). Those messages are encrypted with a key made from the pairing
// code, so the public broker never sees either side's address, and a peer
// without the code can't connect. After that, data flows directly.
//
// The Pi side is pi/V1LocalLink.kt; role "pi" here exists for the test page.
window.V1Local = (function () {
  "use strict";

  const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
  const PBKDF2_ROUNDS = 200000;
  const GATHER_MS = 1500;      // longest wait for this device's own addresses
  const ANSWER_MS = 6000;      // longest wait for the Pi to reply via the broker
  const CONNECT_MS = 6000;     // longest wait for the direct connection itself
  const PING_MS = 1000;
  const DEAD_MS = 2500;        // silence after which the link counts as down
  const RETRY_MS = [1000, 5000, 10000, 20000, 40000, 60000];

  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const supported = typeof RTCPeerConnection !== "undefined" && !!(window.crypto && crypto.subtle);

  const cleanCode = (s) => String(s || "").toUpperCase().split("").filter((c) => ALPHABET.includes(c)).join("");

  function newCode(len = 12) {
    let out = "";
    while (out.length < len) {
      // Reject the top of the byte range so every letter is equally likely.
      const b = crypto.getRandomValues(new Uint8Array(1))[0];
      if (b < 256 - (256 % ALPHABET.length)) out += ALPHABET[b % ALPHABET.length];
    }
    return out;
  }

  const toB64 = (u8) => btoa(String.fromCharCode(...u8));
  const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

  async function deriveKey(code, topic) {
    const raw = await crypto.subtle.importKey("raw", enc.encode(code), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt: enc.encode("sentinel-v1-local|" + topic), iterations: PBKDF2_ROUNDS },
      raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }

  async function seal(key, from, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(from) }, key, enc.encode(JSON.stringify(obj)));
    return JSON.stringify({ v: 1, iv: toB64(iv), ct: toB64(new Uint8Array(ct)) });
  }

  async function open(key, from, text) {
    const m = JSON.parse(text);
    if (m.v !== 1) throw new Error("version");
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(m.iv), additionalData: enc.encode(from) }, key, fromB64(m.ct));
    return JSON.parse(dec.decode(pt));
  }

  function gathered(pc) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === "complete") { resolve(); return; }
      const timer = setTimeout(resolve, GATHER_MS);
      pc.addEventListener("icegatheringstatechange", () => {
        if (pc.iceGatheringState === "complete") { clearTimeout(timer); resolve(); }
      });
    });
  }

  // opts: role "car" | "pi", code, topic (base MQTT topic), publish(topic, text)
  // -> bool, onMessage(obj), onChange().
  function create(opts) {
    const car = opts.role !== "pi";
    const me = car ? "car" : "pi";
    const them = car ? "pi" : "car";
    const inTopic = opts.topic + "/rtc/" + them;
    const outTopic = opts.topic + "/rtc/" + me;
    const keyReady = deriveKey(cleanCode(opts.code), opts.topic);
    const seen = new Set();
    const link = { state: "connecting", reason: "", rtt: null, path: "", inTopic };
    let session = null;
    let tries = 0;
    let retryTimer = null;
    let stopped = false;

    const change = (state, reason) => {
      if (link.state === state && link.reason === reason) return;
      link.state = state;
      link.reason = reason;
      if (opts.onChange) opts.onChange(link);
    };

    function end(s, reason) {
      if (!s || s.over) return;
      s.over = true;
      clearTimeout(s.timer);
      clearInterval(s.ping);
      try { s.pc.close(); } catch (e) {  }
      if (session !== s) return;
      session = null;
      link.rtt = null;
      link.path = "";
      if (stopped) return;
      change("connecting", reason);
      if (car) retry(s.wasUp ? 0 : tries++);
    }

    function retry(n) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(call, RETRY_MS[Math.min(n, RETRY_MS.length - 1)]);
    }

    function wire(s, dc) {
      s.dc = dc;
      dc.onopen = () => {
        if (s.over) return;
        if (!car && session && session !== s) end(session, "");
        session = s;
        clearTimeout(s.timer);
        s.wasUp = true;
        s.lastRx = Date.now();
        s.lastN = -1;
        tries = 0;
        s.ping = setInterval(() => {
          if (Date.now() - s.lastRx > DEAD_MS) { end(s, "lost"); return; }
          raw(s, { t: "ping", at: performance.now() });
        }, PING_MS);
        raw(s, { t: "ping", at: performance.now() });
        describe(s);
        change("up", "");
      };
      dc.onclose = () => end(s, "lost");
      dc.onmessage = (ev) => {
        if (s.over) return;
        s.lastRx = Date.now();
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.t === "ping") { raw(s, { t: "pong", at: m.at }); return; }
        if (m.t === "pong") { link.rtt = Math.max(1, Math.round(performance.now() - m.at)); return; }
        if (m.t === "s") {
          // The channel is unordered so one lost packet can't hold up newer
          // data; that means dropping anything older than what we already have.
          if (!(m.n > s.lastN)) return;
          s.lastN = m.n;
        }
        if (opts.onMessage) opts.onMessage(m);
      };
    }

    function raw(s, obj) {
      if (!s || !s.dc || s.dc.readyState !== "open") return false;
      try { s.dc.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
    }

    async function describe(s) {
      try {
        const stats = await s.pc.getStats();
        let pair = null;
        stats.forEach((r) => { if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded") pair = r; });
        const remote = pair && stats.get(pair.remoteCandidateId);
        const addr = remote && (remote.address || remote.ip) || "";
        link.path = addr.includes(":") ? "IPv6" : addr ? "IPv4" : "";
        if (opts.onChange && session === s) opts.onChange(link);
      } catch (e) {  }
    }

    async function call() {
      if (stopped || session) return;
      const s = { id: newCode(16), over: false, wasUp: false };
      session = s;
      try {
        // No STUN/TURN servers: only direct addresses are wanted here. If none
        // work, the normal broker route is already carrying the data.
        s.pc = new RTCPeerConnection({ iceServers: [] });
        s.pc.onconnectionstatechange = () => { if (s.pc.connectionState === "failed") end(s, "blocked"); };
        wire(s, s.pc.createDataChannel("v1", { ordered: false }));
        await s.pc.setLocalDescription(await s.pc.createOffer());
        await gathered(s.pc);
        const msg = await seal(await keyReady, me, { id: s.id, sdp: s.pc.localDescription.sdp });
        if (s.over || stopped) return;
        if (!opts.publish(outTopic, msg)) { end(s, "no-broker"); return; }
        s.timer = setTimeout(() => end(s, "no-answer"), ANSWER_MS);
      } catch (e) {
        end(s, "error");
      }
    }

    async function answer(m) {
      const s = { id: m.id, over: false, wasUp: false };
      s.pc = new RTCPeerConnection({ iceServers: [] });
      s.pc.onconnectionstatechange = () => { if (s.pc.connectionState === "failed") end(s, "blocked"); };
      s.pc.ondatachannel = (ev) => wire(s, ev.channel);
      s.timer = setTimeout(() => end(s, "blocked"), ANSWER_MS + CONNECT_MS);
      await s.pc.setRemoteDescription({ type: "offer", sdp: m.sdp });
      await s.pc.setLocalDescription(await s.pc.createAnswer());
      await gathered(s.pc);
      opts.publish(outTopic, await seal(await keyReady, me, { id: m.id, sdp: s.pc.localDescription.sdp }));
    }

    // Feed every broker message that arrives on link.inTopic here.
    link.onSignal = async (text) => {
      let m;
      try { m = await open(await keyReady, them, text); } catch (e) { return; } // wrong code, or not for us
      if (stopped || !m || !m.id || !m.sdp) return;
      if (!car) {
        if (seen.has(m.id)) return; // replayed
        seen.add(m.id);
        answer(m).catch(() => {});
        return;
      }
      const s = session;
      if (!s || s.id !== m.id || s.answered) return;
      s.answered = true;
      clearTimeout(s.timer);
      s.timer = setTimeout(() => end(s, "blocked"), CONNECT_MS);
      try { await s.pc.setRemoteDescription({ type: "answer", sdp: m.sdp }); } catch (e) { end(s, "error"); }
    };
    link.isUp = () => !!session && link.state === "up" && Date.now() - session.lastRx <= DEAD_MS;
    link.send = (obj) => link.isUp() && raw(session, obj);
    // Page woke up or the broker just came (back) online: don't sit out the wait.
    link.kick = () => {
      if (!car || stopped || link.isUp()) return;
      if (session) { if (!session.wasUp) return; end(session, "lost"); }
      tries = 0;
      clearTimeout(retryTimer);
      call();
    };
    link.stop = () => {
      stopped = true;
      clearTimeout(retryTimer);
      end(session, "");
      session = null;
      link.state = "off";
    };
    return link;
  }

  return { create, cleanCode, newCode, supported, CODE_LENGTH: 12 };
})();
