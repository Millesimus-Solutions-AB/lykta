// @ts-nocheck
/* Lykta protocol layer: minimal protobuf, Meshtastic channel links, AES-CTR decryption.
 * Everything runs in the browser; the channel key never leaves the device. */

// ---------------------------------------------------------------- protobuf (just what we need)
function readVarint(b, p) {
  let r = 0n, s = 0n, x;
  do {
    if (p >= b.length) throw new Error("truncated varint");
    x = b[p++]; r |= BigInt(x & 0x7f) << s; s += 7n;
  } while (x & 0x80);
  return [r, p];
}

/** Decode a message into {fieldNo: [{wt, v}]}. Throws on malformed input. */
function pbDecode(buf) {
  const out = {};
  let p = 0;
  while (p < buf.length) {
    let key, v; [key, p] = readVarint(buf, p);
    const f = Number(key >> 3n), wt = Number(key & 7n);
    if (f === 0) throw new Error("field 0");
    if (wt === 0) [v, p] = readVarint(buf, p);
    else if (wt === 1) { v = buf.subarray(p, p + 8); p += 8; }
    else if (wt === 2) { let l; [l, p] = readVarint(buf, p); l = Number(l); v = buf.subarray(p, p + l); p += l; }
    else if (wt === 5) { v = buf.subarray(p, p + 4); p += 4; }
    else throw new Error("wire type " + wt);
    if (p > buf.length) throw new Error("truncated");
    (out[f] = out[f] || []).push({ wt, v });
  }
  return out;
}

const dv = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
const td = new TextDecoder(), te = new TextEncoder();
const F = {
  has: (m, f) => !!m[f],
  u32: (m, f) => { const x = m[f] && m[f][0]; if (!x) return undefined;
    return x.wt === 5 ? dv(x.v).getUint32(0, true) : Number(BigInt.asUintN(32, x.v)); },
  i32: (m, f) => { const x = m[f] && m[f][0]; if (!x) return undefined;
    return x.wt === 5 ? dv(x.v).getInt32(0, true) : Number(BigInt.asIntN(32, x.v)); },
  sint: (m, f) => { const x = m[f] && m[f][0]; if (!x) return undefined;
    const n = BigInt.asUintN(32, x.v); return Number((n >> 1n) ^ -(n & 1n)); },
  flt: (m, f) => { const x = m[f] && m[f][0]; return x && x.wt === 5 ? dv(x.v).getFloat32(0, true) : undefined; },
  bool: (m, f) => { const x = m[f] && m[f][0]; return x ? x.v !== 0n : undefined; },
  bytes: (m, f) => { const x = m[f] && m[f][0]; return x && x.wt === 2 ? x.v : undefined; },
  str: (m, f) => { const x = m[f] && m[f][0]; return x && x.wt === 2 ? td.decode(x.v) : undefined; },
  msg: (m, f) => { const x = m[f] && m[f][0]; return x && x.wt === 2 ? pbDecode(x.v) : undefined; },
  all: (m, f) => (m[f] || []),
};

/** Tiny encoder (used by the demo and tests). */
class PBW {
  constructor() { this.b = []; }
  _vi(n) { n = BigInt.asUintN(64, BigInt(n)); do { let x = Number(n & 0x7fn); n >>= 7n; if (n) x |= 0x80; this.b.push(x); } while (n); }
  _key(f, wt) { this._vi((f << 3) | wt); }
  varint(f, n) { if (n == null) return this; this._key(f, 0); this._vi(n); return this; }
  sint(f, n) { if (n == null) return this; this._key(f, 0); this._vi((n << 1) ^ (n >> 31)); return this; }
  fixed32(f, n) { if (n == null) return this; this._key(f, 5); const a = new Uint8Array(4); dv(a).setUint32(0, n >>> 0, true); this.b.push(...a); return this; }
  sfixed32(f, n) { if (n == null) return this; this._key(f, 5); const a = new Uint8Array(4); dv(a).setInt32(0, n, true); this.b.push(...a); return this; }
  float(f, n) { if (n == null) return this; this._key(f, 5); const a = new Uint8Array(4); dv(a).setFloat32(0, n, true); this.b.push(...a); return this; }
  bytes(f, u8) { if (u8 == null) return this; this._key(f, 2); this._vi(u8.length); this.b.push(...u8); return this; }
  string(f, s) { return s == null ? this : this.bytes(f, te.encode(s)); }
  msg(f, w) { return this.bytes(f, w.done()); }
  done() { return new Uint8Array(this.b); }
}

// ---------------------------------------------------------------- base64
function b64decode(s) {
  s = s.trim().replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
  while (s.length % 4) s += "=";
  let bin;
  try { bin = atob(s); } catch { throw new Error("Could not read that link"); }  // the browser's own text is technical and in English
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function b64encode(u8, url) {
  let s = btoa(String.fromCharCode(...u8));
  return url ? s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : s;
}

// ---------------------------------------------------------------- channels & keys
// Meshtastic's well-known default key ("AQ==", used by the public LongFast channel).
const DEFAULT_KEY = new Uint8Array([0xd4, 0xf1, 0xbb, 0x3a, 0x20, 0x29, 0x07, 0x59,
  0xf0, 0xbc, 0xff, 0xab, 0xcf, 0x4e, 0x69, 0x01]);
const PRESET_NAMES = ["LongFast", "LongSlow", "VeryLongSlow", "MediumSlow", "MediumFast",
  "ShortSlow", "ShortFast", "LongModerate", "ShortTurbo"];

function expandPsk(psk) {
  if (!psk || psk.length === 0) return null;           // no encryption
  if (psk.length === 1) {
    if (psk[0] === 0) return null;
    const k = DEFAULT_KEY.slice(); k[15] = (k[15] + psk[0] - 1) & 0xff; return k;
  }
  if (psk.length === 16 || psk.length === 32) return psk;
  throw new Error("Channel key must be 16 or 32 bytes");
}
const xorHash = (u8) => u8.reduce((a, b) => a ^ b, 0);

function makeChannel(name, pskBytes) {
  const key = expandPsk(pskBytes);
  return {
    name, key: key && b64encode(key),
    isDefaultKey: !!key && key.length === 16 && key.every((b, i) => b === DEFAULT_KEY[i]),
    hash: (xorHash(te.encode(name)) ^ (key ? xorHash(key) : 0)) & 0xff,
  };
}

/** Parse a Meshtastic channel link (https://meshtastic.org/e/#...) or "name:base64key". */
function parseChannelInput(text) {
  text = (text || "").trim();
  if (!text) throw new Error("Paste your channel link or name:key");
  if (!text.includes("#") && text.includes(":") && !text.startsWith("http")) {
    const i = text.lastIndexOf(":");
    return [makeChannel(text.slice(0, i).trim(), b64decode(text.slice(i + 1)))];
  }
  const frag = text.includes("#") ? text.split("#").pop() : text;
  const set = pbDecode(b64decode(frag.split("?")[0]));
  const lora = F.msg(set, 2);
  const preset = lora ? (F.u32(lora, 2) || 0) : 0;
  const chans = F.all(set, 1).map((x) => {
    const cs = pbDecode(x.v);
    const name = F.str(cs, 3) || PRESET_NAMES[preset] || "LongFast";
    return makeChannel(name, F.bytes(cs, 2) || new Uint8Array());
  });
  if (!chans.length) throw new Error("No channels found in that link");
  return chans;
}

// ---------------------------------------------------------------- crypto
const keyCache = new Map();
async function cryptoKey(b64) {
  if (!keyCache.has(b64)) {
    keyCache.set(b64, crypto.subtle.importKey("raw", b64decode(b64), "AES-CTR", false, ["encrypt", "decrypt"]));
  }
  return keyCache.get(b64);
}
function nonce(id, from) {
  const n = new Uint8Array(16), d = dv(n);
  d.setUint32(0, id >>> 0, true);    // packet id as uint64 LE (upper half zero)
  d.setUint32(8, from >>> 0, true);  // sender node number
  return n;
}
async function aesCtr(keyB64, id, from, data) {
  const k = await cryptoKey(keyB64);
  return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CTR", counter: nonce(id, from), length: 128 }, k, data));
}

// ---------------------------------------------------------------- packets
const PORT = { TEXT: 1, POSITION: 3, NODEINFO: 4, ROUTING: 5, ADMIN: 6, TELEMETRY: 67 };
const nodeId = (num) => "!" + (num >>> 0).toString(16).padStart(8, "0");

/** Speed (m/s) and direction (degrees) from the tracker's GPS. The firmware sends whole km/h and 1/100000 degrees, whatever
 * the protobuf comments say (GPS.cpp, lookForLocation). A direction of exactly 0 means it hasn't got one. */
function gpsMotion(p) {
  const kmh = F.u32(p, 15), track = F.u32(p, 16);
  return { speed: kmh == null ? null : kmh / 3.6, heading: track ? track / 1e5 % 360 : null };
}

function parseData(data) {
  const port = F.u32(data, 1), pl = F.bytes(data, 2) || new Uint8Array();
  if (port === PORT.POSITION) {
    const p = pbDecode(pl);
    const lat = F.i32(p, 1), lon = F.i32(p, 2);
    // No position: someone asking for ours (a position request, see toRadio.requestPosition and positionRequest).
    if (lat == null || lon == null) return { type: F.u32(data, 3) ? "position-request" : null };
    if (Math.abs(lat) > 90e7 || Math.abs(lon) > 180e7) return { type: null };  // not a place on earth
    return { type: "position", data: {
      lat: lat * 1e-7, lon: lon * 1e-7, alt: F.i32(p, 3), time: F.u32(p, 4) || F.u32(p, 7),
      fix_time: F.u32(p, 7), ...gpsMotion(p), sats: F.u32(p, 19), precision_bits: F.u32(p, 23) }, sent: F.u32(p, 4) || F.u32(p, 7) };
  }
  if (port === PORT.NODEINFO) {
    const u = pbDecode(pl);
    return { type: "nodeinfo", data: userData(u) };
  }
  if (port === PORT.TELEMETRY) {
    const t = pbDecode(pl), dm = F.msg(t, 2), env = F.msg(t, 3), sent = F.u32(t, 1);  // sent: the tracker's own clock
    if (dm) return { type: "telemetry", data: {
      battery: F.u32(dm, 1), voltage: F.flt(dm, 2), ch_util: F.flt(dm, 3), air_util: F.flt(dm, 4), uptime: F.u32(dm, 5) }, sent };
    if (env) return { type: "telemetry", data: { temperature: F.flt(env, 1) }, sent };
    return { type: null };
  }
  if (port === PORT.TEXT) return { type: "text", data: { text: td.decode(pl) } };
  // Remote administration (radio.js): replies to our admin requests, and delivery receipts (ACK/NAK).
  if (port === PORT.ADMIN) return { type: "admin", data: { payload: pl } };
  if (port === PORT.ROUTING) { const r = pbDecode(pl); return { type: "routing", data: { error: F.u32(r, 3) || 0 } }; }
  return { type: null };
}

/** Meshtastic User: names, hardware, role and the radio's public key (base64; used for remote admin). */
function userData(u) {
  const pk = F.bytes(u, 8);
  return { long_name: F.str(u, 2), short_name: F.str(u, 3), hw: F.u32(u, 5), role: F.u32(u, 7),
    public_key: pk && pk.length === 32 ? b64encode(pk) : undefined };
}

/** Decode one MQTT ServiceEnvelope. Returns a normalised packet, or null if it is not ours. at: when it arrived (s), if not now. */
async function decodeEnvelope(bytes, channels, at) {
  try { return await readEnvelope(bytes, channels, at); } catch { return null; }  // damaged packet: skip it
}
async function readEnvelope(bytes, channels, at) {
  let env, mp;
  try { env = pbDecode(bytes); mp = F.msg(env, 1); } catch (e) { return null; }
  if (!mp) return null;
  const from = F.u32(mp, 1), id = F.u32(mp, 6) || 0, chHash = F.u32(mp, 3);
  let data = F.msg(mp, 4), channel = null;
  const enc = F.bytes(mp, 5);
  if (enc) {
    for (const ch of channels) {
      if (!ch.key || (chHash != null && chHash !== ch.hash)) continue;
      try {
        const d = pbDecode(await aesCtr(ch.key, id, from, enc));
        if (F.u32(d, 1)) { data = d; channel = ch; break; }
      } catch (e) { /* wrong key: garbage protobuf */ }
    }
    if (!channel) return null;
  } else if (data) {
    channel = channels.find((ch) => !ch.key && ch.hash === chHash);
    if (!channel) return null;  // unencrypted packet from someone else's channel
  } else return null;
  return normalize(mp, data, channel.name, F.str(env, 3), at);
}

function normalize(mp, data, channelName, gateway, now = Date.now() / 1000) {
  const from = F.u32(mp, 1);
  const hopStart = F.u32(mp, 15), hopLimit = F.u32(mp, 9);
  const rx = F.u32(mp, 7);
  return {
    from: nodeId(from), num: from >>> 0, id: F.u32(mp, 6) || 0,
    t: rx && rx > 1577836800 && rx < now + 300 ? rx : now,  // ignore unset/future gateway clocks
    snr: F.flt(mp, 8), rssi: F.i32(mp, 12),
    hops: hopStart ? hopStart - (hopLimit || 0) : undefined,
    gateway, channel: channelName,
    request_id: F.u32(data, 6),       // replies and receipts name the packet they answer
    ...parseData(data),
  };
}

// ---------------------------------------------------------------- direct radio (BLE / USB / WiFi)
// The node decrypts packets itself, so no key is needed: holding the radio is the "login".
const toRadio = {
  wantConfig: (id) => new PBW().varint(3, id).done(),
  heartbeat: () => new PBW().msg(7, new PBW()).done(),
  disconnect: () => new PBW().varint(4, 1).done(),
  /** Text message (to = node number or 0xffffffff for the channel). */
  /** Ask a node to send its position now. */
  requestPosition: (to, channelIndex = 0) => new PBW().msg(1, new PBW().fixed32(2, to).varint(3, channelIndex)
    .msg(4, new PBW().varint(1, PORT.POSITION).bytes(2, new Uint8Array()).varint(3, 1)).fixed32(6, randId())).done(),
};
function randId() { return (Math.random() * 0xfffffffe + 1) >>> 0; }

/** Decode one FromRadio message into a list of events for the tracker. */
function decodeFromRadio(bytes) {
  const fr = pbDecode(bytes), out = [];
  const mp = F.msg(fr, 2);
  if (mp) {
    const data = F.msg(mp, 4);
    if (data) out.push({ kind: "packet", pkt: normalize(mp, data, null, "direct") });
  }
  const my = F.msg(fr, 3);
  if (my) out.push({ kind: "myinfo", num: F.u32(my, 1) >>> 0, env: F.str(my, 13) }); // env: the board it was built for
  const ni = F.msg(fr, 4);
  if (ni) {
    const num = F.u32(ni, 1) >>> 0, id = nodeId(num);
    const heard = F.u32(ni, 5) || 0;
    const base = { from: id, num, t: heard, snr: F.flt(ni, 4), hops: F.u32(ni, 9), channel: F.u32(ni, 7) || 0 };
    const u = F.msg(ni, 2), pos = F.msg(ni, 3), dm = F.msg(ni, 6);
    if (u) out.push({ kind: "packet", pkt: { ...base, type: "nodeinfo",
      data: userData(u) } });
    if (pos && F.i32(pos, 1) != null && F.i32(pos, 1) !== 0) {
      const pt = F.u32(pos, 4) || heard;
      out.push({ kind: "packet", pkt: { ...base, t: pt || heard, type: "position", data: {
        lat: F.i32(pos, 1) * 1e-7, lon: F.i32(pos, 2) * 1e-7, alt: F.i32(pos, 3), time: pt,
        sats: F.u32(pos, 19), precision_bits: F.u32(pos, 23) } } });
    }
    if (dm) out.push({ kind: "packet", pkt: { ...base, type: "telemetry", data: {
      battery: F.u32(dm, 1), voltage: F.flt(dm, 2), ch_util: F.flt(dm, 3), air_util: F.flt(dm, 4), uptime: F.u32(dm, 5) } } });
  }
  const ch = F.msg(fr, 10);
  if (ch) {
    const s = F.msg(ch, 2), role = F.u32(ch, 3) || 0;
    out.push({ kind: "channel", index: F.u32(ch, 1) || 0, role, name: s ? F.str(s, 3) || "" : "", settings: F.bytes(ch, 2) });
  }
  // Current settings, kept as raw bytes so changes can be merged without wiping other fields.
  for (const [field, kind] of [[5, "config"], [9, "moduleConfig"]]) {
    const raw = F.bytes(fr, field);
    if (raw) {
      const m = pbDecode(raw);
      for (const f of Object.keys(m)) out.push({ kind, field: +f, bytes: m[f][0].v });
    }
  }
  const meta = F.msg(fr, 13);
  if (meta) out.push({ kind: "metadata", firmware: F.str(meta, 1), hasWifi: !!F.bool(meta, 4),
    hasBluetooth: !!F.bool(meta, 5), hasEthernet: !!F.bool(meta, 6), role: F.u32(meta, 7) || 0, hw: F.u32(meta, 9) });
  if (F.has(fr, 7)) out.push({ kind: "configComplete", id: F.u32(fr, 7) });
  if (F.has(fr, 8)) out.push({ kind: "rebooted" });
  return out;
}

/** USB serial framing: 0x94 0xC3 <len hi> <len lo> <protobuf>. Other bytes are debug log text. */
function frame(u8) {
  const f = new Uint8Array(u8.length + 4);
  f.set([0x94, 0xc3, (u8.length >> 8) & 0xff, u8.length & 0xff]); f.set(u8, 4);
  return f;
}
class Deframer {
  constructor() { this.buf = new Uint8Array(0); }
  push(chunk) {
    const b = new Uint8Array(this.buf.length + chunk.length); b.set(this.buf); b.set(chunk, this.buf.length);
    this.buf = b;
    const out = [];
    for (;;) {
      let i = 0;
      while (i + 1 < this.buf.length && !(this.buf[i] === 0x94 && this.buf[i + 1] === 0xc3)) i++;
      if (i) this.buf = this.buf.subarray(i);
      if (this.buf.length < 4) break;
      const len = (this.buf[2] << 8) | this.buf[3];
      if (len > 512) { this.buf = this.buf.subarray(1); continue; }
      if (this.buf.length < 4 + len) break;
      out.push(this.buf.slice(4, 4 + len)); this.buf = this.buf.subarray(4 + len);
    }
    return out;
  }
}

/** Build an encrypted ServiceEnvelope (demo, tests, and requests sent down through the home gateway). */
async function encodeEnvelope({ from, to = 0xffffffff, id, channel, port, payload, wantResponse = false, rxTime, snr, rssi, hopStart = 3, hopLimit = 3, gateway }) {
  const data = new PBW().varint(1, port).bytes(2, payload).varint(3, wantResponse ? 1 : null).done();
  const enc = await aesCtr(channel.key, id, from, data);
  const mp = new PBW().fixed32(1, from).fixed32(2, to).varint(3, channel.hash).bytes(5, enc)
    .fixed32(6, id).fixed32(7, rxTime).float(8, snr).varint(9, hopLimit).varint(12, rssi).varint(15, hopStart);
  return new PBW().msg(1, mp).string(2, channel.name).string(3, gateway).done();
}

/** "Where are you?" sent through the broker: the family's home gateway (with downlink on) puts it on the air, and the
 * tracker answers with its latest position, which comes back up like any other. Encrypted with the family channel key
 * like a packet from a radio, so the server still relays only ciphertext. `from` is this device's own made-up node
 * number: the gateway drops packets that claim to come from itself. */
function positionRequest({ from, to, channel, hopLimit = 3 }) {
  return encodeEnvelope({ from, to, id: randId(), channel, port: PORT.POSITION, payload: new Uint8Array(), wantResponse: true,
    hopStart: hopLimit, hopLimit, gateway: nodeId(from) });
}

const payloads = {
  position: (p) => new PBW().sfixed32(1, Math.round(p.lat * 1e7)).sfixed32(2, Math.round(p.lon * 1e7))
    .varint(3, p.alt != null ? Math.round(p.alt) : null).fixed32(4, p.time).varint(15, p.speed != null ? Math.floor(p.speed * 3.6) : null)
    .varint(16, p.heading != null ? Math.round(p.heading * 1e5) : null)
    .varint(19, p.sats).varint(23, p.precision_bits ?? 32).done(),
  nodeinfo: (u) => new PBW().string(1, u.id).string(2, u.long_name).string(3, u.short_name).varint(5, u.hw).done(),
  telemetry: (d) => new PBW().fixed32(1, d.time).msg(2, new PBW().varint(1, d.battery).float(2, d.voltage)
    .float(3, d.ch_util).float(4, d.air_util).varint(5, d.uptime)).done(),
};

// ---------------------------------------------------------------- creating a channel (setup wizard)
const REGIONS = { US: 1, EU_433: 2, EU_868: 3, CN: 4, JP: 5, ANZ: 6, KR: 7, TW: 8, RU: 9, IN: 10,
  NZ_865: 11, TH: 12, LORA_24: 13, UA_433: 14, UA_868: 15, MY_433: 16, MY_919: 17, SG_923: 18 };
const PRESETS = { LONG_FAST: 0, LONG_SLOW: 1, MEDIUM_SLOW: 3, MEDIUM_FAST: 4, SHORT_SLOW: 5, SHORT_FAST: 6, LONG_MODERATE: 7, SHORT_TURBO: 8 };

/** A fresh AES-256 channel key from the browser's secure random generator. */
function randomPsk(bytes = 32) { return crypto.getRandomValues(new Uint8Array(bytes)); }

/** Encode a Meshtastic ChannelSet: one private channel tuned for tracking, plus (optionally) radio settings. */
/** ChannelSettings for the family channel. precision: 32 = exact positions, 0 = none are sent on this channel. */
function channelSettings({ name, psk, downlink = false, precision = 32 }) {
  return new PBW()
    .bytes(2, psk)
    .string(3, name)
    .varint(5, 1)                         // uplink_enabled: the home gateway forwards this channel to MQTT
    .varint(6, downlink ? 1 : 0)          // downlink_enabled
    .msg(7, new PBW().varint(1, precision)) // module_settings.position_precision
    .done();
}

/** LoRaConfig fields we set. Appended after a radio's current LoRa config, later fields win. */
function loraSettings({ region, preset = 0, channelNum = 0, hopLimit = 3 }) {
  return new PBW()
    .varint(1, 1)                         // use_preset
    .varint(2, preset)                    // modem_preset
    .varint(7, region)                    // region
    .varint(8, hopLimit)                  // hop_limit
    .varint(9, 1)                         // tx_enabled (must be set, or the radio stops transmitting)
    .varint(11, channelNum)               // channel_num (frequency slot; 0 = derived from the channel name)
    // ignore_mqtt off: "Ask for position now" comes from the broker and keeps that mark over the air, so the gateway and
    // the tracker would both drop it. Firmware turns this on when a region with a duty cycle (EU 868) is first chosen.
    .varint(104, 0)
    .varint(105, 1)                       // config_ok_to_mqtt: allow gateways to uplink our packets
    .done();
}

/** Encode a Meshtastic ChannelSet: one private channel tuned for tracking, plus (optionally) radio settings. */
function buildChannelSet(opts) {
  const set = new PBW().bytes(1, channelSettings(opts));
  if (opts.includeLora !== false) set.bytes(2, loraSettings(opts));
  return set.done();
}

/** The link the Meshtastic app understands (also what the QR code encodes). */
function channelUrl(opts, { add = false } = {}) {
  return `https://meshtastic.org/e/${add ? "?add=true" : ""}#` + b64encode(buildChannelSet(opts), true);
}

export { REGIONS, PRESETS, randomPsk, channelSettings, loraSettings, buildChannelSet, channelUrl, pbDecode, PBW, F, b64decode, b64encode, expandPsk, makeChannel, parseChannelInput,
  aesCtr, decodeEnvelope, encodeEnvelope, positionRequest, payloads, PORT, nodeId, DEFAULT_KEY,
  randId, toRadio, decodeFromRadio, frame, Deframer };
