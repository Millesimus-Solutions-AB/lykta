// @ts-nocheck
/* Groups: families lend each other their home gateways.
 *
 * A gateway only uploads channels it has the key for, so a child who is near a classmate's home but far from their own
 * stays silent. In a group, a gateway also passes on packets from the other families' trackers, still encrypted with
 * those families' own keys: it can't read them, it only recognises the node number in the packet header.
 *
 *   <root>/r/<member>  retained. Roster: the node numbers a family wants passed on.
 *   <root>/p           a packet heard by some gateway in the group (a ServiceEnvelope without gateway or signal).
 *
 * Both are sealed (AES-256-GCM) with a key from the group link, so the server sees neither node numbers nor who heard
 * whom. Members can see each other's node numbers and when they are heard, never positions or names.
 *
 * The passing on is done by the gateway itself, with Lykta's firmware (lykta-firmware repository, LyktaGroup.cpp). It gets its settings
 * from the app, sealed with a key derived from the family key, on the family's own topic:
 *   <family>/lykta/gw    retained, app -> gateway: the group's topic and key, and the node numbers to pass on
 *   <family>/lykta/fw    retained, gateway -> app: that it runs Lykta's firmware, and how much it has passed on */
import * as M from "./protocol.js";
import mqtt from "mqtt";

const ROSTER_DAYS = 30;     // a family that hasn't opened Lykta for this long is no longer passed on
const AHEAD_MS = 2 * 3600_000; // allows for a phone with its clock an hour or two off
const MAX_NODES = 50, MAX_MEMBERS = 200;
const MAX_GATEWAY_NODES = 900; // LyktaGroup::MAX_NODES
const FRESH_S = 600;        // packets through the group must be this recent by the tracker's own clock
const enc = new TextEncoder(), dec = new TextDecoder();
const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");

// ---- the link: { b: broker, t: topic, u: username, p: password, k: group key }
const groupLink = (origin, g) => `${origin}#group=${M.b64encode(enc.encode(JSON.stringify(g)), true)}`;

/** Read a group link (or an already parsed one). Returns null if it isn't a valid one. */
function parseGroupLink(x) {
  try {
    if (typeof x === "string") {
      const m = /[#&]group=([A-Za-z0-9_-]+)/.exec(x);
      x = JSON.parse(dec.decode(M.b64decode(m[1])));
    }
    const { b, t, u, p, k } = x;
    if (![b, t, u, p, k].every((s) => typeof s === "string" && s.length > 0 && s.length < 200)) return null;
    if (!/^wss?:\/\//.test(b) || /[#+]/.test(t) || M.b64decode(k).length !== 32) return null;
    return { b, t, u, p, k };
  } catch { return null; }
}

// ---- crypto
async function hkdf(secret, info, bits, salt = "lykta-group-v1") {
  const base = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: enc.encode(salt), info: enc.encode(info) }, base, bits));
}
/** A family's name in one group: the same on all its devices, unlinkable to the family or to other groups. */
const memberId = async (familyPsk, topic) => hex(await hkdf(familyPsk, `member ${topic}`, 96));

/** [version 1][iv 12][AES-GCM], bound to the topic it is sent on. */
class Sealer {
  static async create(raw) {
    const s = new Sealer();
    s.key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    return s;
  }
  async seal(sub, bytes) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(sub) }, this.key, bytes));
    const out = new Uint8Array(13 + ct.length);
    out[0] = 1; out.set(iv, 1); out.set(ct, 13);
    return out;
  }
  async open(sub, bytes) {
    if (bytes.length < 30 || bytes[0] !== 1) return null;
    try {
      return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(1, 13), additionalData: enc.encode(sub) }, this.key, bytes.slice(13)));
    } catch { return null; }
  }
}

const groupKey = (link) => hkdf(M.b64decode(link.k), `seal ${link.t}`, 256);
/** Seals messages between the family's app and its gateway, which both know the family's channel key. */
const gatewaySealer = async (familyPsk, familyTopic) => Sealer.create(await hkdf(familyPsk, `gateway ${familyTopic}`, 256, "lykta-gw-v1"));

/** Settings for the gateway (LyktaGroup::applySettings). link null: not in a group. */
async function gatewaySettings(link, nodes) {
  if (!link) return new Uint8Array([1, 0, 0, 0]);
  nodes = nodes.slice(0, MAX_GATEWAY_NODES);
  const topic = enc.encode(link.t), out = new Uint8Array(4 + topic.length + 32 + 4 * nodes.length), d = new DataView(out.buffer);
  out[0] = 1; d.setUint16(1, nodes.length, true); out[3] = topic.length;
  out.set(topic, 4);
  out.set(await groupKey(link), 4 + topic.length);
  nodes.forEach((n, i) => d.setUint32(4 + topic.length + 32 + 4 * i, n, true));
  return out;
}
/** What a gateway with Lykta's firmware says about itself (LyktaGroup::sendStatus). */
function parseGatewayStatus(b) {
  if (!b || b.length < 14 || b[0] !== 1) return null;
  const d = new DataView(b.buffer, b.byteOffset);
  return { inGroup: !!(b[1] & 1), id: M.nodeId(d.getUint32(2, true)), passedOn: d.getUint32(6, true), at: d.getUint32(10, true), version: dec.decode(b.subarray(14)) };
}

/** The newest list from a family wins, so one dated far ahead would block all its real ones, and never expire. */
const fromFuture = (at) => at > Date.now() + AHEAD_MS;

/** Connection to a group. Events: "status", "rosters" (someone joined, left or changed trackers), "raw" (a packet). */
class GroupConn extends EventTarget {
  /** rosters: as last seen, because the broker forgets them when it restarts until each family opens Lykta again. */
  constructor(link, rosters = []) {
    super();
    this.link = link;
    this.status = "idle"; this.detail = "";
    this.rosters = new Map(rosters.filter(([, r]) => !fromFuture(r.at)));    // member -> { at, nodes }
  }
  async start() {
    this.sealer = await Sealer.create(await groupKey(this.link));
    if (this.stopped) return;
    const root = this.link.t;
    this.setStatus("connecting");
    this.client = mqtt.connect(this.link.b, {
      clientId: "lykta-g" + Math.random().toString(16).slice(2, 10),
      username: this.link.u, password: this.link.p, reconnectPeriod: 5000, connectTimeout: 12000, clean: true, queueQoSZero: false,
    });
    this.client.on("connect", () => this.client.subscribe(this.subs().map((x) => `${root}/${x}`), (err, granted) =>
      err || granted?.some((g) => g.qos === 128) ? this.setStatus("error", "Not allowed to read this topic") : this.setStatus("connected")));
    this.client.on("reconnect", () => this.setStatus("reconnecting"));
    this.client.on("offline", () => this.setStatus("offline"));
    this.client.on("error", (e) => this.setStatus("error", e.message));
    this.client.on("message", (topic, payload) => this.receive(topic.slice(root.length + 1), new Uint8Array(payload)));
  }
  subs() { return ["r/+", "p"]; }
  setStatus(s, detail = "") { this.status = s; this.detail = detail; this.dispatchEvent(new CustomEvent("status", { detail: { status: s, detail } })); }

  async receive(sub, bytes) {
    if (sub === "p") {
      const raw = await this.sealer.open(sub, bytes);
      if (raw) this.dispatchEvent(new CustomEvent("raw", { detail: raw }));
      return;
    }
    if (!sub.startsWith("r/")) return;
    const member = sub.slice(2);
    const raw = await this.sealer.open(sub, bytes);
    let r = null;
    try { r = raw && JSON.parse(dec.decode(raw)); } catch { /* not a roster */ }
    if (!r || typeof r.at !== "number" || !Array.isArray(r.nodes) || fromFuture(r.at)) return;
    if (!this.rosters.has(member) && this.rosters.size >= MAX_MEMBERS) return;
    if ((this.rosters.get(member)?.at ?? 0) > r.at) return;
    this.rosters.set(member, { at: r.at, nodes: r.nodes.filter((n) => Number.isInteger(n) && n > 0 && n < 0xffffffff).slice(0, MAX_NODES) });
    this.dispatchEvent(new CustomEvent("rosters"));
  }
  /** Families in the group that are active (an empty list: left). */
  current(except) {
    const cutoff = Date.now() - ROSTER_DAYS * 86_400_000;
    return [...this.rosters].filter(([m, r]) => m !== except && r.nodes.length && r.at > cutoff).map(([, r]) => r);
  }
  /** Node numbers our gateway should pass on: everyone's but our own (ours), which it can read itself. */
  wanted(ours) {
    const own = new Set(ours);
    return [...new Set(this.current().flatMap((r) => r.nodes))].filter((n) => !own.has(n)).sort((a, b) => a - b);
  }

  /** Our trackers, for the others to pass on. An empty list when leaving: it replaces the one the broker keeps. */
  async publishRoster(member, nodes) {
    await this.keep(`r/${member}`, enc.encode(JSON.stringify({ at: Date.now(), nodes })));
  }
  /** Send something that the broker keeps for those who connect later. */
  async keep(sub, bytes) {
    const body = await this.sealer.seal(sub, bytes);
    if (this.client?.connected) await this.client.publishAsync(`${this.link.t}/${sub}`, body, { retain: true, qos: 1 });
  }
  stop() { this.stopped = true; if (this.client) this.client.end(true); this.setStatus("idle"); }
}

/** A packet from the group, if it is from one of our own trackers and recent. Others can record our packets and send
 * them again later, so the time inside the encrypted part decides, and only positions and battery are accepted. */
async function readGroupPacket(envelope, channels, isOurs, now = Date.now() / 1000) {
  const pkt = await M.decodeEnvelope(envelope, channels.filter((c) => c.key && !c.isDefaultKey));
  if (!pkt || (pkt.type !== "position" && pkt.type !== "telemetry") || !isOurs(pkt.from)) return null;
  if (!pkt.sent || Math.abs(now - pkt.sent) > FRESH_S) return null;
  return { ...pkt, t: Math.min(pkt.sent, now), gateway: undefined, viaGroup: true };
}

export { hkdf, hex, fromFuture, GroupConn, groupLink, parseGroupLink, memberId, readGroupPacket, gatewaySealer, gatewaySettings, parseGatewayStatus };
