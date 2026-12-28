// @ts-nocheck
/* Device sync: keeps places, node settings and history the same on all of a family's devices.
 *
 * Everything travels through the family's own MQTT topic, end-to-end encrypted with a key derived from the family
 * channel key (HKDF -> AES-256-GCM). The broker only relays ciphertext; nothing is stored on the server except one
 * small encrypted "settings" message that the broker keeps in memory (retained) for devices that come online later.
 *
 *   <root>/lykta/state  retained. Places + node settings, merged per item (last change wins).
 *   <root>/lykta/hello  "this is how much history I have": a count per hour for the last SYNC_DAYS days.
 *   <root>/lykta/data   history (positions + events) for the hours where the sender has more than someone asked with.
 *
 * Counts only go up when data is exchanged and a device only sends when its count is strictly higher, so the
 * exchange always stops once both sides have the same.
 */

const SYNC_DAYS = 14;
const HELLO_EVERY_MS = 30 * 60_000;
const MAX_CHUNK = 10_000; // bytes after compression; the broker accepts up to 16 KB per message
const enc = new TextEncoder(), dec = new TextDecoder();

async function deriveKey(psk, topic) {
  const base = await crypto.subtle.importKey("raw", psk, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("lykta-sync-v1"), info: enc.encode(topic) },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function pipe(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}
const gzip = (b) => (typeof CompressionStream === "undefined" ? b : pipe(b, new CompressionStream("gzip")));
const gunzip = (b) => (typeof DecompressionStream === "undefined" ? b : pipe(b, new DecompressionStream("gzip")));

class Sync extends EventTarget {
  /**
   * conn: MqttConn (connected client), tracker: Tracker, psk: Uint8Array family key, topic: family root topic
   */
  constructor({ conn, tracker, psk, topic, deviceId }) {
    super();
    Object.assign(this, { conn, tracker, psk, topic, deviceId });
    this.peers = new Map();      // deviceId -> last seen (ms)
    this.lastSync = null;        // ms of last data received or confirmed in sync
    this.lastHelloSent = 0;
    this.timers = [];
    this.stopped = false;
    this.received = { positions: 0, events: 0 };
  }

  get status() {
    const day = Date.now() - 86_400_000;
    return { peers: [...this.peers.values()].filter((t) => t > day).length, lastSync: this.lastSync, received: { ...this.received } };
  }

  async start() {
    this.key = await deriveKey(this.psk, this.topic);
    this.onMessage = (e) => this.receive(e.detail.sub, e.detail.payload).catch((err) => console.warn("sync:", err.message));
    this.onStatus = (e) => { if (e.detail.status === "connected") this.connected(); };
    this.conn.addEventListener("sync", this.onMessage);
    this.conn.addEventListener("status", this.onStatus);
    this.onSettings = () => this.publishStateSoon();
    this.tracker.addEventListener("settings", this.onSettings);
    this.timers.push(setInterval(() => this.hello(), HELLO_EVERY_MS));
    if (this.conn.status === "connected") this.connected();
  }

  stop() {
    this.stopped = true;
    this.timers.forEach(clearInterval);
    clearTimeout(this.stateT);
    this.conn.removeEventListener("sync", this.onMessage);
    this.conn.removeEventListener("status", this.onStatus);
    this.tracker.removeEventListener("settings", this.onSettings);
  }

  emit() { this.dispatchEvent(new CustomEvent("change", { detail: this.status })); }

  // ---- crypto envelope: [version 1][iv 12][AES-GCM(gzip(JSON))], with the message kind as associated data
  async seal(kind, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = await gzip(enc.encode(JSON.stringify(obj)));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(kind) }, this.key, body));
    const out = new Uint8Array(13 + ct.length);
    out[0] = 1; out.set(iv, 1); out.set(ct, 13);
    return out;
  }
  async open(kind, bytes) {
    if (bytes.length < 30 || bytes[0] !== 1) return null;
    try {
      const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(1, 13), additionalData: enc.encode(kind) }, this.key, bytes.slice(13));
      return JSON.parse(dec.decode(await gunzip(new Uint8Array(pt))));
    } catch {
      return null; // other key (old family key) or tampered: ignore
    }
  }
  async send(kind, obj, opts) {
    if (this.stopped || this.conn.status !== "connected") return;
    this.conn.publish(`lykta/${kind}`, await this.seal(kind, { ...obj, from: this.deviceId }), opts);
  }

  // ---- lifecycle
  connected() {
    // Give the retained settings a moment to arrive and merge before announcing ours.
    clearTimeout(this.connT);
    this.connT = setTimeout(() => { this.publishState(); this.hello(true); }, 1500);
  }

  publishStateSoon() {
    clearTimeout(this.stateT);
    this.stateT = setTimeout(() => this.publishState(), 800);
  }
  publishState() { return this.send("state", this.tracker.syncState(), { retain: true }); }

  async hello(force = false) {
    if (!force && Date.now() - this.lastHelloSent < 60_000) return;
    this.lastHelloSent = Date.now();
    const since = Date.now() / 1000 - SYNC_DAYS * 86400;
    const buckets = await this.tracker.historyCounts(since).catch(() => null);
    if (buckets) await this.send("hello", { since, buckets }); // no history to compare right now: the next hello is soon enough
  }

  async receive(kind, bytes) {
    const msg = await this.open(kind, bytes);
    if (!msg || !msg.from || msg.from === this.deviceId) return;
    this.peers.set(msg.from, Date.now());

    if (kind === "state") {
      const localNewer = this.tracker.mergeSyncState(msg);
      if (localNewer) this.publishStateSoon(); // they lack some of our changes: publish the merged result
      this.lastSync = Date.now();
    } else if (kind === "hello") {
      await this.answerHello(msg);
    } else if (kind === "data") {
      const n = await this.tracker.importHistory(msg.pos || [], msg.ev || []);
      this.received.positions += n.positions;
      this.received.events += n.events;
      this.lastSync = Date.now();
    }
    this.emit();
  }

  async answerHello(msg) {
    const theirs = msg.buckets || {};
    const mine = await this.tracker.historyCounts(Math.max(msg.since || 0, Date.now() / 1000 - SYNC_DAYS * 86400));
    const give = [], want = [];
    for (const [h, [p, e]] of Object.entries(mine)) {
      const [tp, te] = theirs[h] || [0, 0];
      if (p > tp || e > te) give.push(+h);
    }
    for (const [h, [tp, te]] of Object.entries(theirs)) {
      const [p, e] = mine[h] || [0, 0];
      if (tp > p || te > e) want.push(+h);
    }
    if (!give.length && !want.length) { this.lastSync = Date.now(); return; }
    // Several devices may answer the same hello; a random pause spreads them out (duplicates are ignored anyway).
    await new Promise((r) => setTimeout(r, 300 + Math.random() * 2000));
    if (give.length) await this.sendHistory(give);
    if (want.length) await this.hello(); // they have more for some hours: our hello makes them send it
  }

  async sendHistory(hours) {
    const { positions, events } = await this.tracker.historyForHours(hours);
    // Pack into chunks that stay well under the broker's message size limit.
    let pos = [], ev = [], size = 0;
    const flush = async () => {
      if (!pos.length && !ev.length) return;
      await this.send("data", { pos, ev });
      pos = []; ev = []; size = 0;
      await new Promise((r) => setTimeout(r, 120));
    };
    // ~35 bytes per position after gzip; estimate on the raw JSON at roughly 1:3.
    for (const p of positions) { pos.push(p); size += JSON.stringify(p).length / 3; if (size > MAX_CHUNK) await flush(); }
    for (const e of events) { ev.push(e); size += JSON.stringify(e).length / 3; if (size > MAX_CHUNK) await flush(); }
    await flush();
  }
}

export { Sync, SYNC_DAYS };
