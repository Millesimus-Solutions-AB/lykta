// @ts-nocheck
/* Catch-up: positions sent while nobody in the family had Lykta open. The server can keep the family's encrypted packets
 * in its memory for a while (deploy/registrar/catchup.mjs), if the family has chosen that. This is the app's side: it
 * remembers the choice, asks for what was missed after connecting, and decrypts it here like any other packet.
 *
 * What was missed is replayed in order before live packets, so "left School" and "arrived at Home" get their real times.
 * They are listed under Activity, without alerts: they are old news. */
import * as M from "./protocol.js";

const WAIT_MS = 10_000;      // live packets are held back this long at most while waiting for an answer
const MARGIN_S = 10 * 60;    // clocks differ between devices and server: ask for a little more, duplicates are ignored
const TICK_MS = 20_000;
const enc = new TextEncoder(), dec = new TextDecoder();

/** One answer from the server: [version 1][1 if last][u16 number, from 0][u32 since], then per packet
 * [u32 arrived][u16 length][bytes]. */
function parseMissed(b) {
  if (b.length < 8 || b[0] !== 1) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), packets = [];
  for (let i = 8; i + 6 <= b.length;) {
    const at = v.getUint32(i), len = v.getUint16(i + 4);
    if (i + 6 + len > b.length) break;
    packets.push({ at, bytes: b.slice(i + 6, i + 6 + len) });
    i += 6 + len;
  }
  return { last: b[1] === 1, n: v.getUint16(2), since: v.getUint32(4), packets };
}

export class CatchUp extends EventTarget {
  constructor({ conn, tracker, channels }) {
    super();
    Object.assign(this, { conn, tracker, channels });
    try { this.choice = JSON.parse(localStorage.getItem(tracker.key("catch-up"))); } catch { /* unreadable: not chosen */ }
    this.choice ??= null;        // { on, u } once someone in the family has chosen
    this.until = Number(localStorage.getItem(tracker.key("heard-until"))) || 0; // connected and up to date until then (s)
    this.waiting = null;         // { since, packets, timer } while asking
    this.held = [];              // live packets that arrived meanwhile
    this.last = null;            // { at, n }: when it last fetched something, and how many positions
  }
  get on() { return !!this.choice?.on; }

  start() {
    this.onSync = (e) => {
      if (e.detail.sub === "keep") this.heardChoice(e.detail.payload);
      else if (e.detail.sub === "missed") void this.receive(e.detail.payload);
    };
    this.onStatus = (e) => (e.detail.status === "connected" ? this.connected() : this.lost());
    this.conn.addEventListener("sync", this.onSync);
    this.conn.addEventListener("status", this.onStatus);
    this.lastTick = Date.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }
  stop() {
    clearInterval(this.timer); clearTimeout(this.sayT);
    this.lost();
    this.conn.removeEventListener("sync", this.onSync);
    this.conn.removeEventListener("status", this.onStatus);
  }
  changed() { this.dispatchEvent(new CustomEvent("change")); }

  // ---- the choice, the same for the whole family. The server keeps it in memory too, so the apps repeat it.
  set(on) {
    this.choice = { on, u: Date.now() };
    this.store();
    this.say();
    this.until = Date.now() / 1000; // from now on
    if (!on) this.release();
  }
  store() { localStorage.setItem(this.tracker.key("catch-up"), JSON.stringify(this.choice)); this.changed(); }
  say() { this.conn.publish("lykta/keep", enc.encode(JSON.stringify(this.choice)), { retain: true }); }
  heardChoice(bytes) {
    let c; try { c = JSON.parse(dec.decode(bytes)); } catch { return; }
    if (!c || typeof c.on !== "boolean" || typeof c.u !== "number") return;
    this.served = c.u;
    if (c.u <= (this.choice?.u ?? 0)) return;
    const was = this.on;
    this.choice = { on: c.on, u: c.u };
    this.store();
    if (c.on && !was) this.ask();
    else if (!c.on) this.release();
  }

  // ---- asking for what was missed
  connected() {
    this.served = 0;
    this.failed = false;
    clearTimeout(this.sayT);
    // The server's copy arrives first if it has one. Ours is newer, or the server has restarted: tell it.
    this.sayT = setTimeout(() => { if (this.choice && this.choice.u > this.served) this.say(); }, 1500);
    if (this.on) this.ask();
  }
  lost() { this.release(); }
  tick() {
    const now = Date.now(), asleep = now - this.lastTick > 4.5 * TICK_MS;
    this.lastTick = now;
    if (this.conn.status !== "connected" || this.waiting || this.failed) return;
    // A phone that slept may still think it is connected: ask, rather than believe nothing was sent meanwhile.
    if (asleep && this.on) return this.ask();
    this.until = now / 1000;
    localStorage.setItem(this.tracker.key("heard-until"), String(Math.floor(this.until)));
  }
  ask() {
    if (this.waiting || this.conn.status !== "connected") return;
    const since = Math.max(0, Math.floor(this.until) - MARGIN_S);
    this.failed = false;
    this.waiting = { since, packets: [], next: 0, timer: null };
    this.wait();
    this.conn.publish("lykta/want", enc.encode(JSON.stringify({ since })));
  }
  wait() {
    clearTimeout(this.waiting.timer);
    // No answer: go on without, and ask from the same time at the next connection.
    this.waiting.timer = setTimeout(() => { this.failed = true; this.release(); }, WAIT_MS);
  }
  /** A live packet. True: held back until what was missed before it is in place. */
  hold(pkt) {
    if (!this.waiting) return false;
    this.held.push(pkt);
    return true;
  }
  release() {
    if (this.waiting) clearTimeout(this.waiting.timer);
    this.waiting = null;
    for (const p of this.held.splice(0)) this.tracker.onPacket(p);
  }

  async receive(bytes) {
    const w = this.waiting, msg = parseMissed(bytes);
    if (!w || !msg) return;
    this.wait(); // the server is there, maybe answering another device first
    // Answers go to all of the family's devices. One for a later time than we asked about is of no use, and one we only
    // heard the end of isn't complete.
    if (msg.since > w.since) return;
    if (msg.n === 0) { w.packets = []; w.next = 0; }
    if (msg.n !== w.next) return;
    w.next++;
    w.packets.push(...msg.packets);
    if (!msg.last) return;
    clearTimeout(w.timer);
    let n = 0;
    try { n = await this.replay(w.packets); } catch (e) { console.warn("catch-up:", e.message); }
    if (this.waiting !== w) return; // disconnected meanwhile
    this.until = Date.now() / 1000;
    if (n) this.last = { at: this.until, n };
    this.release();
    this.changed();
  }

  /** Decrypt and add them, oldest first. Returns how many positions were new. */
  async replay(packets) {
    const tr = this.tracker, earlier = [], odd = {};
    let n = 0;
    packets.sort((a, b) => a.at - b.at);
    for (const p of packets) {
      const pkt = await M.decodeEnvelope(p.bytes, this.channels, p.at);
      if (!pkt || pkt.type === "position-request") continue;
      const node = tr.node(pkt.from), before = node.pos_time;
      const t = pkt.type === "position" ? Math.round(pkt.data.time && Math.abs(pkt.data.time - pkt.t) < 600 ? pkt.data.time : pkt.t) : 0;
      if (pkt.type === "position" && before && t <= before) {
        // Older than the latest known (another device's history was faster): only the history needs it.
        const near = tr.wrongGps(node, pkt.data.lat, pkt.data.lon, t, pkt, (odd[pkt.from] ??= {}));
        const d = near ? { ...near, speed: 0 } : pkt.data;
        earlier.push({ node: pkt.from, t, lat: d.lat, lon: d.lon, alt: d.alt ?? null, speed: d.speed ?? null, heading: d.heading ?? null,
          sats: d.sats ?? null, snr: pkt.snr ?? null, rssi: pkt.rssi ?? null, hops: pkt.hops ?? null, battery: null });
        continue;
      }
      tr.onPacket(pkt, { quiet: true });
      if (node.pos_time !== before) n++;
    }
    if (earlier.length) n += (await tr.importHistory(earlier, [])).positions;
    if (n) { tr.emit("node", {}); tr.emit("synced", { positions: n, events: 0 }); }
    return n;
  }
}
