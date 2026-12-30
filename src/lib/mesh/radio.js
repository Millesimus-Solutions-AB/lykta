// @ts-nocheck
/* Configure a Meshtastic radio directly from the browser (Bluetooth/USB), like the official apps do:
 * admin messages sent to the locally connected node.
 *
 * Meshtastic replaces a whole settings section (e.g. all of "LoRa") when you send it. To avoid wiping fields we
 * don't touch, we append our fields after the radio's current section bytes: in protobuf the last value wins. */
import { PBW, F, pbDecode, b64encode, b64decode, channelSettings, loraSettings, nodeId, randId, toRadio } from "./protocol.js";

export const ROLE = { CLIENT: 0, CLIENT_MUTE: 1, ROUTER: 2, TRACKER: 5, ROUTER_LATE: 11 };
/** Tracker profiles. GPS on-time is the biggest battery cost after the radio listening, so the profiles differ mostly in
 * how long the GPS may sleep between fixes (gps_update_interval). All keep the LoRa radio listening, so the tracker
 * still relays for others and stays reachable. Standing still, they report at most every 10 minutes: under the
 * 15 minutes after which the app warns that a tracker has gone silent. */
export const TRACKER_PROFILES = {
  // ~1 position/min while moving
  battery: { role: 5, intervalSecs: 600, minDistance: 50, minIntervalSecs: 60, gpsUpdateSecs: 120 },
  // ~every 5 min while moving; the GPS sleeps between fixes. Aims for several days on a card-sized tracker.
  longlife: { role: 5, intervalSecs: 600, minDistance: 100, minIntervalSecs: 240, gpsUpdateSecs: 300 },
  // every 30 s while moving, quick to answer "where are you?" (CLIENT role)
  twoway: { role: 0, intervalSecs: 300, minDistance: 25, minIntervalSecs: 30, gpsUpdateSecs: 30 },
  // only while searching (lost pet, missing bike): GPS always on, reports every minute even when still. Hours, not days.
  search: { role: 5, intervalSecs: 60, minDistance: 10, minIntervalSecs: 30, gpsUpdateSecs: 10 },
};
/** A time between positions that the family chose: "every:14400" (s). Kept as text, so it is stored, synced and restored
 * after a search like the other profiles. */
export const everySecs = (id) => { const m = /^every:(\d+)$/.exec(id ?? ""); return m ? Math.min(86400, Math.max(300, +m[1])) : 0; };
/** The radio settings for a profile. With a chosen time, the GPS is off between positions: it wakes once per interval, and
 * a tracker that has moved then reports right away. (Without a view of the sky the firmware tries again at least every
 * hour, for up to 5 minutes.) The radio keeps listening, and still sends its heartbeat. */
export function trackerProfile(id) {
  const s = everySecs(id);
  // sendFixTime: the firmware stamps a position with when it was sent, which can be hours after the GPS found it.
  if (s) return { role: 5, intervalSecs: Math.max(600, s), minDistance: 100, minIntervalSecs: 60, gpsUpdateSecs: s, sendFixTime: true };
  return TRACKER_PROFILES[id];
}
/** The longest a tracker with this profile goes between positions (s): standing still, the ready-made ones report every 10 minutes. */
export const longestGap = (id) => Math.max(600, everySecs(id));
const CFG = { device: 1, position: 2, network: 4, lora: 6, bluetooth: 7, security: 8 };   // Config oneof fields
/** Every tracker says it is alive, with its battery level, this often (s), also when positions are hours apart. One such
 * message costs about a twentieth of a GPS fix. */
export const HEARTBEAT_S = 30 * 60;
const CONFIG_TYPE = { device: 0, position: 1 };                   // AdminMessage.ConfigType (get_config_request)
const MOD = { mqtt: 1, telemetry: 6 };                                          // ModuleConfig oneof fields
const CHANNEL_ROLE = { DISABLED: 0, PRIMARY: 1, SECONDARY: 2 };
const ADMIN_APP = 6;

const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- AdminMessage builders (admin.proto)
export const admin = {
  begin: () => new PBW().varint(64, 1).done(),                  // begin_edit_settings
  commit: () => new PBW().varint(65, 1).done(),                 // commit_edit_settings (saves, reboots if needed)
  setOwner: (long, short) => new PBW().msg(32, new PBW().string(2, long).string(3, short)).done(),
  setChannel: (index, role, settings) => new PBW().msg(33, new PBW().varint(1, index).bytes(2, settings).varint(3, role)).done(),
  setConfig: (field, bytes) => new PBW().msg(34, new PBW().bytes(field, bytes)).done(),
  setModuleConfig: (field, bytes) => new PBW().msg(35, new PBW().bytes(field, bytes)).done(),
  enterDfu: () => new PBW().varint(21, 1).done(),               // enter_dfu_mode_request: restart as a drive, ready for new firmware (nRF52, RP2040)
  // set_fixed_position: a Position with latitude_i, longitude_i, altitude and location_source = LOC_MANUAL
  getModuleConfig: (type) => new PBW().varint(7, type).done(),   // get_module_config_request
  getConfig: (type) => new PBW().varint(5, type).done(),         // get_config_request
  setFixedPosition: ({ lat, lon, alt = 0 }) => new PBW().msg(41, new PBW()
    .sfixed32(1, Math.round(lat * 1e7)).sfixed32(2, Math.round(lon * 1e7)).varint(3, Math.max(0, Math.round(alt))).varint(5, 1)).done(),
};

/** Wrap an AdminMessage in a ToRadio packet addressed to the connected node itself. */
export function adminToRadio(myNum, adminBytes) {
  return new PBW().msg(1, new PBW()
    .fixed32(2, myNum)
    .msg(4, new PBW().varint(1, ADMIN_APP).bytes(2, adminBytes))
    .fixed32(6, randId())).done();
}

// ---- the settings we change, per section
const patch = {
  /** light: the blinking status light on or off; undefined leaves it as it is. */
  device: ({ role, light }) => {
    const w = new PBW();
    if (role != null) w.varint(1, role);
    if (light != null) w.varint(12, light ? 0 : 1);   // led_heartbeat_disabled
    return w.done();
  },
  trackerPosition: ({ intervalSecs = 120, minDistance = 25, minIntervalSecs = 30, gpsUpdateSecs = 30, sendFixTime = false }) => new PBW()
    .varint(1, intervalSecs)          // position_broadcast_secs (max interval while standing still)
    .varint(2, 1)                     // position_broadcast_smart_enabled
    .varint(3, 0)                     // fixed_position off
    .varint(5, gpsUpdateSecs)         // gps_update_interval
    .varint(10, minDistance)          // broadcast_smart_minimum_distance (m)
    .varint(11, minIntervalSecs)      // broadcast_smart_minimum_interval_secs
    .varint(13, 1)                    // gps_mode = ENABLED
    .varint(7, 811 + (sendFixTime ? 128 : 0))                   // position_flags: altitude, DOP, satellites, heading and GPS speed (for walking/cycling)
    .done(),
  // Off by default since firmware 2.7, and then the battery level never arrives.
  heartbeat: () => new PBW()
    .varint(1, HEARTBEAT_S)           // device_update_interval
    .varint(14, 1)                    // device_telemetry_enabled
    .done(),
  // A gateway stands still: it reports where it was placed instead of using a GPS (often missing, or without a fix
  // indoors), and says so only once an hour.
  gatewayPosition: () => new PBW()
    .varint(1, 3600)                  // position_broadcast_secs
    .varint(2, 0)                     // position_broadcast_smart_enabled off
    .varint(3, 1)                     // fixed_position
    .varint(13, 0)                    // gps_mode = DISABLED (a GPS, if any, would only overwrite the fixed position)
    .done(),
  /** Security section with exactly these admin keys (max 3): the radios allowed to change this one over the mesh.
   * admin_key is a repeated field, so appending would add to the radio's list (and overflow it): drop the old ones. */
  adminKeys: (current, keys) => {
    const w = new PBW();
    for (const k of keys.slice(0, 3)) w.bytes(3, k);
    return concat(stripField(current, 3), w.done());
  },
  // Pairing needs the family's own PIN instead of the well-known default (123456). "enabled" is left alone: ESP32
  // gateways switch Bluetooth off while WiFi is on.
  bluetoothPin: (pin) => new PBW()
    .varint(2, 1)                     // mode = FIXED_PIN
    .varint(3, pin)                   // fixed_pin
    .done(),
  wifi: ({ ssid, password }) => new PBW().varint(1, 1).string(3, ssid).string(4, password).done(),
  mqtt: ({ address, username, password, root, tls }) => new PBW()
    .varint(1, 1)                     // enabled
    .string(2, address)
    .string(3, username || "")
    .string(4, password || "")
    .varint(5, 1)                     // encryption_enabled: only ciphertext reaches the broker
    .varint(6, 0)                     // json_enabled off (JSON is always plaintext)
    .varint(7, tls ? 1 : 0)
    .string(8, root)
    .varint(9, 0)                     // proxy_to_client_enabled off: the gateway uses its own WiFi
    .varint(10, 0)                    // map_reporting_enabled off: don't publish our location to public maps
    .done(),
};

/** Remove every occurrence of one field from protobuf bytes, keeping the rest as it is. */
function stripField(bytes, field) {
  const out = [];
  let p = 0;
  const varint = () => { let n = 0n, s = 0n, b; do { b = bytes[p++]; n |= BigInt(b & 0x7f) << s; s += 7n; } while (b & 0x80); return n; };
  while (p < bytes.length) {
    const start = p, key = varint(), wt = Number(key & 7n);
    if (wt === 0) varint();
    else if (wt === 1) p += 8;
    else if (wt === 2) { const l = Number(varint()); p += l; }
    else if (wt === 5) p += 4;
    else throw new Error("Unexpected settings format");
    if (Number(key >> 3n) !== field) out.push(...bytes.subarray(start, p));
  }
  return new Uint8Array(out);
}

/** The family's Bluetooth PIN: 6 digits derived from the family channel key, so every device with the key knows it
 * (nothing to store or sync) and nobody without it can guess it. Changes if the channel key ever changes. */
export async function familyPin(psk) {
  const label = new TextEncoder().encode("lykta-ble-pin:");
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", concat(label, psk)));
  return 100000 + ((((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) >>> 0) % 900000);
}

/** What a tracker or a parent's radio is called on the radio itself. Bluetooth shows the short name to everyone nearby, so
 * it says nothing about who carries it: the real name stays in Lykta. */
export const neutralName = (id) => ({ long: `Lykta ${id.slice(-4)}`, short: id.slice(-4) });
/** Is a radio's short name one of those? (Lykta used to write the first letters of the person's name, in capitals.) */
export const isNeutral = (short) => /^[0-9a-f]{4}$/.test(short ?? "");

/** The step that gives the connected radio its neutral name, for applyPlan. */
export const planName = (conn) => {
  const { long, short } = neutralName(nodeId(conn.myNum));
  return [["Name", admin.setOwner(long, short)]];
};

/** Is the connected radio's blinking status light on? */
export const statusLight = (conn) => !F.u32(pbDecode(conn.config?.[CFG.device] || new Uint8Array()), 12);

/** The step that turns it on or off, for applyPlan. Nothing else changes. */
export const planLight = (conn, light) =>
  [["Status light", admin.setConfig(CFG.device, concat(conn.config[CFG.device] || new Uint8Array(), patch.device({ light })))]];

/** Does the connected radio send its battery level by itself? */
export const sendsBattery = (conn) => !!F.u32(pbDecode(conn.moduleConfig?.[MOD.telemetry] || new Uint8Array()), 14);

/** The step that turns that on, for applyPlan. */
export const planBattery = (conn) =>
  [["Battery level", admin.setModuleConfig(MOD.telemetry, concat(conn.moduleConfig[MOD.telemetry] || new Uint8Array(), patch.heartbeat()))]];

/** The connected radio's own public key (base64), or null on firmware without public-key security (before 2.5). */
export function ownPublicKey(conn) {
  const sec = conn.config?.[CFG.security];
  const pk = sec && F.bytes(pbDecode(sec), 1);
  return pk && pk.length === 32 ? b64encode(pk) : null;
}

/** Longest values Meshtastic can store for MQTT (bytes). A radio drops the whole MQTT section if one is longer. */
const MQTT_MAX = { address: 63, username: 63, password: 31, root: 31 };
function checkMqttLimits(mqtt) {
  const size = (s) => new TextEncoder().encode(s || "").length;
  if (size(mqtt.password) > MQTT_MAX.password)
    throw new Error("The server password is too long for Meshtastic radios (max 31 characters).");
  if (Object.keys(MQTT_MAX).some((k) => size(mqtt[k]) > MQTT_MAX[k]))
    throw new Error("The server settings are too long for Meshtastic radios.");
}

/**
 * Build the list of admin steps for one radio.
 * kind: "tracker" | "gateway" | "radio" (a parent's handheld: channel + radio settings only)
 * name: only gateways are called this on the radio, the others get a neutral name.
 * light: the blinking status light on or off; leave out to keep it as it is.
 * fixedPosition: { lat, lon } for a gateway placed by hand (no GPS); null leaves its position settings alone.
 */
export async function planFor(conn, { kind, family, name, shortName, profile = "battery", adminKeys = [], mqtt, wifi, fixedPosition, light }) {
  const cur = (field) => conn.config[field] || new Uint8Array();
  const curMod = (field) => conn.moduleConfig[field] || new Uint8Array();
  const steps = [];
  if (kind === "gateway" && mqtt) checkMqttLimits(mqtt);
  if (name) steps.push(...(kind === "gateway" ? [["Name", admin.setOwner(name, (shortName || name).slice(0, 4).toUpperCase())]] : planName(conn)));
  // The gateway also passes requests from the family's devices (via the broker) down to the radios: "where are you?".
  steps.push(["Family channel", admin.setChannel(0, CHANNEL_ROLE.PRIMARY, channelSettings({ ...family, downlink: kind === "gateway" }))]);
  steps.push(["Radio region and speed", admin.setConfig(CFG.lora, concat(cur(CFG.lora), loraSettings(family)))]);
  if (family?.psk && conn.config[CFG.bluetooth])
    steps.push(["Bluetooth PIN", admin.setConfig(CFG.bluetooth, concat(cur(CFG.bluetooth), patch.bluetoothPin(await familyPin(family.psk))))]);
  if (kind === "tracker") {
    const p = trackerProfile(profile) ?? TRACKER_PROFILES.battery;
    steps.push(["Role", admin.setConfig(CFG.device, concat(cur(CFG.device), patch.device({ role: p.role, light })))]);
    steps.push(["Position reporting", admin.setConfig(CFG.position, concat(cur(CFG.position), patch.trackerPosition(p)))]);
    steps.push(["Battery level", admin.setModuleConfig(MOD.telemetry, concat(curMod(MOD.telemetry), patch.heartbeat()))]);
    // Let the family's own radios change it later over the mesh (remote admin, public-key signed).
    const keys = adminKeys.map((k) => b64decode(k)).filter((k) => k.length === 32);
    if (keys.length && conn.config[CFG.security])
      steps.push(["Parent radios may change settings", admin.setConfig(CFG.security, patch.adminKeys(cur(CFG.security), keys))]);
  }
  if (kind === "gateway") {
    steps.push(["Role", admin.setConfig(CFG.device, concat(cur(CFG.device), patch.device({ role: ROLE.CLIENT, light })))]);
    if (wifi?.ssid) steps.push(["WiFi", admin.setConfig(CFG.network, concat(cur(CFG.network), patch.wifi(wifi)))]);
    steps.push(["MQTT uplink", admin.setModuleConfig(MOD.mqtt, concat(curMod(MOD.mqtt), patch.mqtt(mqtt)))]);
    // Gateways without GPS: their location is set by hand, so they still show on the family's map.
    if (fixedPosition) {
      steps.push(["Gateway location", admin.setConfig(CFG.position, concat(cur(CFG.position), patch.gatewayPosition()))]);
      steps.push(["Gateway location", admin.setFixedPosition(fixedPosition)]);
    }
  }
  if (kind === "radio" && light != null) steps.push(...planLight(conn, light));
  return steps;
}

/* Settings that must be right for a radio to work at all: compared with what the radio reports back. Other fields are
 * left out, because firmware may adjust them (e.g. the GPS mode on a radio without GPS). */
const MUST_MATCH = {
  config: { [CFG.device]: [1, 12], [CFG.network]: [1, 3, 4], [CFG.lora]: [1, 2, 7, 104] },   // role, status light; WiFi on, name, password; preset, region, ignore_mqtt
  moduleConfig: { [MOD.mqtt]: [1, 2, 3, 4, 5, 8] },                                  // on, server, login, encryption, topic
};
/* Sent once more if they differ, in case the message was lost, but accepted as they are after that: firmware may adjust them.
 * Name; time and distance between positions; Bluetooth PIN; admin keys; battery reports. */
const SHOULD_MATCH = {
  config: { [CFG.position]: [1, 10, 11], [CFG.bluetooth]: [2, 3], [CFG.security]: [3] },
  moduleConfig: { [MOD.telemetry]: [1, 14] },
  owner: [2, 3],
};
/** Last value of a field as a comparable string; missing equals zero/empty, as in protobuf. */
function lastValue(msg, field) {
  const v = msg[field]?.at(-1)?.v;
  if (v == null) return "";
  return typeof v === "bigint" ? (v === 0n ? "" : String(v)) : b64encode(v);
}
/** True if the radio's reported settings contain what this step wrote (or the step isn't one we check). */
function stepStored(conn, [, bytes, precise], fields = MUST_MATCH) {
  const m = pbDecode(bytes);
  for (const [tag, kind] of [[34, "config"], [35, "moduleConfig"]]) {
    const section = F.msg(m, tag);
    if (!section) continue;
    const field = Object.keys(section)[0], wanted = pbDecode(section[field][0].v);
    const now = pbDecode(conn[kind][field] || new Uint8Array());
    return (fields[kind][field] || []).every((f) => lastValue(wanted, f) === lastValue(now, f));
  }
  const owner = F.msg(m, 32);
  if (owner) return !fields.owner || !conn.owner || (F.str(owner, 2) === conn.owner.long_name && F.str(owner, 3) === conn.owner.short_name);
  const ch = F.msg(m, 33);
  if (ch) {
    const index = F.u32(ch, 1) || 0, wanted = F.msg(ch, 2);
    const seen = conn.channelsSeen.filter((c) => c.index === index).at(-1);
    const now = pbDecode(seen?.settings || new Uint8Array());
    if (precise && (F.u32(F.msg(wanted, 7) || {}, 1) || 0) !== (F.u32(F.msg(now, 7) || {}, 1) || 0)) return false;
    return [2, 3].every((f) => lastValue(wanted, f) === lastValue(now, f)); // key and name
  }
  return true;
}

// ---------------------------------------------------------------- trips (trip.js)
/* A tracker sends its position on the first channel with a precision above 0, and only there. For a trip, that is moved
 * from the family's channel to a second one with the trip's key. The family's key stays on the tracker the whole time. */
const TRIP_CHANNEL = 1;
const channelNow = (conn, index) => {
  const c = conn.channelsSeen.filter((x) => x.index === index).at(-1);
  const s = pbDecode(c?.settings || new Uint8Array()), key = F.bytes(s, 2);
  return { used: !!c?.role, name: F.str(s, 3) || "", key: key?.length ? b64encode(key) : "" };
};
const setPositionProfile = (conn, id) => {
  const p = trackerProfile(id), cur = (f) => conn.config[f] || new Uint8Array();
  return p ? [["Role", admin.setConfig(CFG.device, concat(cur(CFG.device), patch.device({ role: p.role })))],
    ["Position reporting", admin.setConfig(CFG.position, concat(cur(CFG.position), patch.trackerPosition(p)))]] : [];
};
/** Radios only hear each other with the same region, speed and frequency slot. The slot is given by the channel's name when it
 * isn't set, and where the band has room for only one, it doesn't matter. */
export function radioSlot({ region, preset = 0, channelNum = 0, name = "" }) {
  if (region === 3 && [0, 3, 4, 5, 6].includes(preset)) return 0; // EU 868 has room for a single 250 kHz slot
  if (channelNum) return channelNum;
  return 1000 + [...new TextEncoder().encode(name)].reduce((h, c) => (h * 33 + c) >>> 0, 5381);
}
/** What the connected radio uses: { region, preset, slot }. preset null: settings of its own. */
export function radioOf(conn) {
  const l = pbDecode(conn.config[CFG.lora] || new Uint8Array());
  const region = F.u32(l, 7) || 0, preset = F.u32(l, 1) ? F.u32(l, 2) || 0 : null;
  return { region, preset, slot: radioSlot({ region, preset: preset ?? 0, channelNum: F.u32(l, 11) || 0, name: channelNow(conn, 0).name }) };
}

/** Start sharing. family: { name, psk }; tripKey: base64; radio: the trip's { region, preset, slot }. Throws, before anything
 * is changed, if this tracker can't be shared as it is. */
export function planTripStart(conn, { family, tripKey, tripName, radio, profile }) {
  if (channelNow(conn, 0).key !== b64encode(family.psk)) throw new Error("This tracker isn't set up with your family's key.");
  const second = channelNow(conn, TRIP_CHANNEL);
  if (second.used && second.name !== tripName) throw new Error("This tracker already uses its second channel for something else.");
  const now = radioOf(conn);
  if (now.region !== radio.region || now.preset !== radio.preset || now.slot !== radio.slot)
    throw new Error("This tracker uses other radio settings than the teachers' gateway, so they wouldn't hear each other. Nothing was changed.");
  return [
    ["Trip channel", admin.setChannel(TRIP_CHANNEL, CHANNEL_ROLE.SECONDARY, channelSettings({ name: tripName, psk: b64decode(tripKey) })), true],
    ["Family channel", admin.setChannel(0, CHANNEL_ROLE.PRIMARY, channelSettings({ ...family, precision: 0 })), true],
    ...setPositionProfile(conn, profile),
  ];
}
/** Stop sharing: positions go on the family's channel again, and the trip's is removed. */
export function planTripBack(conn, { family, tripName, profile }) {
  if (channelNow(conn, 0).key !== b64encode(family.psk)) throw new Error("This tracker isn't set up with your family's key.");
  const second = channelNow(conn, TRIP_CHANNEL);
  return [
    ["Family channel", admin.setChannel(0, CHANNEL_ROLE.PRIMARY, channelSettings(family)), true],
    ...(second.used && second.name !== tripName ? [] : [["Trip channel", admin.setChannel(TRIP_CHANNEL, CHANNEL_ROLE.DISABLED, new Uint8Array())]]),
    ...setPositionProfile(conn, profile),
  ];
}

/** Ask the radio for all its settings again. Usually answered after everything sent before, but not always (see applyPlan). */
function readBack(conn, timeoutMs = 25000) {
  return new Promise((res, rej) => {
    const done = (err) => { clearTimeout(t); conn.removeEventListener("status", on); err ? rej(err) : res(); };
    const on = (e) => {
      if (e.detail.status === "connected") done();
      else if (e.detail.status === "error" || e.detail.status === "reconnecting") done(new Error("The radio stopped answering before the settings were saved. Try again."));
    };
    const t = setTimeout(() => done(new Error("The radio stopped answering before the settings were saved. Try again.")), timeoutMs);
    conn.addEventListener("status", on);
    conn.write(toRadio.wantConfig((Math.random() * 1e9) >>> 0)).catch(done);
  });
}

/** Send the steps inside one settings transaction, check that the radio took them, then save. The radio restarts
 * after the commit. Throws if a setting didn't stick (radios drop invalid or lost messages without a word). */
export async function applyPlan(conn, steps, onProgress = () => {}) {
  if (conn.myNum == null) throw new Error("Radio hasn't identified itself yet");
  const send = (bytes) => conn.write(adminToRadio(conn.myNum, bytes));
  await send(admin.begin());
  await sleep(400);
  for (let i = 0; i < steps.length; i++) {
    onProgress(steps[i][0], i, steps.length);
    await send(steps[i][1]);
    await sleep(600);  // radios process admin messages one at a time; don't flood the BLE link
  }
  onProgress("Checking the settings", steps.length, steps.length);
  await readBack(conn);
  let missing = steps.filter((s) => !stepStored(conn, s) || !stepStored(conn, s, SHOULD_MATCH));
  // Send what's missing again, a few times: firmware switches ignore_mqtt back on when the region is first chosen, a
  // message can get lost, and a radio that is busy looking for its server may answer before it has taken the last one.
  for (let round = 0; missing.length && round < 3; round++) {
    for (const s of missing) { await send(s[1]); await sleep(800); }
    await readBack(conn);
    missing = steps.filter((s) => !stepStored(conn, s));
  }
  onProgress("Saving and restarting", steps.length, steps.length);
  await send(admin.commit());  // also after a failure: it closes the transaction
  await sleep(3000);
  if (missing.length) {
    console.warn("Settings the radio didn't accept:", missing.map((s) => s[0]).join(", "));
    throw new Error("The radio didn't accept all the settings. Try again, or update its firmware.");
  }
}

// ---------------------------------------------------------------- remote administration over the mesh
/* Changing a tracker's settings without holding it: the app talks to a radio it is connected to (Bluetooth/USB),
 * which sends admin messages to the tracker as public-key encrypted direct messages. The tracker only accepts them
 * from radios whose public key it lists as an admin key (written at setup, see planFor), and only with a session
 * passkey it handed out in the last 5 minutes, so the first request is a read that returns one.
 *
 * Not (yet) through the home gateway: that would need the browser to sign as its own virtual node (X25519 key kept on
 * the parent's device, so the server still couldn't forge commands), MQTT downlink on the gateway, and firmware that
 * accepts admin messages arriving over MQTT, which is unverified. */

const ROUTING_ERROR = { 1: "NO_ROUTE", 2: "GOT_NAK", 3: "TIMEOUT", 5: "MAX_RETRANSMIT", 6: "NO_CHANNEL", 8: "NO_RESPONSE",
  9: "DUTY_CYCLE_LIMIT", 32: "BAD_REQUEST", 33: "NOT_AUTHORIZED", 34: "PKI_FAILED", 35: "PKI_UNKNOWN_PUBKEY",
  36: "ADMIN_BAD_SESSION_KEY", 37: "ADMIN_PUBLIC_KEY_UNAUTHORIZED", 38: "RATE_LIMIT_EXCEEDED" };

/** Why a remote change failed, in words a parent can act on. */
export class RemoteError extends Error {
  constructor(code) {
    super({
      NOT_AUTHORIZED: "The tracker doesn't accept changes from this radio.",
      ADMIN_PUBLIC_KEY_UNAUTHORIZED: "The tracker doesn't accept changes from this radio.",
      PKI_UNKNOWN_PUBKEY: "Your radio hasn't heard this tracker's key yet. Wait until it has heard the tracker, then try again.",
      PKI_FAILED: "Your radio hasn't heard this tracker's key yet. Wait until it has heard the tracker, then try again.",
      ADMIN_BAD_SESSION_KEY: "The tracker's answer expired. Try again.",
      DUTY_CYCLE_LIMIT: "Your radio has used up its allowed airtime for now. Try again in a while.",
      RATE_LIMIT_EXCEEDED: "Your radio has used up its allowed airtime for now. Try again in a while.",
    }[code] || "The tracker didn't answer. It may be out of range of your radio, or switched off.");
    this.code = code;
  }
}

/** One admin message to another node, as a ToRadio packet: PKI-encrypted DM, with a receipt requested. */
function remoteAdminPacket(to, adminBytes, { publicKey, wantResponse = false } = {}) {
  const id = randId();
  const data = new PBW().varint(1, ADMIN_APP).bytes(2, adminBytes);
  if (wantResponse) data.varint(3, 1);
  const mp = new PBW().fixed32(2, to).varint(3, 0).msg(4, data).fixed32(6, id).varint(10, 1); // want_ack
  if (publicKey) mp.bytes(16, publicKey);  // the tracker's key, in case our radio hasn't stored it yet
  mp.varint(17, 1);                        // pki_encrypted: never fall back to the shared channel key
  return { id, bytes: new PBW().msg(1, mp).done() };
}

/** Send one admin message and wait for its answer: the admin reply (wantResponse) or the tracker's receipt. */
function exchange(conn, to, adminBytes, { publicKey, wantResponse, timeoutMs = 60000 }) {
  const { id, bytes } = remoteAdminPacket(to, adminBytes, { publicKey, wantResponse });
  return new Promise((resolve, reject) => {
    const done = (fn, v) => { clearTimeout(timer); conn.removeEventListener("packet", onPacket); fn(v); };
    const timer = setTimeout(() => done(reject, new RemoteError("TIMEOUT")), timeoutMs);
    const onPacket = (e) => {
      const p = e.detail;
      if (p.request_id !== id) return;
      if (p.type === "routing") {
        if (p.data.error) return done(reject, new RemoteError(ROUTING_ERROR[p.data.error] || "NO_RESPONSE"));
        // Only the tracker's own receipt counts: our radio also reports "sent into the mesh".
        if (!wantResponse && p.num === to) done(resolve, null);
      } else if (p.type === "admin" && p.num === to && wantResponse) {
        done(resolve, pbDecode(p.data.payload));
      }
    };
    conn.addEventListener("packet", onPacket);
    conn.write(bytes).catch((err) => done(reject, err));
  });
}

/**
 * Switch a tracker to another profile over the mesh, through the radio `conn` is connected to.
 * target: { num, publicKey? (base64) }. Resolves once the tracker has confirmed the change; it then restarts.
 */
export async function remoteSetProfile(conn, target, profileId, onProgress = () => {}) {
  const p = trackerProfile(profileId);
  if (!p) throw new Error("Unknown profile");
  const to = target.num >>> 0;
  const publicKey = target.publicKey ? b64decode(target.publicKey) : undefined;
  const ask = async (request) => {
    // One retry: a single LoRa packet is easily lost.
    for (let attempt = 0; ; attempt++) {
      try { return await exchange(conn, to, request, { publicKey, wantResponse: true }); }
      catch (e) { if (attempt || e.code !== "TIMEOUT") throw e; }
    }
  };
  onProgress("Asking the tracker for its settings", 0, 5);
  const devReply = await ask(admin.getConfig(CONFIG_TYPE.device));
  onProgress("Asking the tracker for its settings", 1, 5);
  const posReply = await ask(admin.getConfig(CONFIG_TYPE.position));
  const telReply = await ask(admin.getModuleConfig(5)); // ModuleConfigType.TELEMETRY_CONFIG
  const passkey = F.bytes(posReply, 101) || F.bytes(devReply, 101);
  const section = (reply, field, tag = 6) => { const c = F.bytes(reply, tag); return (c && F.bytes(pbDecode(c), field)) || new Uint8Array(); };
  const device = section(devReply, CFG.device), position = section(posReply, CFG.position), telemetry = section(telReply, MOD.telemetry, 8);
  if (!passkey) throw new RemoteError("NOT_AUTHORIZED");
  const withKey = (adminBytes) => concat(adminBytes, new PBW().bytes(101, passkey).done());
  const send = (adminBytes, timeoutMs) => exchange(conn, to, withKey(adminBytes), { publicKey, timeoutMs });

  const currentRole = F.u32(pbDecode(device), 1) ?? 0;
  onProgress("Sending the new settings", 2, 5);
  await send(admin.begin());
  await send(admin.setConfig(CFG.position, concat(position, patch.trackerPosition(p))));
  if (currentRole !== p.role) {
    onProgress("Sending the new settings", 3, 5);
    await send(admin.setConfig(CFG.device, concat(device, patch.device({ role: p.role }))));
  }
  // After the role, which has defaults of its own for this.
  await send(admin.setModuleConfig(MOD.telemetry, concat(telemetry, patch.heartbeat())));
  onProgress("Saving and restarting", 4, 5);
  // The tracker saves and restarts on commit, so its receipt can get lost: everything before it was confirmed.
  try { await send(admin.commit(), 30000); return { confirmed: true }; }
  catch (e) { if (e.code === "TIMEOUT") return { confirmed: false }; throw e; }
}
