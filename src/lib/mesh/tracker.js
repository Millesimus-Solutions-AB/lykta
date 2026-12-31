// @ts-nocheck
/* Lykta tracking logic: nodes, zones, trips, ETA, alerts. All data stays in this browser.
 * Positions and events live in IndexedDB; nodes, zones and settings in localStorage. */
import { bearing, haversine } from "./geo.js";
import { parseGroupLink } from "./group.js";
import { HEARTBEAT_S, everySecs, longestGap } from "./radio.js";
import { readJson } from "./util.js";
import { deriveTrips, usualDestination, usualTrip, progressAlong } from "./trips.js";

const PALETTE = ["#e5484d", "#3e63dd", "#30a46c", "#f76b15", "#8e4ec6", "#12a594", "#d6409f", "#c99a00"];
const GUARD_M = 60; // GPS wanders 10–30 m even when still: alert beyond this

/** Something removed from the history: a position, or with kind an event. */
const isRemoval = (x) => !!x && typeof x.node === "string" && x.node.length < 20 && Number.isFinite(x.t) && Number.isFinite(x.u)
  && (x.kind == null || (typeof x.kind === "string" && x.kind.length < 20));
const removalKey = (x) => (x.kind ? `e:${x.node}:${x.kind}:${x.t}` : `p:${x.node}:${x.t}`);
/** A radio that got a new ID, as kept and synced: its old ID -> { to, name, u }. to null: the old ID is in use again. */
const isMove = (id, m) => /^![0-9a-f]{8}$/.test(id) && !!m && (m.to === null || /^![0-9a-f]{8}$/.test(m.to)) && m.to !== id && Number.isFinite(m.u);
const MAX_REMOVED = 300; // the settings the devices share stay small

/** How far away (m) a radio can be at most when it is heard this strongly (dBm) without a relay: free sight, a strong
 * transmitter and good antennas, so real distances are much shorter. */
const farthest = (rssi) => 10 ** ((5 - rssi) / 20);
/** How far (m) the GPS is assumed to be off before we have learned it for a tracker. Generous, so that nothing real is
 * hidden: it covers a gateway placed by hand on the map too. */
const GPS_OFF_M = 100;
/** How many positions next to the gateway it takes to have learned it fully. With one every 10 min: a night. */
const LEARN_FROM = 50;
/** Heard this strongly (dBm) by the gateway in a place, a tracker is still in that place, or just outside the door. */
const SAME_HOME_DBM = -50;
/** GPS positions the signal says are impossible are believed after all once they have kept coming this long (s): then it is
 * more likely that the gateway has been moved. */
const ODD_S = 30 * 60;
/** A tracker outside its place has left when the next position is outside too, or when none has come for this long (s). */
const LEAVE_S = 5 * 60;

/** Approximate radius of Meshtastic's reduced channel position precision. */
const precisionM = (bits) => (!bits || bits >= 32 ? null : Math.round(23300 / 2 ** (bits - 10)));
/** Fill a template's {values}. Events keep the template so each device can show them in its own language. */
const fill = (tpl, args) => tpl.replace(/\{(\w+)\}/g, (m, k) => (k === "dur" && args.dur_s != null ? fmtDur(args.dur_s)
  : k === "time" && args.at_s != null ? new Date(args.at_s * 1000).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })
  : k in args ? String(args[k] ?? "outside known places") : m));
/** Only short templates with plain values are accepted from other devices. */
function cleanTpl(ev) {
  if (typeof ev.tpl !== "string" || ev.tpl.length > 200 || !ev.args || typeof ev.args !== "object") return {};
  const args = {};
  for (const [k, v] of Object.entries(ev.args).slice(0, 10)) {
    if (v === null || typeof v === "number" || (typeof v === "string" && v.length <= 500)) args[k] = v;
  }
  return { tpl: ev.tpl, args };
}

function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 90) return `${sec} s`;
  const m = Math.round(sec / 60);
  return m < 90 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

// ---------------------------------------------------------------- IndexedDB
function idb(name) {
  return new Promise((res, rej) => {
    const r = indexedDB.open(name, 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains("positions")) {
        const p = db.createObjectStore("positions", { autoIncrement: true });
        p.createIndex("node_t", ["node", "t"]);
        p.createIndex("t", "t");
      }
      if (!db.objectStoreNames.contains("events")) {
        const e = db.createObjectStore("events", { keyPath: "id", autoIncrement: true });
        e.createIndex("t", "t");
      }
      // v2: usual trips, derived from positions (see trips.js)
      if (!db.objectStoreNames.contains("trips")) {
        const t = db.createObjectStore("trips", { autoIncrement: true });
        t.createIndex("node_start", ["node", "start"]);
        t.createIndex("start", "start");
      }
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

/** Per-node settings the family sets. profile: tracker profile (radio.js); admin_keys: radios this tracker was told to
 * accept changes from (informational); public_key: the radio's key, as read at setup (local only, not synced);
 * search: { since, prev } while the family is searching for it (prev: the profile to go back to afterwards).
 * Which radios are trusted is NOT a node setting: see trustedRadios(). */
const NODE_SETTINGS = ["alias", "color", "tracked", "kind", "guard", "profile", "admin_keys", "public_key", "search"];

/** Three heartbeats missed in a row, and a little (s). */
export const SILENT_S = 3 * HEARTBEAT_S + 600;
/** How long without a position before a tracker counts as silent (s): two in a row missed, if they come rarely. */
export const staleAfter = (profile, staleMinutes = 15) => Math.max(staleMinutes * 60, everySecs(profile) * 2.2);

class Tracker extends EventTarget {
  constructor(profile, opts = {}) {
    super();
    this.profile = profile;
    this.opts = { staleMinutes: 15, lowBattery: 20, keepDays: 60, tripDays: 365, learn: true, ...opts };
    this.trips = new Map();      // node -> learned trips (usual destinations and durations)
    this._rebuild = { ids: new Set(), timer: null };
    this.nodes = new Map();
    this.removed = new Map(); // removed from the history: see setRemoved
    this.moved = {};          // radios that got a new ID: see moveHistory
    this.zones = [];
    this.events = [];
    this.recent = new Map();     // node -> last ~10 min of points (for trips/ETA)
    this.seen = new Map();       // "from:id" -> t, de-duplicates packets heard via several gateways
    this._saveT = null;
      this._seq = 0;
  }

  key(k) { return `lykta:${this.profile}:${k}`; }

  // ---- the browser's database (history). The live map and the alerts must work without it: browsers close it on pages
  // left open for long (iPhones do), refuse it, or run out of space.
  async _open() {
    this._opening ??= idb(`lykta-${this.profile}`).then((db) => {
      if (this._closed) return db.close();
      this.db = db;
      db.onclose = () => { this.db = null; };
      // Another window of this browser forgot the family: let go, or its deletion waits for us.
      db.onversionchange = (e) => { db.close(); this.db = null; if (e.newVersion === null) { this._closed = true; this.emit("forgotten", {}); } };
    }).finally(() => { this._opening = null; });
    return this._opening;
  }
  _tx(stores, mode) {
    try {
      if (!this.db) throw new Error("The history can't be read right now");
      return this.db.transaction(stores, mode);
    } catch (e) {
      this.db = null;
      if (!this._closed) this._open().catch(() => {}); // ready for the next try
      throw e;
    }
  }
  /** All rows of an index in a range: tries once more when the database had been closed, and is empty without one. */
  async _rows(store, index, range) {
    const read = async () => reqP(this._tx(store).objectStore(store).index(index).getAll(range()));
    try { return await read(); } catch { /* opening it again */ }
    try { await this._opening; return await read(); } catch (e) { console.warn("history:", e?.message); return []; }
  }
  /** Store one row, opening the database again first if needed. Never throws. */
  _add(store, row, done) {
    const add = () => { this._tx(store, "readwrite").objectStore(store).add(row).onsuccess = (e) => done?.(e.target.result); };
    try { add(); } catch { this._opening?.then(add).catch((e) => console.warn("history:", e?.message)); }
  }

  async init() {
    await this._open().catch((e) => console.warn("history:", e?.message));
    const ls = (k, d) => readJson(this.key(k), d);
    this.moved = Object.fromEntries(Object.entries(ls("moved", {})).filter(([id, m]) => isMove(id, m)));
    for (const n of ls("nodes", [])) {
      if (n.zone != null) n.zone_since ??= n.pos_time; // missing after the first moves to a new ID (moveNode)
      this.nodes.set(n.id, n);
    }
    this.zones = ls("zones", []);
    this.group = ls("group", null); // { link, u }: the group of families we share gateways with (link null: left it)
    this.shares = ls("shares", {}); // trackers shared with a trip, and the gateway lent to one (trips.svelte.ts)
    this.zoneTombs = ls("zone-tombs", []); // deleted places, so a deletion syncs instead of coming back
    this.removed = new Map(ls("removed", []).filter(isRemoval).map((x) => [removalKey(x), x]));
    // A move that was interrupted (Lykta was closed): finish it before the history is shown.
    if (this.db && localStorage.getItem(this.key("moving"))) await this._moveRows().catch((e) => console.warn("history:", e?.message));
    if (this.db) {
      await this.reloadEvents();
      const since = Date.now() / 1000 - 900;
      const pts = await reqP(this._tx("positions").objectStore("positions").index("t").getAll(IDBKeyRange.lowerBound(since)));
      for (const p of pts) if (!this.isRemoved("p", p)) this._remember(p.node, p);
    }
    this._onStorage = (e) => { if (e.newValue && [this.key("zones"), this.key("zone-tombs"), this.key("removed"), this.key("moved")].includes(e.key)) this._mergeStored(); };
    addEventListener("storage", this._onStorage);
    if (this.db) {
      this.prune().catch((e) => console.warn("history:", e?.message));
      await this.loadTrips();
    }
    if (this.opts.learn) setTimeout(() => this.scheduleRebuild(), 2000); // catch up on history that arrived meanwhile
    return this;
  }

  /** Lykta may be open in several windows of the same browser. They share this storage, so take in what another window
   * changed (places, names) before writing or sharing ours; otherwise an old window would undo it. */
  _mergeStored() {
    const ls = (k) => readJson(this.key(k), []);
    const nodes = {};
    for (const n of ls("nodes")) if (n.su) nodes[n.id] = { ...n, tracked: !!n.tracked, u: n.su };
    this.mergeSyncState({ zones: ls("zones"), tombs: ls("zone-tombs"), nodes, removed: ls("removed"), moved: ls("moved") });
  }
  /** Stop listening to other windows. */
  close() { this._closed = true; this.db?.close(); removeEventListener("storage", this._onStorage); }

  save() {
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => {
      this._mergeStored();
      localStorage.setItem(this.key("nodes"), JSON.stringify([...this.nodes.values()]));
      localStorage.setItem(this.key("zones"), JSON.stringify(this.zones));
      localStorage.setItem(this.key("zone-tombs"), JSON.stringify(this.zoneTombs));
      localStorage.setItem(this.key("removed"), JSON.stringify([...this.removed.values()]));
      localStorage.setItem(this.key("moved"), JSON.stringify(this.moved));
    }, 300);
  }

  /** Delete what is older than we keep history. */
  async prune() {
    const deleteBefore = (store, index, days) => {
      const cutoff = Date.now() / 1000 - days * 86400;
      const request = this._tx(store, "readwrite").objectStore(store).index(index).openCursor(IDBKeyRange.upperBound(cutoff));
      request.onsuccess = () => { const row = request.result; if (row) { row.delete(); row.continue(); } };
    };
    deleteBefore("positions", "t", this.opts.keepDays);
    deleteBefore("events", "t", this.opts.keepDays);
    // Trips are small and summarise routines, so they are kept longer than raw positions.
    deleteBefore("trips", "start", this.opts.tripDays);
  }

  // ---- usual trips (learned on this device from its history; never synced or sent anywhere)
  async loadTrips() {
    const all = await reqP(this._tx("trips").objectStore("trips").getAll());
    this.trips = new Map();
    for (const t of all) (this.trips.get(t.node) || this.trips.set(t.node, []).get(t.node)).push(t);
  }
  tripsOf(id) { return this.trips.get(id) || []; }

  /** Re-derive trips for some radios (default: all tracked) a moment from now, batching bursts of changes. */
  scheduleRebuild(ids) {
    if (!this.opts.learn) return;
    for (const id of ids || [...this.nodes.values()].filter((n) => n.tracked).map((n) => n.id)) this._rebuild.ids.add(id);
    clearTimeout(this._rebuild.timer);
    this._rebuild.timer = setTimeout(() => {
      const list = [...this._rebuild.ids];
      this._rebuild.ids.clear();
      this.rebuildTrips(list).catch((e) => console.warn("trips:", e));
    }, 3000);
  }

  /** Trips are a cache of the positions: re-derive them for the stored history and keep older ones as they were. */
  async rebuildTrips(ids) {
    if (!this.db || !this.opts.learn) return;
    for (const id of ids) {
      const positions = await this.track(id, -Infinity, Infinity);
      if (!positions.length) continue;
      const t0 = positions[0].t;
      const derived = deriveTrips(id, positions, this.zones);
      await new Promise((res, rej) => {
        const tx = this._tx("trips", "readwrite");
        const st = tx.objectStore("trips");
        const r = st.index("node_start").openCursor(IDBKeyRange.bound([id, t0], [id, Infinity]));
        r.onsuccess = () => {
          const c = r.result;
          if (c) { c.delete(); c.continue(); return; }
          for (const t of derived) st.add(t);
        };
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
      this.trips.set(id, [...this.tripsOf(id).filter((t) => t.start < t0), ...derived]);
    }
    this.emit("node", {});
  }

  /** Turn learning on (rebuilds from history) or off (deletes everything learned). */
  async setLearning(on) {
    this.opts.learn = on;
    if (on) return this.scheduleRebuild();
    clearTimeout(this._rebuild.timer);
    await reqP(this._tx("trips", "readwrite").objectStore("trips").clear());
    this.trips = new Map();
    this.emit("node", {});
  }

  async destroy() {
    this._closed = true;
    this.db?.close();
    await new Promise((res) => { // blocked: another window still has it open; it is deleted when that one lets go
      const r = indexedDB.deleteDatabase(`lykta-${this.profile}`);
      r.onsuccess = r.onerror = r.onblocked = res;
    });
    clearTimeout(this._saveT); // or it would be written back
    for (const k of Object.keys(localStorage)) if (k.startsWith(this.key(""))) localStorage.removeItem(k);
  }

  // ---- nodes
  node(id, create = true) {
    let n = this.nodes.get(id);
    if (!n && create) {
      n = { id, num: parseInt(id.slice(1), 16), color: PALETTE[this.nodes.size % PALETTE.length], tracked: false };
      this.nodes.set(id, n);
    }
    return n;
  }
  name(n) { return (n && (n.alias || n.long_name || n.short_name || n.id)) || "Unknown"; }

  /* Radios trusted to change trackers over the mesh: their public keys are written into trackers as admin keys.
   * Kept on this device only and added only from a radio connected here (its key read from the radio itself), never
   * from synced data or mesh packets: anyone with the family channel key can send those. */
  trustedRadios() {
    return readJson(this.key("trusted-radios"), []);
  }
  trustRadio({ id, name, key }) {
    const list = this.trustedRadios().filter((r) => r.id !== id && r.key !== key);
    list.unshift({ id, name, key, added: Date.now() });
    localStorage.setItem(this.key("trusted-radios"), JSON.stringify(list));
    this.emit("settings", {});
  }
  untrustRadio(id) {
    localStorage.setItem(this.key("trusted-radios"), JSON.stringify(this.trustedRadios().filter((r) => r.id !== id)));
    this.emit("settings", {});
  }
  /** Admin keys for a tracker being set up: the newest 3 trusted radios. */
  adminKeys() { return this.trustedRadios().slice(0, 3).map((r) => r.key); }

  edit(id, patch) {
    const n = this.node(id, false);
    if (!n) return;
    for (const k of NODE_SETTINGS) if (k in patch) n[k] = patch[k];
    if ("guard" in patch) this.armGuard(n);
    if (patch.tracked && this.moved[id]?.to) this.moved[id] = { to: null, name: "", u: Math.max(Date.now(), this.moved[id].u + 1) }; // set up again under its old ID
    n.su = Date.now(); // settings changed: synced to the family's other devices
    if (n.tracked && n.lat != null && n.zone === undefined) this.zoneUpdate(n, n.lat, n.lon, n.pos_time, true);
    if (patch.tracked) this.scheduleRebuild([id]);
    this.save();
    this.emit("node", { node: this.view(n) });
    this.emit("settings", {});
  }

  /** The radio got a new ID (firmware 2.8 works it out from the radio's key): its settings and history here move along. */
  moveNode(from, to) {
    const a = this.node(from, false);
    if (!a || from === to) return false;
    const b = this.node(to), patch = {};
    for (const k of NODE_SETTINGS) if (a[k] !== undefined) patch[k] = a[k];
    if (a.is_gateway) b.is_gateway = true;
    for (const k of ["long_name", "short_name", "hw"]) b[k] ??= a[k];
    if (b.lat == null && a.lat != null) // until it reports under the new one
      for (const k of ["lat", "lon", "alt", "pos_time", "precision_bits", "zone", "zone_since", "trip_from", "trip_start", "battery", "last_heard"]) if (a[k] !== undefined) b[k] = a[k];
    this.edit(to, patch);
    return this.moveHistory(from, to);
  }

  // ---- a radio with a new ID: everything known under the old one goes to the new one, and the old one disappears. The move is
  // remembered and synced: each device moves its own copy, and whatever still arrives under the old ID ends up under the new.
  /** The ID a radio has now. */
  idNow(id) {
    for (let i = 0; i < 10 && this.moved?.[id]?.to; i++) id = this.moved[id].to;
    return id;
  }
  /** Is it the same radio? */
  _same(a, b) { return a === b || this.idNow(a) === this.idNow(b); }
  /** Move everything from one ID to another. Can't be undone. */
  async moveHistory(from, to) {
    const a = this.node(from, false), now = Date.now();
    if (!a || from === to) return false;
    const moves = { [from]: { to, name: this.name(a), u: Math.max(now, (this.moved[from]?.u ?? 0) + 1) } };
    if (this.moved[to]?.to) moves[to] = { to: null, name: "", u: Math.max(now, this.moved[to].u + 1) };
    await this._applyMoves(this._mergeMoved(moves));
    this.save();
    this.emit("settings", {}); // tells the other devices
    return true;
  }
  /** Takes in newer moves; returns the old IDs that now lead somewhere else. */
  _mergeMoved(moves) {
    const taken = [];
    // IDs in use again first: a radio that goes back to its old ID isn't a circle.
    const list = Object.entries(moves && typeof moves === "object" ? moves : {}).sort((a, b) => (a[1]?.to ? 1 : 0) - (b[1]?.to ? 1 : 0));
    for (const [id, m] of list) {
      const mine = this.moved[id];
      if (!isMove(id, m) || !(m.u > (mine?.u ?? 0))) continue;
      this.moved[id] = { to: m.to, name: String(m.name ?? "").slice(0, 60), u: m.u };
      if (m.to && this.idNow(m.to) === id) { mine ? (this.moved[id] = mine) : delete this.moved[id]; continue; } // a circle
      if (m.to) taken.push(id);
    }
    return taken;
  }
  /** The radios at once, their stored history right after. */
  async _applyMoves(ids) {
    if (!ids.length) return;
    localStorage.setItem(this.key("moving"), "1"); // until the history is moved too
    for (const id of ids) {
      const a = this.nodes.get(id);
      if (a) {
        const b = this.node(this.idNow(id));
        for (const k of ["long_name", "short_name", "hw"]) b[k] ??= a[k];
        if (a.pos_time && !(b.pos_time >= a.pos_time))
          for (const k of ["lat", "lon", "alt", "pos_time", "precision_bits", "zone", "zone_since", "trip_from", "trip_start"]) b[k] = a[k];
        b.last_heard = Math.max(a.last_heard || 0, b.last_heard || 0) || undefined;
        this.nodes.delete(id);
      }
      const to = this.idNow(id), pts = this.recent.get(id);
      if (pts) this.recent.set(to, [...pts.map((p) => ({ ...p, node: to })), ...(this.recent.get(to) || [])].sort((x, y) => x.t - y.t));
      this.recent.delete(id);
      this.emit("moved", { from: id, to });
    }
    for (const e of this.events) if (e.node) e.node = this.idNow(e.node);
    this.emit("node", {});
    try {
      if (!this.db) await this._open();
      await this._moveRows();
      await this.loadTrips();
      this.scheduleRebuild([...new Set(ids.map((id) => this.idNow(id)))].filter((id) => this.nodes.get(id)?.tracked));
      await this.reloadEvents();
    } catch (e) { console.warn("history:", e?.message); } // tried again the next time Lykta opens
    this.emit("removed", {}); // the history looks different now
    this.emit("node", {});
  }
  /** All of the history in one go: either everything is moved or nothing. */
  async _moveRows() {
    const olds = Object.keys(this.moved).filter((id) => this.moved[id].to);
    await new Promise((res, rej) => {
      const tx = this._tx(["positions", "events", "trips"], "readwrite");
      const ps = tx.objectStore("positions");
      const each = (request, fn) => { request.onsuccess = () => { const c = request.result; if (c) { fn(c); c.continue(); } }; };
      for (const id of olds) {
        const to = this.idNow(id);
        each(ps.index("node_t").openCursor(IDBKeyRange.bound([id, -Infinity], [id, Infinity])), (c) => {
          const row = c.value, key = c.primaryKey;
          ps.index("node_t").count(IDBKeyRange.only([to, row.t])).onsuccess = (e) => (e.target.result ? ps.delete(key) : ps.put({ ...row, node: to }, key));
        });
        each(tx.objectStore("trips").index("node_start").openCursor(IDBKeyRange.bound([id, -Infinity], [id, Infinity])), (c) => c.update({ ...c.value, node: to }));
      }
      each(tx.objectStore("events").openCursor(), (c) => { if (olds.includes(c.value.node)) c.update({ ...c.value, node: this.idNow(c.value.node) }); });
      tx.oncomplete = res;
      tx.onerror = tx.onabort = () => rej(tx.error);
    });
    localStorage.removeItem(this.key("moving"));
  }

  // ---- zones
  addZone(z) {
    // Random ids: two devices adding a place at the same moment must not collide.
    let id;
    do id = Date.now() * 1000 + Math.floor(Math.random() * 1000); while (this.zones.some((x) => x.id === id));
    const zone = { kind: "other", radius: 80, ...z, id, u: Date.now() };
    this.zones.push(zone); this.save(); this.emit("zones", {}); this.emit("settings", {});
    return zone;
  }
  /** Give Home a first location (from the home gateway), unless there is a Home or one was already placed this way:
   * a Home the family deleted or moved stays as they left it. */
  seedHome(name, lat, lon) {
    const flag = this.key("home-seeded");
    if (this.zones.some((z) => z.kind === "home") || localStorage.getItem(flag)) return null;
    localStorage.setItem(flag, "1");
    return this.addZone({ name, kind: "home", lat, lon, radius: 60 });
  }
  /** Places from a setup link: keep their ids, so the same place isn't duplicated once devices sync. */
  importZones(zones) {
    for (const z of zones) {
      if (z.id != null && this.zones.some((x) => x.id === z.id)) continue;
      if (z.id == null) { this.addZone(z); continue; }
      this.zones.push({ kind: "other", radius: 80, ...z, u: z.u || 0 });
    }
    this.save(); this.emit("zones", {});
  }
  updateZone(id, patch) {
    const z = this.zones.find((x) => x.id === id);
    if (z) { Object.assign(z, patch, { u: Date.now() }); this.save(); this.emit("zones", {}); this.emit("settings", {}); }
  }
  deleteZone(id) {
    this._dropZone(id);
    this.zoneTombs = [...this.zoneTombs.filter((t) => t.id !== id), { id, u: Date.now() }];
    this.save(); this.emit("zones", {}); this.emit("settings", {});
  }
  _dropZone(id) {
    this.zones = this.zones.filter((z) => z.id !== id);
    for (const n of this.nodes.values()) {
      if (n.zone === id) n.zone = null;
      if (n.trip_from === id) n.trip_from = null;
    }
  }

  // ---- group of families (see group.js)
  _storeGroup(group) {
    this.group = group;
    localStorage.setItem(this.key("group"), JSON.stringify(group));
    this.emit("group", {});
  }
  /** Join (link object) or leave (null); synced to the family's other devices. */
  setGroup(link) { this._storeGroup({ link, u: Date.now() }); this.emit("settings", {}); }

  // ---- trips (see trip.js): what the family shares, by id. { …, u } or, once it is over and done with, { gone, u }
  _storeShares(shares) {
    const cutoff = Date.now() - 90 * 86400_000;
    this.shares = Object.fromEntries(Object.entries(shares).filter(([, s]) => !s.gone || s.u > cutoff));
    localStorage.setItem(this.key("shares"), JSON.stringify(this.shares));
    this.emit("shares", {});
  }
  /** rec null: remove. Synced to the family's other devices. */
  setShare(id, rec) {
    this._storeShares({ ...this.shares, [id]: { ...(rec ?? { gone: true }), u: Math.max(Date.now(), (this.shares[id]?.u ?? 0) + 1) } });
    this.emit("settings", {});
  }

  // ---- sync: settings (places + node names/colours/tracked), merged per item, last change wins
  syncState() {
    this._mergeStored();
    const cutoff = Date.now() - 90 * 86400_000;
    this.zoneTombs = this.zoneTombs.filter((t) => t.u > cutoff);
    const nodes = {};
    const info = {};
    for (const n of this.nodes.values()) {
      if (n.su) nodes[n.id] = { alias: n.alias ?? null, color: n.color, tracked: !!n.tracked, kind: n.kind ?? null, guard: !!n.guard,
        profile: n.profile ?? null, admin_keys: n.admin_keys ?? null, u: n.su };
      if (n.long_name || n.short_name) info[n.id] = { long_name: n.long_name, short_name: n.short_name, hw: n.hw };
    }
    // Devices with an older Lykta don't know about moves. They get the old ID as a radio that isn't tracked, or they would keep
    // telling us that we lack it.
    for (const [id, m] of Object.entries(this.moved)) if (m.to) {
      nodes[id] = { alias: m.name, color: PALETTE[0], tracked: false, kind: null, guard: false, profile: null, admin_keys: null, u: Math.max(m.u, m.seen ?? 0) };
      info[id] = { long_name: m.name, short_name: "" };
    }
    return { zones: this.zones.map(({ id, name, kind, lat, lon, radius, u }) => ({ id, name, kind, lat, lon, radius, u: u || 0 })),
      tombs: this.zoneTombs, nodes, info, group: this.group ?? undefined, shares: Object.keys(this.shares).length ? this.shares : undefined,
      removed: this.removed.size ? [...this.removed.values()] : undefined,
      moved: Object.keys(this.moved).length ? Object.fromEntries(Object.entries(this.moved).map(([id, { to, name, u }]) => [id, { to, name, u }])) : undefined };
  }

  /** Merge another device's settings. Returns true if this device has changes the other one lacks. */
  mergeSyncState(remote) {
    let changed = false, localNewer = false;
    const tombs = new Map(this.zoneTombs.map((t) => [t.id, t.u]));
    for (const t of remote.tombs || []) if (!(tombs.get(t.id) >= t.u)) tombs.set(t.id, t.u);
    const remoteZones = new Map((remote.zones || []).map((z) => [z.id, z]));

    // Places copied by an old setup link have different ids on each device: treat the same place as one.
    for (const rz of remoteZones.values()) {
      if (this.zones.some((z) => z.id === rz.id)) continue;
      const twin = this.zones.find((z) => !z.u && z.kind === rz.kind && z.name === rz.name && haversine(z.lat, z.lon, rz.lat, rz.lon) < 30);
      if (twin) {
        for (const n of this.nodes.values()) { if (n.zone === twin.id) n.zone = rz.id; if (n.trip_from === twin.id) n.trip_from = rz.id; }
        twin.id = rz.id; changed = true;
      }
    }
    for (const [id, rz] of remoteZones) {
      if ((tombs.get(id) ?? -1) >= (rz.u || 0)) continue;
      const lz = this.zones.find((z) => z.id === id);
      if (!lz) { this.zones.push({ ...rz }); changed = true; }
      else if ((rz.u || 0) > (lz.u || 0)) { Object.assign(lz, rz); changed = true; }
      else if ((lz.u || 0) > (rz.u || 0)) localNewer = true;
    }
    for (const lz of [...this.zones]) {
      const tu = tombs.get(lz.id);
      if (tu != null && tu >= (lz.u || 0)) { this._dropZone(lz.id); changed = true; }
      else if (!remoteZones.has(lz.id) && !(remote.tombs || []).some((t) => t.id === lz.id)) localNewer = true;
    }
    if ([...tombs.keys()].some((id) => !(remote.tombs || []).some((t) => t.id === id))) localNewer = true;
    this.zoneTombs = [...tombs].map(([id, u]) => ({ id, u }));

    const moves = this._mergeMoved(remote.moved);
    if (Object.entries(this.moved).some(([id, m]) => m.u > (remote.moved?.[id]?.u ?? 0))) localNewer = true;

    const remoteNodes = remote.nodes || {};
    for (const [id, rn] of Object.entries(remoteNodes)) {
      if (this.moved[id]?.to) { if (rn.u > this.moved[id].u) this.moved[id].seen = Math.max(rn.u, this.moved[id].seen ?? 0); continue; }
      const n = this.node(id);
      if (!n.su || rn.u > n.su) {
        const guardChanged = !!n.guard !== !!rn.guard;
        Object.assign(n, { alias: rn.alias, color: rn.color, tracked: rn.tracked, kind: rn.kind ?? n.kind ?? null, guard: !!rn.guard,
          profile: rn.profile ?? n.profile ?? null, admin_keys: rn.admin_keys ?? n.admin_keys ?? null, su: rn.u });
        if (guardChanged) this.armGuard(n);
        changed = true;
      }
      else if (n.su > rn.u) localNewer = true;
    }
    for (const n of this.nodes.values()) if (n.su && !remoteNodes[n.id]) localNewer = true;
    // Radio names heard by another device (radios announce them only every few hours).
    const remoteInfo = remote.info || {};
    for (const [id, ri] of Object.entries(remoteInfo)) {
      if (this.moved[id]?.to) continue;
      const n = this.node(id);
      if (!n.long_name && !n.short_name && (ri.long_name || ri.short_name)) {
        Object.assign(n, { long_name: ri.long_name, short_name: ri.short_name, hw: n.hw ?? ri.hw }); changed = true;
      }
    }
    for (const n of this.nodes.values()) if ((n.long_name || n.short_name) && !remoteInfo[n.id]) localNewer = true;

    // The group joined or left on another of the family's devices.
    const ru = Number(remote.group?.u) || 0, lu = this.group?.u || 0;
    if (ru > lu) this._storeGroup({ link: parseGroupLink(remote.group.link), u: ru });
    else if (lu > ru) localNewer = true;

    const theirs = remote.shares || {}, merged = { ...this.shares };
    for (const [id, s] of Object.entries(theirs)) if (s && s.u > (merged[id]?.u ?? 0)) merged[id] = s;
    if (Object.entries(merged).some(([id, s]) => s !== this.shares[id])) this._storeShares(merged);
    const old = Date.now() - 90 * 86400_000;
    if (Object.entries(this.shares).some(([id, s]) => s.u > (theirs[id]?.u ?? 0) && !(s.gone && s.u <= old))) localNewer = true;

    const taken = this._mergeRemoved(remote.removed);
    if (taken.length) { void this._applyRemoved(taken); changed = true; }
    const known = new Map((Array.isArray(remote.removed) ? remote.removed : []).filter(isRemoval).map((x) => [removalKey(x), x.u]));
    if ([...this.removed].some(([k, x]) => x.u > (known.get(k) ?? 0))) localNewer = true;

    if (moves.length) { void this._applyMoves(moves); changed = true; }

    if (changed) {
      for (const n of this.nodes.values()) if (n.lat != null && n.tracked) this.zoneUpdate(n, n.lat, n.lon, n.pos_time, true);
      this.save(); this.emit("zones", {}); this.emit("node", {});
    }
    return localNewer;
  }

  // ---- sync: history
  /** { hour: [positions, events] } since t0 (seconds). */
  async historyCounts(t0) {
    if (!this.db) await this._open();
    const out = {};
    const tx = this._tx(["positions", "events"]);
    const [pos, ev] = await Promise.all([
      reqP(tx.objectStore("positions").index("t").getAll(IDBKeyRange.lowerBound(t0))),
      reqP(tx.objectStore("events").index("t").getAll(IDBKeyRange.lowerBound(t0))),
    ]);
    for (const p of pos) (out[Math.floor(p.t / 3600)] ??= [0, 0])[0]++;
    for (const e of ev) (out[Math.floor(e.t / 3600)] ??= [0, 0])[1]++;
    return out;
  }
  async historyForHours(hours) {
    if (!this.db) await this._open();
    const tx = this._tx(["positions", "events"]);
    const positions = [], events = [];
    for (const h of hours.sort((a, b) => a - b)) {
      const r = IDBKeyRange.bound(h * 3600, h * 3600 + 3599.999);
      const [p, e] = await Promise.all([reqP(tx.objectStore("positions").index("t").getAll(r)), reqP(tx.objectStore("events").index("t").getAll(r))]);
      positions.push(...p);
      events.push(...e.map(({ t, node, kind, text, tpl, args }) => (tpl ? { t, node, kind, text, tpl, args } : { t, node, kind, text })));
    }
    return { positions, events };
  }
  /** Store history from another device, skipping what is already here. Returns how many were new. */
  async importHistory(positions, events) {
    if (!this.db) await this._open();
    const now = (x) => (x && this.moved[x.node]?.to ? { ...x, node: this.idNow(x.node) } : x); // from a device that hasn't moved it yet
    positions = positions.map(now); events = events.map(now);
    const count = { positions: 0, events: 0 };
    await new Promise((res, rej) => {
      const tx = this._tx(["positions", "events"], "readwrite");
      const ps = tx.objectStore("positions"), es = tx.objectStore("events");
      for (const p of positions) {
        if (!p || typeof p.node !== "string" || typeof p.t !== "number" || typeof p.lat !== "number" || typeof p.lon !== "number") continue;
        const t = Math.round(p.t);
        ps.index("node_t").count(IDBKeyRange.only([p.node, t])).onsuccess = (e) => {
          if (e.target.result) return;
          ps.add({ ...p, t }); count.positions++;
        };
      }
      for (const ev of events) {
        if (!ev || typeof ev.t !== "number" || typeof ev.text !== "string") continue;
        // The same event is usually created on every device that was open; allow a little clock difference.
        es.index("t").getAll(IDBKeyRange.bound(ev.t - 120, ev.t + 120)).onsuccess = (e) => {
          // Same kind for the same radio within 2 min = the same event (texts like "silent for 15 min" can differ by
          // a minute between devices). Messages must match exactly.
          if (e.target.result.some((x) => x.node === ev.node && x.kind === ev.kind && (ev.kind !== "message" || x.text === ev.text))) return;
          es.add({ t: ev.t, node: ev.node, kind: ev.kind, text: ev.text, ...cleanTpl(ev) }); count.events++;
        };
      }
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    // Newer than what we show: update the last known position (quietly, without alerts).
    let latest = new Map();
    for (const p of positions) if (p?.node && !this.isRemoved("p", p) && (!latest.get(p.node) || p.t > latest.get(p.node).t)) latest.set(p.node, p);
    for (const [id, p] of latest) {
      const n = this.node(id);
      if (!n.pos_time || p.t > n.pos_time) {
        Object.assign(n, { lat: p.lat, lon: p.lon, alt: p.alt ?? null, sats: p.sats ?? null, pos_time: p.t, speed: p.speed ?? null, heading: p.heading ?? null });
        n.last_heard = Math.max(n.last_heard || 0, p.t);
        this._remember(id, p);
        this.zoneUpdate(n, p.lat, p.lon, p.t, true);
      }
    }
    if (count.events) await this.reloadEvents();
    if (count.positions) this.scheduleRebuild([...latest.keys()].filter((id) => this.nodes.get(id)?.tracked));
    if (count.positions || count.events) { this.save(); this.emit("node", {}); this.emit("synced", count); }
    return count;
  }
  async reloadEvents() {
    const all = await this._rows("events", "t", () => IDBKeyRange.lowerBound(Date.now() / 1000 - 7 * 86400));
    this.events = all.filter((e) => !this.isRemoved("e", e)).slice(-200).reverse();
  }

  // ---- removed from the history: a wrong position, or an event it caused. What is removed is remembered, not erased. Otherwise
  // the family's other devices, which have it too, would send it back. It ages out with the rest of the history.
  isRemoved(what, x) {
    if (what === "p") {
      if (this.removed.get(`p:${x.node}:${x.t}`)?.gone) return true;
      for (const id in this.moved) if (this.removed.get(`p:${id}:${x.t}`)?.gone && this._same(id, x.node)) return true; // removed before it moved
      return false;
    }
    // Each device creates its own copy of an event, and their clocks can differ a little (as in importHistory).
    for (const r of this.removed.values()) if (r.gone && r.kind === x.kind && this._same(r.node, x.node) && Math.abs(r.t - x.t) <= 120) return true;
    return false;
  }
  /** what: "p" a position, "e" an event. gone false: undo. */
  async setRemoved(what, x, gone = true) {
    let r = { node: x.node, t: x.t, ...(what === "e" && { kind: x.kind }) };
    // Undoing what another device removed: its time may differ. Or it was removed before the radio got its new ID.
    const same = [...this.removed.values()].find((o) => o.kind === r.kind && this._same(o.node, x.node) && Math.abs(o.t - x.t) <= (what === "e" ? 120 : 0));
    if (same) r = { node: same.node, t: same.t, ...(same.kind && { kind: same.kind }) };
    const before = this.removed.get(removalKey(r))?.u ?? 0;
    r = { ...r, gone, u: Math.max(Date.now(), before + 1) };
    this._mergeRemoved([r]);
    await this._applyRemoved([r]);
    this.save();
    this.emit("settings", {}); // tells the other devices
  }
  /** Takes in newer entries; returns those that changed something. */
  _mergeRemoved(list) {
    const oldest = Date.now() / 1000 - this.opts.keepDays * 86400, taken = [];
    for (const x of Array.isArray(list) ? list : []) {
      if (!isRemoval(x) || x.t < oldest || !(x.u > (this.removed.get(removalKey(x))?.u ?? 0))) continue;
      const { node, t, kind, u } = x, r = { node, t, ...(kind && { kind }), gone: !!x.gone, u };
      this.removed.set(removalKey(r), r);
      taken.push(r);
    }
    const keep = [...this.removed].filter(([, x]) => x.t >= oldest).sort((a, b) => b[1].u - a[1].u || (a[0] < b[0] ? -1 : 1)).slice(0, MAX_REMOVED);
    this.removed = new Map(keep);
    return taken.filter((x) => this.removed.has(removalKey(x)));
  }
  async _applyRemoved(list) {
    if (list.some((x) => x.kind)) await this.reloadEvents();
    const ids = [...new Set(list.filter((x) => !x.kind).map((x) => this.idNow(x.node)))];
    for (const id of ids) {
      const n = this.nodes.get(id);
      this.recent.set(id, (this.recent.get(id) || []).filter((p) => !this.isRemoved("p", p)));
      if (!n?.pos_time || !this.isRemoved("p", { node: id, t: n.pos_time })) continue;
      // It was the latest one, so the marker stood there: go back to the one before.
      const p = (await this.track(id, n.pos_time - 86400, n.pos_time)).at(-1);
      if (!p) continue;
      Object.assign(n, { lat: p.lat, lon: p.lon, alt: p.alt ?? null, sats: p.sats ?? null, pos_time: p.t, speed: p.speed ?? null, heading: p.heading ?? null, leaving: null });
      this.zoneUpdate(n, p.lat, p.lon, p.t, true);
      this.save();
    }
    if (ids.length) this.scheduleRebuild(ids);
    this.emit("removed", {});
    this.emit("node", {});
  }

  // ---- events
  emit(type, detail) {
    if (type === "zones") this.scheduleRebuild(); // places define trips
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  /** tpl is English with {values}; `text` keeps the filled-in English for older app versions. */
  event(nodeId, kind, tpl, args, { alert = true, t, quiet = false } = {}) {
    const ev = { t: t || Date.now() / 1000, node: nodeId, kind, text: fill(tpl, args), tpl, args };
    Object.defineProperty(ev, "key", { value: "live-" + (++this._seq), enumerable: false });
    this._add("events", ev, (id) => { ev.id = id; });
    // Newest first. One about something that arrived late (or was missed) belongs further down.
    const at = this.events.findIndex((e) => e.t <= ev.t);
    this.events.splice(at < 0 ? this.events.length : at, 0, ev);
    this.events.length = Math.min(this.events.length, 300);
    if (!quiet) this.emit("event", { event: ev, alert });
  }

  // ---- ingest
  /** viaGroup: another family's gateway heard it (group.js), which says nothing about our own gateway. */
  onPacket(pkt, { quiet = false } = {}) {
    if (!pkt || !pkt.from) return;
    if (this.moved?.[pkt.from]?.to) { // late packets from before it got its new ID
      if (pkt.type === "nodeinfo") return;
      pkt = { ...pkt, from: this.idNow(pkt.from) };
    }
    // Before the duplicate check: our gateway works even if a neighbour's copy got here first.
    if (!quiet && !pkt.viaGroup) this.heardSomething(this.node(pkt.from));
    if (pkt.id) {
      const k = pkt.from + ":" + pkt.id;
      if (this.seen.has(k)) return;
      this.seen.set(k, pkt.t);
      if (this.seen.size > 5000) this.seen.delete(this.seen.keys().next().value);
    }
    const n = this.node(pkt.from);
    const t = pkt.t || Date.now() / 1000;
    n.last_heard = Math.max(t, n.last_heard || 0);
    for (const k of ["snr", "rssi", "hops"]) if (pkt[k] != null) n[k] = pkt[k];
    if (pkt.gateway && pkt.gateway !== "direct") n.gateway = pkt.gateway;
    if (pkt.gateway === n.id) n.is_gateway = true; // a gateway uplinks its own packets: that's how we know it is one
    const d = pkt.data || {};
    let point = null;

    if (pkt.type === "position") {
      point = this.onPosition(n, d, t, pkt, quiet);
      // A gateway stands at home: its (usually fixed) position gives Home a first location, once.
      if (point && n.is_gateway && !n.tracked) this.emit("gateway-position", { lat: point.lat, lon: point.lon });
    }
    else if (pkt.type === "telemetry") {
      for (const [k, v] of Object.entries(d)) if (v != null) n[k] = v;
      this.batterySample(n, d.battery, t);
      const low = this.opts.lowBattery, b = n.battery;
      if (n.tracked && b != null && b <= 100) {
        if (b <= low && !n.low_batt) { n.low_batt = true; this.event(n.id, "battery", "{name}'s tracker battery is at {pct}%", { name: this.name(n), pct: b }, { t, quiet }); }
        else if (b > low + 5) n.low_batt = false;
      }
    } else if (pkt.type === "nodeinfo") {
      const known = n.long_name;
      for (const [k, v] of Object.entries(d)) if (v != null && v !== "") n[k] = v;
      if (n.long_name !== known) this.emit("settings", {});
    } else if (pkt.type === "text" && d.text) {
      this.event(n.id, "message", "{name}: {text}", { name: this.name(n), text: d.text }, { alert: !!n.tracked, t, quiet });
    }

    const slow = everySecs(n.profile) && n.pos_time && t - n.pos_time < staleAfter(n.profile);
    if (n.stale && (pkt.type === "position" || n.zone != null || slow)) {
      n.stale = false;
      this.event(n.id, "online", "{name}'s tracker is reporting again", { name: this.name(n) }, { t, quiet });
    }
    this.save();
    if (!quiet) this.emit("node", { node: this.view(n), point, heard: true });
  }

  onPosition(n, d, rxT, pkt, quiet) {
    let { lat, lon } = d;
    if (lat == null || (lat === 0 && lon === 0)) return null;
    const t = Math.round(d.time && Math.abs(d.time - rxT) < 600 ? d.time : rxT); // whole seconds: same key on every device
    if (n.pos_time && t <= n.pos_time) return null;  // old or duplicate
    // Indoors the GPS can be hundreds of metres wrong. The signal can't: next to the gateway is next to the gateway.
    const near = this.wrongGps(n, lat, lon, t, pkt);
    if (near) {
      ({ lat, lon } = near);
      d = { ...d, lat, lon, alt: null, speed: 0, heading: null, precision_bits: undefined };
    }
    let speed = d.speed ?? null, heading = n.heading ?? null;
    if (n.lat != null) {
      const dt = t - n.pos_time, dist = haversine(n.lat, n.lon, lat, lon);
      if (speed == null && dt > 0) speed = dt < 900 ? dist / dt : 0;
    }
    // Direction: measured from where it was last set, not from the previous report. A slow walker reporting often
    // moves only a few metres between reports, and comparing those (with GPS jitter) leaves the arrow stuck or wrong.
    const from = n.heading_from;
    if (!from || (n.pos_time && t - n.pos_time > 900)) n.heading_from = { lat, lon }; // first fix, or after a long gap
    else if (haversine(from.lat, from.lon, lat, lon) > 15) {
      heading = bearing(from.lat, from.lon, lat, lon);
      n.heading_from = { lat, lon };
    }
    // Better: the direction from the tracker's own GPS, which is the way it was going right then. Between two reports a
    // street can bend several times. At a crawl the GPS direction is only noise.
    if (d.heading != null && speed >= 0.8) heading = d.heading;
    const p = { node: n.id, t, lat, lon, alt: d.alt ?? null, speed, heading, sats: d.sats ?? null,
      snr: pkt.snr ?? null, rssi: pkt.rssi ?? null, hops: pkt.hops ?? null, battery: n.battery ?? null };
    this._add("positions", p);
    this._remember(n.id, p);
    Object.assign(n, { lat, lon, alt: p.alt, sats: p.sats, precision_bits: d.precision_bits, pos_time: t, speed, heading,
      // Set only when the GPS found the position well before it was sent (trackers with a long time between positions).
      fix_time: d.fix_time && t - d.fix_time > 600 && t - d.fix_time < 7 * 86400 ? d.fix_time : null });
    this.zoneUpdate(n, lat, lon, t, quiet, this.besideGateway(n, pkt));
    this.guardCheck(n, lat, lon, t, quiet);
    return p;
  }

  /** The family's gateway, if it heard this packet straight from the tracker and we know where it stands. */
  heardBy(n, pkt) {
    const gw = pkt.gateway !== n.id && this.nodes.get(pkt.gateway);
    return gw?.is_gateway && !gw.tracked && gw.lat != null && pkt.hops === 0 && pkt.rssi < 0 ? gw : null;
  }
  /** The gateway, when the tracker is in the same home. Not once the signal and the GPS have disagreed for long. */
  besideGateway(n, pkt) {
    const gw = this.heardBy(n, pkt);
    return gw && pkt.rssi >= SAME_HOME_DBM && !n.odd_since ? gw : null;
  }

  /** How far (m) from the gateway this tracker's GPS usually says it is, when the signal shows that it is next to it.
   * Goes little by little from the generous first guess to what we have seen. */
  usualGpsError(n) {
    const seen = [...(n.gps_off ?? [])].sort((a, b) => a - b);
    if (!seen.length) return GPS_OFF_M;
    const usual = seen[Math.floor(0.9 * (seen.length - 1))]; // nine out of ten are closer than this
    const learned = seen.length / LEARN_FROM;
    return learned * usual + (1 - learned) * GPS_OFF_M;
  }

  /** The place of the family's own gateway, when it hears the tracker so well that it can't be where its GPS says.
   * odd: where to remember since when they disagree. Other than the tracker itself for positions that come afterwards. */
  wrongGps(n, lat, lon, t, pkt, odd = n) {
    const gw = this.heardBy(n, pkt);
    if (!gw) return null;
    const off = haversine(gw.lat, gw.lon, lat, lon);
    const limit = farthest(pkt.rssi) + this.usualGpsError(n) + (precisionM(gw.precision_bits) || 0) + (precisionM(n.precision_bits) || 0);
    if (off <= limit) odd.odd_since = null;
    else {
      odd.odd_since ??= t;
      if (t - odd.odd_since < ODD_S) return { lat: gw.lat, lon: gw.lon };
    }
    if (odd === n && pkt.rssi >= SAME_HOME_DBM) n.gps_off = [...(n.gps_off ?? []), Math.round(off)].slice(-LEARN_FROM);
    return null;
  }

  // ---- movement alarm: for things that should stay put (a parked bike). Remembers where it was when the alarm was
  // switched on (or at the next position) and alerts once when it is more than GUARD_M away from there.
  armGuard(n) {
    n.guard_at = n.guard && n.lat != null ? { lat: n.lat, lon: n.lon } : null;
    n.guard_alarm = null;
  }

  guardCheck(n, lat, lon, t, quiet) {
    if (!n.guard) return;
    if (!n.guard_at) { n.guard_at = { lat, lon }; return; }
    if (n.guard_alarm) return;
    const d = haversine(n.guard_at.lat, n.guard_at.lon, lat, lon);
    if (d > Math.max(GUARD_M, 2 * (precisionM(n.precision_bits) || 0))) {
      n.guard_alarm = t;
      this.event(n.id, "moved", "{name} is moving: {m} m from where it was left", { name: this.name(n), m: Math.round(d) }, { t, quiet });
    }
  }

  _remember(id, p) {
    const arr = this.recent.get(id) || [];
    arr.push(p);
    while (arr.length && arr[0].t < p.t - 600) arr.shift();
    this.recent.set(id, arr);
  }

  /** beside: the gateway, when the signal shows that the tracker is next to it. */
  zoneUpdate(n, lat, lon, t, quiet, beside = null) {
    const name = this.name(n);
    const cur = this.zones.find((z) => z.id === n.zone);
    if (cur) {
      const d = haversine(cur.lat, cur.lon, lat, lon);
      if (d <= cur.radius + Math.max(15, 0.15 * cur.radius)) { n.leaving = null; return; }  // hysteresis against GPS jitter
      if (beside && d <= cur.radius + 200 && haversine(cur.lat, cur.lon, beside.lat, beside.lon) <= cur.radius) { n.leaving = null; return; }
      // One position outside can be a GPS jump. Inside another place it isn't: that is an arrival.
      if (!quiet && !n.leaving && !this.zones.some((z) => haversine(z.lat, z.lon, lat, lon) <= z.radius)) {
        n.leaving = { t, at: Date.now() / 1000 };
        return;
      }
      this.leave(n, cur, n.leaving?.t ?? t, quiet);
    }
    n.leaving = null;
    const inside = this.zones
      .map((z) => [haversine(z.lat, z.lon, lat, lon), z])
      .filter(([d, z]) => d <= z.radius)
      .sort((a, b) => a[0] - b[0]);
    if (inside.length) {
      const z = inside[0][1];
      if (n.tracked) {
        const src = this.zones.find((x) => x.id === n.trip_from);
        if (src && src.id !== z.id && n.trip_start) {
          this.event(n.id, "arrive", "{name} arrived at {place} ({dur} from {from})", { name, place: z.name, dur_s: Math.round(t - n.trip_start), from: src.name }, { t, quiet });
          this.scheduleRebuild([n.id]);
        } else this.event(n.id, "enter", "{name} is at {place}", { name, place: z.name }, { t, quiet });
      }
      n.zone = z.id; n.zone_since = t; n.trip_from = null; n.trip_start = null;
    } else if (n.zone === undefined) n.zone = null;
  }

  leave(n, zone, t, quiet = false) {
    n.leaving = null;
    n.zone = null; n.zone_since = t; n.trip_from = zone.id; n.trip_start = t;
    if (n.tracked) this.event(n.id, "depart", "{name} left {place}", { name: this.name(n), place: zone.name }, { t, quiet });
  }

  // ---- battery forecast
  /** Battery readings since the last charge, at most one per 10 min, kept for 3 days on this device only (each device
   * hears the tracker's battery reports itself). Above 100 means on USB power: charging, so the series starts over. */
  batterySample(n, b, t) {
    if (b == null) return;
    if (b > 100) { n.batt = []; return; }
    const s = n.batt || [];
    const last = s[s.length - 1];
    if (last && b >= last[1] + 3) s.length = 0;      // went up: it was charged
    if (!s.length || t - s[s.length - 1][0] >= 600) s.push([Math.round(t), b]);
    while (s.length && s[0][0] < t - 3 * 86400) s.shift();
    n.batt = s;
  }

  /** When the battery runs out, from the trend since the last charge (least squares over up to 2 days). Battery
   * percentages come from the cell voltage, which doesn't fall evenly, so this is "around", never exact.
   * Null until there are a few readings over at least 2 hours with a clear drop. */
  batteryForecast(n) {
    const s = (n.batt || []).filter(([t]) => t > (n.batt.at(-1)?.[0] ?? 0) - 2 * 86400);
    if (s.length < 4 || n.battery == null || n.battery > 100) return null;
    const span = s.at(-1)[0] - s[0][0];
    if (span < 2 * 3600 || s[0][1] - s.at(-1)[1] < 3) return null;
    const mt = s.reduce((a, [t]) => a + t, 0) / s.length, mb = s.reduce((a, [, b]) => a + b, 0) / s.length;
    let num = 0, den = 0;
    for (const [t, b] of s) { num += (t - mt) * (b - mb); den += (t - mt) ** 2; }
    const slope = num / den;                          // % per second
    if (!(slope < 0)) return null;
    const emptyAt = s.at(-1)[0] + (Math.min(n.battery, s.at(-1)[1]) - 3) / -slope; // trackers switch off at a few %
    return { empty_at: Math.round(Math.min(emptyAt, s.at(-1)[0] + 14 * 86400)), per_h: Math.round(-slope * 3600 * 10) / 10 };
  }

  /** Evening reminder (from 19:00): charge tonight if the battery won't last until tomorrow evening. Once a day. */
  chargeReminders(now) {
    const d = new Date(now * 1000);
    if (d.getHours() < 19) return;
    const day = d.toDateString();
    const evening = new Date(d); evening.setHours(19, 0, 0, 0);
    const tomorrow = new Date(d); tomorrow.setDate(d.getDate() + 1); tomorrow.setHours(21, 0, 0, 0);
    for (const n of this.nodes.values()) {
      if (!n.tracked || n.charge_day === day) continue;
      const f = this.batteryForecast(n);
      if (!f || f.empty_at > tomorrow.getTime() / 1000) continue;
      n.charge_day = day;
      // A fixed time (19:00) so every open device creates the same event and sync merges them into one.
      this.event(n.id, "charge", "Charge {name}'s tracker tonight: the battery lasts until about {time}",
        { name: this.name(n), at_s: f.empty_at }, { t: evening.getTime() / 1000 });
      this.save();
    }
  }

  // ---- derived view (status, trip, ETA)
  view(n) {
    const v = { ...n, name: this.name(n), precision_m: precisionM(n.precision_bits) };
    const z = this.zones.find((x) => x.id === n.zone);
    v.zone_name = z ? z.name : null;
    v.battery_forecast = this.batteryForecast(n);
    v.trip = null;
    if (!z && n.lat != null && n.pos_time) {
      const src = this.zones.find((x) => x.id === n.trip_from);
      // 1. Live movement over the last 5 minutes (10 for a long-life tracker that reports every ~5 min): average
      //    speed, and which places it is closing in on.
      const all = this.recent.get(n.id) || [];
      let pts = all.filter((p) => p.t >= n.pos_time - 300);
      if (pts.length < 3) pts = all.filter((p) => p.t >= n.pos_time - 600);
      let avg = null, live = null, span = 0;
      const rates = new Map();
      if (pts.length >= 2 && pts[pts.length - 1].t - pts[0].t >= 30) {
        span = pts[pts.length - 1].t - pts[0].t;
        let path = 0;
        for (let i = 1; i < pts.length; i++) path += haversine(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
        avg = path / span;
        // A place counts as where it's heading only when it's closing in on it nearly head-on: at least 0.15 m/s and
        // at least half its speed (roughly towards it, allowing for streets that bend and GPS jitter). Walking at an angle past a place doesn't count.
        // Pets wander (a walk is a loop), so for them only a learned usual trip names a destination.
        const guess = n.kind !== "pet";
        let best = 0.15;
        for (const zz of this.zones) {
          if (zz.id === n.trip_from) continue;
          const rate = (haversine(zz.lat, zz.lon, pts[0].lat, pts[0].lon) - haversine(zz.lat, zz.lon, n.lat, n.lon)) / span;
          rates.set(zz.id, rate);
          if (guess && rate > best && rate >= 0.5 * avg) { best = rate; live = zz; }
        }
      }
      // 2. History: where trips from this place, at this time of day, usually go.
      const learn = this.opts.learn && src && n.trip_start;
      const usualTo = learn ? usualDestination(this.tripsOf(n.id), src.id, n.trip_start) : null;
      const usualZone = usualTo ? this.zones.find((x) => x.id === usualTo.to) : null;
      // The usual destination wins unless the movement clearly points somewhere else (heading for another place and
      // not getting closer to the usual one).
      let dest = null, basis = null;
      if (usualZone && !(live && live.id !== usualZone.id && (rates.get(usualZone.id) ?? 0) <= 0.15)) { dest = usualZone; basis = "usual"; }
      else if (live) { dest = live; basis = "heading"; }

      let dist = null, eta = null, progress = null, usual = null;
      if (dest) {
        dist = Math.max(0, haversine(dest.lat, dest.lon, n.lat, n.lon) - dest.radius);
        // 3. With a usual route: progress along it, and the usual duration adjusted to today's pace.
        usual = learn ? usualTrip(this.tripsOf(n.id), src.id, dest.id, n.trip_start) : null;
        const along = usual ? progressAlong(usual.path, n.lat, n.lon) : null;
        if (along && along.offRoute <= 150) {
          const f = along.fraction, elapsed = n.pos_time - n.trip_start, expected = f * usual.dur;
          const pace = f > 0.15 && expected > 0 ? Math.min(2, Math.max(0.6, elapsed / expected)) : 1;
          progress = f;
          dist = (1 - f) * usual.len;
          eta = Math.max(0, (1 - f) * usual.dur * pace);
        } else {
          // 4. Otherwise: straight-line distance at the current speed.
          if (avg > 0.3) eta = dist / avg;
          if (src) {
            const total = haversine(src.lat, src.lon, dest.lat, dest.lon) - src.radius - dest.radius;
            if (total > 0) progress = Math.min(1, Math.max(0, 1 - dist / total));
          }
        }
      }
      v.trip = { from: src ? src.name : null, start: n.trip_start, dest: dest ? dest.name : null, basis,
        dist_m: dist, eta_s: eta, avg_speed: avg, progress, usual_s: usual?.dur ?? null, usual_n: usual?.count ?? 0 };
    }
    return v;
  }

  /** A stable order, so cards don't jump around as packets arrive: tracked first, then people, pets, bikes, other
   * things, then by name. (Sorting by "last heard" reordered the list on nearly every packet.) */
  views() {
    const rank = { person: 0, pet: 1, bike: 2, other: 3 };
    return [...this.nodes.values()].map((n) => this.view(n))
      .sort((a, b) => (b.tracked - a.tracked)
        || ((rank[a.kind] ?? 0) - (rank[b.kind] ?? 0))
        || a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })
        || a.id.localeCompare(b.id));
  }

  // ---- history
  /** Every stored position between t0 and t1 (seconds), all nodes. */
  async positionsBetween(t0, t1) {
    return (await this._rows("positions", "t", () => IDBKeyRange.bound(t0, t1))).filter((p) => !this.isRemoved("p", p));
  }
  async track(nodeId, t0, t1) {
    return (await this._rows("positions", "node_t", () => IDBKeyRange.bound([nodeId, t0], [nodeId, t1]))).filter((p) => !this.isRemoved("p", p));
  }
  async eventsBetween(nodeId, t0, t1) {
    const all = await this._rows("events", "t", () => IDBKeyRange.bound(t0, t1));
    return all.filter((e) => (!nodeId || e.node === nodeId) && !this.isRemoved("e", e));
  }

  // ---- home gateway watch
  /* Through the server, every position comes via the family's home gateway. When it loses power or internet, all
   * trackers go quiet at once, which looks like every tracker failing. Instead, say that the gateway is probably the
   * problem, and hold back the per-tracker "silent" alerts until it is heard again.
   * Times here are this device's clock: when packets arrived, not the gateway's timestamps. */
  heardSomething(n) {
    const now = Date.now() / 1000;
    if (this.gatewayDown) {
      const since = this.gatewayDown.since;
      this.gatewayDown = null;
      this.event(n.id, "gateway_ok", "The home gateway is sending again (quiet for {dur})", { dur_s: Math.round(now - since) });
    }
    this.lastRx = now;
  }

  /** listeningSince: when the connection to the broker last came up (null: not watching, e.g. a direct radio). */
  watchGateway(now, listeningSince) {
    if (!listeningSince || this.gatewayDown) return;
    const gw = [...this.nodes.values()].find((n) => n.is_gateway);
    if (!gw) return;                                   // no gateway known yet: nothing to suspect
    const lastRx = Math.max(this.lastRx || 0, listeningSince);
    const quiet = now - lastRx;
    // Trackers report at least every 10 min, so 20 min of silence from two or more that were reporting is telling.
    // With fewer, wait for the gateway's own hourly report to be missed too.
    const reporting = [...this.nodes.values()].filter((n) => n.tracked && n.last_heard && longestGap(n.profile) <= 600 && lastRx - n.last_heard < 15 * 60).length;
    if (quiet < (reporting >= 2 ? 20 * 60 : 65 * 60)) return;
    this.gatewayDown = { since: lastRx };
    this.event(gw.id, "gateway", "Nothing heard from any radio for {mins} min. The home gateway may be switched off or without internet.",
      { mins: Math.round(quiet / 60) });
  }

  // ---- watchdog (call periodically)
  check({ listeningSince = null } = {}) {
    const now = Date.now() / 1000;
    this.chargeReminders(now);
    this.watchGateway(now, listeningSince);
    for (const n of this.nodes.values()) {
      // Outside its place, and then silent: it has left, and may be out of reach.
      if (n.leaving && now - n.leaving.at > LEAVE_S) {
        const zone = this.zones.find((z) => z.id === n.zone);
        if (zone) { this.leave(n, zone, n.leaving.t); this.save(); this.emit("node", { node: this.view(n) }); }
        else n.leaving = null;
      }
      if (!n.tracked || n.stale || this.gatewayDown) continue;
      const staleS = staleAfter(n.profile, this.opts.staleMinutes);
      const silentPos = n.zone == null && n.pos_time && now - n.pos_time > staleS;
      // With a long time between positions, the heartbeats tell whether the radio is alive.
      const silentAll = n.last_heard && now - n.last_heard > (everySecs(n.profile) ? SILENT_S : 3 * staleS);
      if (silentPos || silentAll) {
        n.stale = true;
        const z = this.zones.find((x) => x.id === n.zone), name = this.name(n), place = z?.name ?? null;
        const since = now - (n.pos_time || n.last_heard), mins = Math.round(since / 60);
        if (silentAll && everySecs(n.profile)) this.event(n.id, "stale", "Nothing heard from {name}'s tracker for {dur}", { name, dur_s: Math.round(now - n.last_heard) });
        else if (mins >= 120) this.event(n.id, "stale", z ? "No position from {name} for {dur} (last seen at {place})" : "No position from {name} for {dur} (last seen outside known places)", { name, dur_s: Math.round(since), place });
        else this.event(n.id, "stale", z ? "No position from {name} for {mins} min (last seen at {place})" : "No position from {name} for {mins} min (last seen outside known places)", { name, mins, place });
        this.emit("node", { node: this.view(n) });
      }
    }
  }
}

export { Tracker, PALETTE };
