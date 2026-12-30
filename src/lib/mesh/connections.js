// @ts-nocheck
/* Lykta connections. Each emits "packet" (normalised packet) and "status" events.
 *   MqttConn   - remote: encrypted packets from the family's gateway via an MQTT broker (WebSocket)
 *   BleConn    - direct: Web Bluetooth to a Meshtastic node (Chrome/Edge, Android/desktop)
 *   SerialConn - direct: USB cable (Chrome/Edge desktop)
 *   HttpConn   - direct: node on WiFi, same network
 *   DemoConn   - simulated family, real encryption, no radio needed */
import * as M from "./protocol.js";
import mqtt from "mqtt";
import { haversine as H, bearing } from "./tracker.js";
import { TRACKER_PROFILES } from "./radio.js";

class Conn extends EventTarget {
  constructor() { super(); this.status = "idle"; this.stats = { received: 0, decoded: 0, foreign: 0, plaintext: 0 }; }
  setStatus(s, detail) { this.status = s; this.dispatchEvent(new CustomEvent("status", { detail: { status: s, detail } })); }
  emitPacket(pkt) { this.stats.decoded++; this.dispatchEvent(new CustomEvent("packet", { detail: pkt })); }
  get canSend() { return false; }
  /** Can ask a tracker for its position now (requestPosition). */
  get canPing() { return this.canSend; }
}

/** This device's own node number, used as the sender of requests sent through the gateway. Made up once per device,
 * away from the reserved low numbers and broadcast. */
function deviceNum() {
  const KEY = "lykta:node-num";
  let n = Number(localStorage.getItem(KEY));
  if (!n) {
    n = 0x10 + (crypto.getRandomValues(new Uint32Array(1))[0] % 0xffffffe0);
    localStorage.setItem(KEY, String(n));
  }
  return n >>> 0;
}

// ---------------------------------------------------------------- MQTT (remote)
class MqttConn extends Conn {
  constructor({ broker, topic, username, password, channels }) {
    super();
    this.cfg = { broker, topic: topic.replace(/\/+$/, ""), username, password };
    this.channels = channels;
    this.kind = "mqtt";
  }
  get label() { return `${this.cfg.topic} @ ${this.cfg.broker.replace(/^wss?:\/\//, "")}`; }
  start() {
        this.setStatus("connecting");
    this.client = mqtt.connect(this.cfg.broker, {
      clientId: "lykta-" + Math.random().toString(16).slice(2, 10),
      username: this.cfg.username || undefined, password: this.cfg.password || undefined,
      reconnectPeriod: 4000, connectTimeout: 12000, clean: true,
    });
    this.client.on("connect", () => {
      // 2/e: encrypted packets from the family's gateway. lykta/: sync between the family's devices (see sync.js).
      this.client.subscribe([`${this.cfg.topic}/2/e/#`, `${this.cfg.topic}/lykta/#`], (err, granted) =>
        err || granted?.some((g) => g.qos === 128)
          ? this.setStatus("error", "Not allowed to read this topic")
          : this.setStatus("connected"));
    });
    this.client.on("reconnect", () => this.setStatus("reconnecting"));
    this.client.on("offline", () => this.setStatus("offline"));
    this.client.on("error", (e) => this.setStatus("error",
      /not authorized|bad user ?name/i.test(e.message) ? "Your family is unknown to this server. It was probably set up on another Lykta server." : e.message));
    this.client.on("message", (topic, payload, packet) => {
      const sync = `${this.cfg.topic}/lykta/`;
      if (topic.startsWith(sync)) this.dispatchEvent(new CustomEvent("sync", { detail: { sub: topic.slice(sync.length), payload: new Uint8Array(payload), retained: packet.retain } }));
      else this.handle(new Uint8Array(payload));
    });
  }
  get canPing() { return this.status === "connected" && this.channels.some((c) => c.key); }
  /** Ask a tracker for its position through the home gateway (needs downlink on the gateway's family channel). */
  async requestPosition(toId) {
    if (!this.client?.connected) throw new Error("Not connected");
    const channel = this.channels.find((c) => c.key && !c.isDefaultKey) || this.channels.find((c) => c.key);
    const from = deviceNum();
    const env = await M.positionRequest({ from, to: parseInt(toId.slice(1), 16), channel });
    // The topic a gateway would use for this packet; the family's gateway subscribes to its channel's.
    this.client.publish(`${this.cfg.topic}/2/e/${channel.name}/${M.nodeId(from)}`, env, { qos: 0 });
  }
  /** Publish below the family's topic (used by sync). */
  publish(sub, bytes, { retain = false } = {}) {
    if (this.client?.connected) this.client.publish(`${this.cfg.topic}/${sub}`, bytes, { qos: 0, retain });
  }
  async handle(bytes) {
    this.stats.received++;
    const pkt = await M.decodeEnvelope(bytes, this.channels);
    // Position requests carry nothing to show: mostly our own (or another family device's) on their way to the gateway.
    if (pkt?.type === "position-request") return;
    if (pkt) return this.emitPacket(pkt);
    // Not ours - but check for the common setup mistake: gateway publishing unencrypted.
    try {
      const mp = M.F.msg(M.pbDecode(bytes), 1);
      if (mp && M.F.has(mp, 4) && !M.F.has(mp, 5) && this.channels.some((c) => c.hash === M.F.u32(mp, 3))) {
        this.stats.plaintext++;
        if (this.stats.plaintext === 1) this.dispatchEvent(new CustomEvent("warning", { detail:
          "Your gateway is sending UNENCRYPTED packets. Turn on MQTT → \"Encryption enabled\" on the gateway. Unencrypted packets are ignored." }));
        return;
      }
    } catch (e) { /* not a ServiceEnvelope */ }
    this.stats.foreign++;
  }
  stop() { if (this.client) this.client.end(true); this.setStatus("idle"); }
}

// ---------------------------------------------------------------- direct radio (shared logic)
class DirectConn extends Conn {
  constructor() {
    super();
    this.channelsSeen = []; this.myNum = null; this.owner = null; this.metadata = null;
    this.config = {}; this.moduleConfig = {};   // raw settings bytes per section, used to merge changes safely
  }
  get canSend() { return this.status === "connected"; }
  handleFromRadio(bytes) {
    this.stats.received++;
    let evs;
    try { evs = M.decodeFromRadio(bytes); } catch (e) { return; }
    for (const ev of evs) {
      if (ev.kind === "packet") {
        if (ev.pkt.num === this.myNum && ev.pkt.type === "nodeinfo") this.owner = ev.pkt.data;
        this.emitPacket(ev.pkt);
      }
      else if (ev.kind === "myinfo") { this.myNum = ev.num; this.env = ev.env; }
      else if (ev.kind === "channel") this.channelsSeen.push(ev);
      else if (ev.kind === "config") this.config[ev.field] = ev.bytes;
      else if (ev.kind === "moduleConfig") this.moduleConfig[ev.field] = ev.bytes;
      else if (ev.kind === "metadata") this.metadata = ev;
      else if (ev.kind === "configComplete") this.setStatus("connected");
      else if (ev.kind === "rebooted") this.setStatus("reconnecting", "Radio rebooted");
    }
  }
  /** Resolves once the radio has sent its full configuration. */
  ready(timeoutMs = 20000) {
    if (this.status === "connected") return Promise.resolve();
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("The radio didn't answer. Is it on and not connected to another app?")), timeoutMs);
      this.addEventListener("status", (e) => {
        if (e.detail.status === "connected") { clearTimeout(t); res(); }
        if (e.detail.status === "error") { clearTimeout(t); rej(new Error(e.detail.detail || "Connection failed")); }
      });
    });
  }
  async requestPosition(toId) { await this.write(M.toRadio.requestPosition(parseInt(toId.slice(1), 16))); }
  get radioLabel() { return this.myNum != null ? M.nodeId(this.myNum) : ""; }
}

// ---------------------------------------------------------------- Bluetooth
const BLE = { svc: "6ba1b218-15a8-461f-9fa8-5dcae273eafd", to: "f75c76d2-129e-4dad-a1dd-7866124401e7",
  from: "2c55e69e-4993-11ed-b878-0242ac120002", num: "ed9da18c-a800-4f66-a670-aa7547e34453" };

class BleConn extends DirectConn {
  constructor() { super(); this.kind = "ble"; }
  static supported() { return !!(navigator.bluetooth); }
  get label() { return `Bluetooth: ${this.device ? this.device.name : "radio"}`; }
  async start(device) {
    this.setStatus("connecting");
    this.device = device || await navigator.bluetooth.requestDevice({ filters: [{ services: [BLE.svc] }] });
    this.device.addEventListener("gattserverdisconnected", () => {
      if (this.stopped) return;
      this.setStatus("reconnecting", "Bluetooth link lost");
      setTimeout(() => this.connect().catch((e) => this.setStatus("error", e.message)), 3000);
    });
    await this.connect();
  }
  async connect() {
    const gatt = await this.device.gatt.connect();
    const svc = await gatt.getPrimaryService(BLE.svc);
    this.cTo = await svc.getCharacteristic(BLE.to);
    this.cFrom = await svc.getCharacteristic(BLE.from);
    const cNum = await svc.getCharacteristic(BLE.num);
    await cNum.startNotifications();
    cNum.addEventListener("characteristicvaluechanged", () => this.drain());
    await this.write(M.toRadio.wantConfig((Math.random() * 1e9) >>> 0));
    await this.drain();
    clearInterval(this.poll);
    this.poll = setInterval(() => this.drain(), 5000);  // safety net if a notification is missed
  }
  async drain() {
    if (this.draining) { this.again = true; return; }
    this.draining = true;
    try {
      do {
        this.again = false;
        for (;;) {
          const v = await this.cFrom.readValue();
          if (!v.byteLength) break;
          this.handleFromRadio(new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)));
        }
      } while (this.again);
    } catch (e) { /* link dropped; the disconnect handler reconnects */ }
    this.draining = false;
  }
  async write(bytes) { await this.cTo.writeValue(bytes); setTimeout(() => this.drain(), 300); }
  stop() { this.stopped = true; clearInterval(this.poll); if (this.device && this.device.gatt.connected) this.device.gatt.disconnect(); this.setStatus("idle"); }
}

// ---------------------------------------------------------------- USB serial
class SerialConn extends DirectConn {
  constructor() { super(); this.kind = "serial"; }
  static supported() { return !!(navigator.serial); }
  get label() { return "USB radio"; }
  /** port: one the user already picked (after installing firmware). */
  async start(port) {
    this.setStatus("connecting");
    this.port = port || await navigator.serial.requestPort();
    await this.port.open({ baudRate: 115200 });
    this.writer = this.port.writable.getWriter();
    await this.writer.write(new Uint8Array(32).fill(0xc3));  // wake the serial API
    await this.write(M.toRadio.wantConfig((Math.random() * 1e9) >>> 0));
    this.hb = setInterval(() => this.write(M.toRadio.heartbeat()).catch(() => {}), 60000);
    this.readLoop();
  }
  async readLoop() {
    const de = new M.Deframer();
    this.reader = this.port.readable.getReader();
    try {
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        for (const f of de.push(value)) this.handleFromRadio(f);
      }
    } catch (e) { if (!this.stopped) this.setStatus("error", "USB disconnected"); }
  }
  async write(bytes) { await this.writer.write(M.frame(bytes)); }
  async stop() {
    this.stopped = true; clearInterval(this.hb);
    try { await this.reader.cancel(); this.reader.releaseLock(); this.writer.releaseLock(); await this.port.close(); } catch (e) { /* already closed */ }
    this.setStatus("idle");
  }
}

// ---------------------------------------------------------------- WiFi / HTTP
class HttpConn extends DirectConn {
  constructor(url) { super(); this.kind = "http"; this.base = url.replace(/\/+$/, ""); if (!/^https?:/.test(this.base)) this.base = "http://" + this.base; }
  get label() { return `WiFi: ${this.base.replace(/^https?:\/\//, "")}`; }
  async start() {
    this.setStatus("connecting");
    try { await this.write(M.toRadio.wantConfig((Math.random() * 1e9) >>> 0)); }
    catch (e) {
      const mixed = location.protocol === "https:" && this.base.startsWith("http:");
      throw new Error(mixed ? "This page is https, so the browser blocks http:// radios. Use https://<radio-ip> (accept its certificate first) or Bluetooth."
        : "Can't reach the radio. If it uses https, open " + this.base + " once and accept its certificate.");
    }
    this.loop();
  }
  async loop() {
    while (!this.stopped) {
      try {
        const r = await fetch(this.base + "/api/v1/fromradio?all=false", { cache: "no-store" });
        const b = new Uint8Array(await r.arrayBuffer());
        if (b.length) { this.handleFromRadio(b); continue; }
        if (this.status !== "connected" && this.status !== "connecting") this.setStatus("connected");
      } catch (e) { this.setStatus("reconnecting", "Radio not reachable"); }
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  async write(bytes) {
    const r = await fetch(this.base + "/api/v1/toradio", { method: "PUT", body: bytes, headers: { "Content-Type": "application/x-protobuf" } });
    if (!r.ok) throw new Error("HTTP " + r.status);
  }
  stop() { this.stopped = true; this.setStatus("idle"); }
}

// ---------------------------------------------------------------- demo
const DEMO = {
  channel: "Familjen:" + "q0hJ2YjZ7mQp1vT5sXk8Lw==",
  neighbour: "Grannar:" + "Z3Jhbm5hcnMtaGVtbGlnYQ==",
  // Real places in Majorna, Gothenburg (OpenStreetMap). Routes follow real streets (FOSSGIS/OSRM foot and bike routing).
  home: [57.69375, 11.91977],      // Chapmans Torg, a public square
  school: [57.68493, 11.91433],    // Sannaskolan
  practice: [57.68958, 11.93666],  // Majvallen football pitches
  kids: [
    { num: 0xa11ce001, long: "Edith tracker", short: "EDTH", alias: "Edith", color: "#e5484d", profile: "battery", speed: 1.3, delay: 0, stay: [240, 300],
      route: [[57.69372, 11.91971], [57.69361, 11.91995], [57.69344, 11.91966], [57.69336, 11.91961], [57.69334, 11.91965], [57.69325, 11.91983], [57.69316, 11.91986], [57.69313, 11.91989], [57.69310, 11.91992], [57.69300, 11.91968], [57.69285, 11.91931], [57.69279, 11.91916], [57.69275, 11.91921], [57.69271, 11.91926], [57.69272, 11.91930], [57.69272, 11.91935], [57.69271, 11.91942], [57.69269, 11.91946], [57.69266, 11.91949], [57.69265, 11.91951], [57.69259, 11.91956], [57.69247, 11.91961], [57.69230, 11.91958], [57.69221, 11.91956], [57.69222, 11.91958], [57.69222, 11.91964], [57.69218, 11.91963], [57.69210, 11.91962], [57.69199, 11.91965], [57.69188, 11.91972], [57.69176, 11.91983], [57.69164, 11.91998], [57.69153, 11.92011], [57.69145, 11.92017], [57.69137, 11.92019], [57.69136, 11.92018], [57.69134, 11.92018], [57.69130, 11.92017], [57.69124, 11.92015], [57.69082, 11.91984], [57.69071, 11.91976], [57.69060, 11.91968], [57.69042, 11.91955], [57.69033, 11.91954], [57.69027, 11.91957], [57.69012, 11.91970], [57.69009, 11.91968], [57.69003, 11.91963], [57.68990, 11.91954], [57.68988, 11.91951], [57.68978, 11.91951], [57.68974, 11.91948], [57.68973, 11.91944], [57.68972, 11.91942], [57.68971, 11.91937], [57.68970, 11.91932], [57.68969, 11.91928], [57.68967, 11.91926], [57.68964, 11.91925], [57.68962, 11.91924], [57.68961, 11.91922], [57.68960, 11.91912], [57.68955, 11.91904], [57.68953, 11.91898], [57.68950, 11.91892], [57.68947, 11.91886], [57.68943, 11.91877], [57.68946, 11.91869], [57.68942, 11.91861], [57.68934, 11.91845], [57.68932, 11.91840], [57.68928, 11.91846], [57.68924, 11.91838], [57.68906, 11.91799], [57.68886, 11.91757], [57.68860, 11.91699], [57.68825, 11.91621], [57.68804, 11.91586], [57.68807, 11.91580], [57.68794, 11.91559], [57.68791, 11.91553], [57.68791, 11.91547], [57.68792, 11.91542], [57.68790, 11.91538], [57.68783, 11.91526], [57.68781, 11.91524], [57.68778, 11.91519], [57.68769, 11.91504], [57.68767, 11.91501], [57.68764, 11.91505], [57.68762, 11.91505], [57.68748, 11.91480], [57.68736, 11.91462], [57.68704, 11.91407], [57.68679, 11.91366], [57.68672, 11.91355], [57.68670, 11.91354], [57.68662, 11.91342], [57.68659, 11.91349], [57.68642, 11.91319], [57.68633, 11.91305], [57.68628, 11.91297], [57.68621, 11.91287], [57.68617, 11.91281], [57.68610, 11.91269], [57.68603, 11.91253], [57.68590, 11.91209], [57.68584, 11.91184], [57.68574, 11.91191], [57.68536, 11.91202], [57.68491, 11.91215], [57.68481, 11.91216], [57.68471, 11.91216], [57.68471, 11.91301], [57.68470, 11.91305], [57.68469, 11.91310], [57.68467, 11.91316], [57.68464, 11.91321], [57.68459, 11.91325], [57.68461, 11.91331], [57.68484, 11.91371]] },
    { num: 0xc0ffee02, long: "Teo bike", short: "TEO", alias: "Teo", color: "#3e63dd", profile: "twoway", speed: 4.5, delay: 100, stay: [300, 240],
      route: [[57.69372, 11.91971], [57.69376, 11.91962], [57.69383, 11.91948], [57.69396, 11.91967], [57.69409, 11.91948], [57.69411, 11.91945], [57.69414, 11.91938], [57.69416, 11.91935], [57.69418, 11.91931], [57.69420, 11.91927], [57.69421, 11.91924], [57.69424, 11.91919], [57.69419, 11.91910], [57.69423, 11.91903], [57.69448, 11.91860], [57.69449, 11.91857], [57.69449, 11.91852], [57.69454, 11.91849], [57.69457, 11.91849], [57.69459, 11.91843], [57.69462, 11.91838], [57.69465, 11.91837], [57.69468, 11.91836], [57.69470, 11.91831], [57.69472, 11.91827], [57.69486, 11.91815], [57.69488, 11.91813], [57.69495, 11.91807], [57.69499, 11.91806], [57.69502, 11.91806], [57.69506, 11.91808], [57.69509, 11.91804], [57.69516, 11.91799], [57.69520, 11.91796], [57.69521, 11.91792], [57.69523, 11.91788], [57.69526, 11.91783], [57.69529, 11.91780], [57.69532, 11.91778], [57.69536, 11.91777], [57.69540, 11.91778], [57.69543, 11.91780], [57.69545, 11.91783], [57.69547, 11.91787], [57.69548, 11.91793], [57.69549, 11.91801], [57.69550, 11.91809], [57.69551, 11.91829], [57.69553, 11.91863], [57.69555, 11.91876], [57.69557, 11.91887], [57.69561, 11.91897], [57.69569, 11.91916], [57.69586, 11.91953], [57.69598, 11.91979], [57.69604, 11.91987], [57.69609, 11.91991], [57.69615, 11.91994], [57.69627, 11.91993], [57.69630, 11.91993], [57.69632, 11.91996], [57.69633, 11.92000], [57.69636, 11.92019], [57.69641, 11.92058], [57.69651, 11.92105], [57.69658, 11.92137], [57.69667, 11.92178], [57.69672, 11.92201], [57.69686, 11.92253], [57.69692, 11.92282], [57.69699, 11.92325], [57.69702, 11.92345], [57.69693, 11.92353], [57.69676, 11.92362], [57.69672, 11.92365], [57.69670, 11.92368], [57.69668, 11.92372], [57.69667, 11.92377], [57.69667, 11.92385], [57.69667, 11.92394], [57.69668, 11.92410], [57.69669, 11.92424], [57.69670, 11.92433], [57.69671, 11.92442], [57.69675, 11.92455], [57.69678, 11.92452], [57.69680, 11.92450], [57.69682, 11.92450], [57.69684, 11.92452], [57.69687, 11.92455], [57.69689, 11.92462], [57.69713, 11.92550], [57.69718, 11.92564], [57.69720, 11.92569], [57.69734, 11.92620], [57.69734, 11.92629], [57.69745, 11.92673], [57.69746, 11.92679], [57.69749, 11.92689], [57.69751, 11.92698], [57.69754, 11.92704], [57.69783, 11.92807], [57.69784, 11.92814], [57.69786, 11.92821], [57.69788, 11.92829], [57.69809, 11.92900], [57.69812, 11.92926], [57.69821, 11.92926], [57.69825, 11.92930], [57.69830, 11.92938], [57.69841, 11.92966], [57.69850, 11.92988], [57.69857, 11.93007], [57.69859, 11.93015], [57.69860, 11.93022], [57.69866, 11.93040], [57.69840, 11.93067], [57.69829, 11.93079], [57.69815, 11.93093], [57.69813, 11.93096], [57.69811, 11.93097], [57.69804, 11.93106], [57.69803, 11.93107], [57.69801, 11.93114], [57.69799, 11.93122], [57.69768, 11.93156], [57.69761, 11.93165], [57.69757, 11.93160], [57.69753, 11.93150], [57.69750, 11.93154], [57.69743, 11.93161], [57.69737, 11.93167], [57.69726, 11.93179], [57.69716, 11.93191], [57.69702, 11.93206], [57.69686, 11.93223], [57.69685, 11.93225], [57.69661, 11.93251], [57.69636, 11.93278], [57.69629, 11.93286], [57.69627, 11.93288], [57.69622, 11.93293], [57.69617, 11.93299], [57.69611, 11.93304], [57.69594, 11.93324], [57.69591, 11.93327], [57.69578, 11.93344], [57.69548, 11.93375], [57.69542, 11.93383], [57.69537, 11.93389], [57.69520, 11.93407], [57.69495, 11.93435], [57.69460, 11.93473], [57.69452, 11.93482], [57.69449, 11.93485], [57.69445, 11.93490], [57.69439, 11.93496], [57.69432, 11.93504], [57.69414, 11.93522], [57.69404, 11.93533], [57.69394, 11.93544], [57.69389, 11.93550], [57.69383, 11.93554], [57.69375, 11.93559], [57.69368, 11.93562], [57.69363, 11.93565], [57.69357, 11.93568], [57.69354, 11.93570], [57.69353, 11.93570], [57.69348, 11.93571], [57.69345, 11.93571], [57.69342, 11.93571], [57.69337, 11.93572], [57.69324, 11.93574], [57.69301, 11.93578], [57.69276, 11.93581], [57.69264, 11.93584], [57.69262, 11.93586], [57.69258, 11.93587], [57.69252, 11.93590], [57.69248, 11.93593], [57.69245, 11.93594], [57.69224, 11.93595], [57.69210, 11.93598], [57.69207, 11.93599], [57.69203, 11.93599], [57.69199, 11.93600], [57.69191, 11.93601], [57.69185, 11.93602], [57.69179, 11.93602], [57.69175, 11.93601], [57.69172, 11.93600], [57.69165, 11.93596], [57.69157, 11.93590], [57.69152, 11.93585], [57.69148, 11.93580], [57.69130, 11.93563], [57.69113, 11.93548], [57.69107, 11.93543], [57.69103, 11.93541], [57.69099, 11.93537], [57.69096, 11.93536], [57.69090, 11.93533], [57.69082, 11.93527], [57.69022, 11.93475], [57.69013, 11.93468], [57.69005, 11.93460], [57.68997, 11.93453], [57.68994, 11.93450], [57.68989, 11.93446], [57.68983, 11.93442], [57.68982, 11.93444], [57.68982, 11.93450], [57.68981, 11.93455], [57.68981, 11.93461], [57.68981, 11.93463], [57.68981, 11.93469], [57.68982, 11.93475], [57.68984, 11.93492], [57.68978, 11.93496], [57.68995, 11.93653]] },
    // The dog's walk: a loop round the blocks and back home.
    { num: 0xd0600003, long: "Sigge collar", short: "SIGG", alias: "Sigge", color: "#c99a00", profile: "battery", quietFirst: true, speed: 1.4, delay: 45, kind: "pet", stay: [300, 30],
      route: [[57.69372, 11.91971], [57.69376, 11.91962], [57.69383, 11.91948], [57.69396, 11.91967], [57.69409, 11.91948], [57.69411, 11.91945], [57.69414, 11.91938], [57.69416, 11.91935], [57.69418, 11.91931], [57.69420, 11.91927], [57.69421, 11.91924], [57.69424, 11.91919], [57.69426, 11.91915], [57.69426, 11.91913], [57.69426, 11.91911], [57.69426, 11.91909], [57.69452, 11.91862], [57.69457, 11.91849], [57.69459, 11.91843], [57.69462, 11.91838], [57.69465, 11.91837], [57.69468, 11.91836], [57.69470, 11.91831], [57.69472, 11.91827], [57.69486, 11.91815], [57.69488, 11.91813], [57.69486, 11.91806], [57.69484, 11.91796], [57.69497, 11.91786], [57.69517, 11.91769], [57.69526, 11.91761], [57.69536, 11.91755], [57.69543, 11.91752], [57.69553, 11.91751], [57.69554, 11.91725], [57.69555, 11.91707], [57.69555, 11.91702], [57.69558, 11.91711], [57.69560, 11.91724], [57.69560, 11.91740], [57.69560, 11.91769], [57.69561, 11.91798], [57.69561, 11.91802], [57.69563, 11.91829], [57.69566, 11.91874], [57.69567, 11.91898], [57.69571, 11.91906], [57.69595, 11.91960], [57.69601, 11.91972], [57.69608, 11.91979], [57.69613, 11.91983], [57.69619, 11.91984], [57.69626, 11.91982], [57.69634, 11.91980], [57.69640, 11.91978], [57.69642, 11.91992], [57.69649, 11.91988], [57.69655, 11.92037], [57.69657, 11.92049], [57.69667, 11.92095], [57.69679, 11.92147], [57.69680, 11.92150], [57.69679, 11.92147], [57.69667, 11.92095], [57.69657, 11.92049], [57.69655, 11.92037], [57.69649, 11.91988], [57.69642, 11.91992], [57.69640, 11.91978], [57.69634, 11.91980], [57.69626, 11.91982], [57.69619, 11.91984], [57.69613, 11.91983], [57.69608, 11.91979], [57.69601, 11.91972], [57.69595, 11.91960], [57.69571, 11.91906], [57.69567, 11.91898], [57.69564, 11.91891], [57.69561, 11.91878], [57.69559, 11.91868], [57.69557, 11.91856], [57.69556, 11.91837], [57.69555, 11.91812], [57.69553, 11.91781], [57.69552, 11.91768], [57.69548, 11.91768], [57.69543, 11.91768], [57.69538, 11.91768], [57.69533, 11.91769], [57.69527, 11.91774], [57.69519, 11.91779], [57.69503, 11.91792], [57.69486, 11.91806], [57.69488, 11.91813], [57.69486, 11.91815], [57.69472, 11.91827], [57.69470, 11.91831], [57.69468, 11.91836], [57.69465, 11.91837], [57.69462, 11.91838], [57.69459, 11.91843], [57.69457, 11.91849], [57.69452, 11.91862], [57.69426, 11.91909], [57.69426, 11.91911], [57.69426, 11.91913], [57.69426, 11.91915], [57.69424, 11.91919], [57.69421, 11.91924], [57.69425, 11.91931], [57.69446, 11.91968], [57.69454, 11.91981], [57.69456, 11.91986], [57.69455, 11.91989], [57.69453, 11.91993], [57.69452, 11.91996], [57.69450, 11.92000], [57.69462, 11.92023], [57.69476, 11.92046], [57.69489, 11.92069], [57.69502, 11.92092], [57.69507, 11.92103], [57.69517, 11.92125], [57.69521, 11.92136], [57.69527, 11.92150], [57.69524, 11.92154], [57.69521, 11.92157], [57.69509, 11.92171], [57.69502, 11.92179], [57.69509, 11.92216], [57.69502, 11.92179], [57.69509, 11.92171], [57.69521, 11.92157], [57.69524, 11.92154], [57.69521, 11.92146], [57.69513, 11.92125], [57.69507, 11.92114], [57.69501, 11.92120], [57.69496, 11.92122], [57.69484, 11.92121], [57.69448, 11.92116], [57.69418, 11.92087], [57.69394, 11.92062], [57.69386, 11.92053], [57.69377, 11.92036], [57.69368, 11.92022], [57.69372, 11.92014], [57.69364, 11.92000], [57.69361, 11.91995], [57.69372, 11.91971]] },
    // A cargo bike parked at home with the movement alarm on: it stays put.
    { num: 0xb1ce0004, long: "Cargo bike", short: "BIKE", alias: "Cargo bike", color: "#12a594", profile: "longlife", speed: 1, delay: 5, kind: "bike", guard: true,
      route: [[57.69382, 11.91990]] },
  ],
  base: { num: 0xb0b0b001, long: "Home gateway", short: "HOME" },
  // A neighbour's roof node near the school that relays the trackers' packets (one hop).
  relay: [57.68610, 11.91530],
};
const routeLen = (r) => r.slice(1).reduce((s, p, i) => s + H(r[i][0], r[i][1], p[0], p[1]), 0);
function along(r, frac) {
  let target = frac * routeLen(r);
  for (let i = 1; i < r.length; i++) {
    const L = H(r[i - 1][0], r[i - 1][1], r[i][0], r[i][1]);
    if (target <= L) { const f = L ? target / L : 0; return [r[i - 1][0] + (r[i][0] - r[i - 1][0]) * f, r[i - 1][1] + (r[i][1] - r[i - 1][1]) * f]; }
    target -= L;
  }
  return r[r.length - 1];
}
const gauss = () => Math.sqrt(-2 * Math.log(Math.random() || 1e-9)) * Math.cos(2 * Math.PI * Math.random());
// GPS error: an offset per tracker that wanders a few metres, now and then with a small jump. Never more than 10 m.
const drift = new Map();
const jitter = ([lat, lon], key = 0) => {
  const d = drift.get(key) || [0, 0];
  d[0] = 0.7 * d[0] + 1.4 * gauss(); d[1] = 0.7 * d[1] + 1.4 * gauss();
  drift.set(key, d);
  const jump = Math.random() < 0.15 ? 5 + Math.random() * 3 : 0, a = Math.random() * 2 * Math.PI;
  let n = d[0] + jump * Math.sin(a), e = d[1] + jump * Math.cos(a);
  const f = Math.min(1, 10 / Math.hypot(n, e));
  n *= f; e *= f;
  return [lat + n / 111320, lon + e / (111320 * Math.cos(lat * Math.PI / 180))];
};
/** Packets that get lost for no visible reason: another radio sending at the same time, or someone in the way. */
const LOSS = 0.1;

// Demo radio coverage, roughly like a city: the signal fades with distance from the home gateway and the
// neighbour's relay, buildings and hills leave patchy spots, and packets too weak to decode are lost.
const SNR_LIMIT = -17.5;
function demoLink([lat, lon]) {
  let best = null;
  for (const [ll, hops] of [[DEMO.home, 0], [DEMO.relay, 1]]) {
    const d = H(lat, lon, ll[0], ll[1]);
    const snr = 6 - 30 * Math.log10(Math.max(d, 120) / 120) + 8 * Math.sin(lat * 3000) * Math.cos(lon * 2000) + gauss() * 2.5;
    if (!best || snr > best.snr) best = { snr, hops };
  }
  return best;
}

class DemoConn extends Conn {
  /** names: { home, bike, gateway } in the app's language. speedup 1 = real time, so speeds on the cards are real walking and cycling speeds. */
  constructor(tracker, names = {}, speedup = 1) {
    super(); this.kind = "demo"; this.tr = tracker; this.speedup = speedup;
    this.names = { home: "Home", bike: "Cargo bike", gateway: "Home gateway", ...names };
    this.channels = M.parseChannelInput(DEMO.channel);
    this.foreign = M.parseChannelInput(DEMO.neighbour)[0];
  }
  get label() { return "Demo family (simulated radios)"; }
  get canSend() { return true; }
  async packet(num, port, payload, t, ch, link = null) {
    const snr = link ? link.snr : Math.random() * 15 - 6, hops = link ? link.hops : Math.floor(Math.random() * 3);
    const env = await M.encodeEnvelope({ from: num, id: (Math.random() * 0xffffffff) >>> 0, channel: ch || this.channels[0], port,
      payload, rxTime: Math.floor(t), snr: +Math.min(10, snr).toFixed(2), rssi: Math.round(Math.max(-135, -112 + snr * 2)),
      hopStart: 3, hopLimit: 3 - hops, gateway: M.nodeId(DEMO.base.num) });
    // Exactly the path real MQTT data takes: decrypt with this family's key or drop.
    this.stats.received++;
    const pkt = await M.decodeEnvelope(env, this.channels);
    if (!pkt) { this.stats.foreign++; return null; }
    return pkt;
  }
  /** null when nobody heard it: too weak, or lost on the way. sure: always gets through. */
  pos(num, ll, t, { speed, heading, sure = false } = {}) {
    const gw = num === DEMO.base.num;
    const [lat, lon] = gw ? ll : jitter(ll, num);
    const link = gw ? null : demoLink([lat, lon]);
    if (link && !sure && (link.snr < SNR_LIMIT || Math.random() < LOSS)) return null;
    return this.packet(num, 3, M.payloads.position({ lat, lon, alt: 22 + Math.random() * 6, time: Math.floor(t), speed, heading, sats: 7 + Math.floor(Math.random() * 6) }), t, undefined, link);
  }
  tel(num, b, t) { return this.packet(num, 67, M.payloads.telemetry({ time: Math.floor(t), battery: Math.round(b), voltage: 3.3 + b / 100 * 0.9, ch_util: 4 + Math.random() * 10, air_util: 0.5 + Math.random() * 2, uptime: 99000 }), t); }
  info(n, t) { return this.packet(n.num, 4, M.payloads.nodeinfo({ id: M.nodeId(n.num), long_name: n.long, short_name: n.short, hw: 43 }), t); }

  async start() {
    this.setStatus("connecting");
    const tr = this.tr;
    if (!tr.zones.length) {
      tr.addZone({ name: this.names.home, kind: "home", lat: DEMO.home[0], lon: DEMO.home[1], radius: 45 });
      tr.addZone({ name: "Sannaskolan", kind: "school", lat: DEMO.school[0], lon: DEMO.school[1], radius: 80 });
      tr.addZone({ name: "Majvallen", kind: "activity", lat: DEMO.practice[0], lon: DEMO.practice[1], radius: 90 });
    }
    if (!tr.nodes.size) await this.seed();
    this.setStatus("connected");
    // Everyone reports in straight away (where they start), even those whose walk starts later.
    for (const k of DEMO.kids) {
      const n = tr.nodes.get(M.nodeId(k.num));
      if (n && !n.profile) tr.edit(n.id, { profile: k.profile }); // a demo started before profiles were part of it
      this.emitIf(await this.pos(k.num, k.route[0], Date.now() / 1000, { sure: true }));
      this.emitIf(await this.tel(k.num, 86, Date.now() / 1000));
      this.kidLoop(k);
    }
    const gateway = async () => this.emitIf(await this.tel(DEMO.base.num, 101, Date.now() / 1000));
    await gateway();
    this.timers = [setInterval(gateway, 10 * 60000), setInterval(async () => {
      // a neighbouring family's packet on the same broker: we can't decrypt it, so it is dropped
      await this.packet(0xdeadbe01, 3, M.payloads.position({ lat: 57.6920, lon: 11.9165, time: Math.floor(Date.now() / 1000) }), Date.now() / 1000, this.foreign);
    }, 45000)];
  }
  emitIf(pkt) { if (pkt) this.emitPacket(pkt); }

  async seed() {
    const tr = this.tr, now = Date.now() / 1000;
    const old = now - 5 * 86400;
    tr.onPacket(await this.info({ ...DEMO.base, long: this.names.gateway }, old), { quiet: true });
    tr.onPacket(await this.pos(DEMO.base.num, DEMO.home, old), { quiet: true });
    for (const k of DEMO.kids) {
      tr.onPacket(await this.info(k, old), { quiet: true });
      tr.edit(M.nodeId(k.num), { tracked: true, alias: k.kind === "bike" ? this.names.bike : k.alias, color: k.color, kind: k.kind || "person", guard: !!k.guard, profile: k.profile });
    }
    const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
    for (const daysAgo of [3, 2, 1]) {
      const day = midnight.getTime() / 1000 - daysAgo * 86400;
      for (const k of DEMO.kids) {
        let battery = 100;
        for (const [startH, fwd] of [[7.6 + Math.random() * 0.2, true], [15.2 + Math.random() * 0.5, false]]) {
          const t0 = day + startH * 3600, dur = routeLen(k.route) / (k.speed * (0.85 + Math.random() * 0.25));
          for (let dt = -120; dt < dur + 240; dt += TRACKER_PROFILES[k.profile].minIntervalSecs) {
            const f = Math.min(1, Math.max(0, dt / dur));
            const p = await this.pos(k.num, along(k.route, fwd ? f : 1 - f), t0 + dt);
            if (p) tr.onPacket(p, { quiet: true });
          }
          battery -= 9;
          tr.onPacket(await this.tel(k.num, battery, t0 + dur + 150), { quiet: true });
        }
      }
    }
  }

  /** One tracker's day in short: a few minutes at each end (real ones stay for hours), and the way between. It sends
   * when a real one with the same settings would (TRACKER_PROFILES): after moving far enough, but not too often, and
   * rarely when still. On about every other trip it goes quiet for a while: behind a hill, or no GPS signal. */
  async kidLoop(k) {
    const cfg = TRACKER_PROFILES[k.profile], L = routeLen(k.route), stay = k.stay ?? [150, 180];
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    let battery = 86, lastTel = Date.now(), sentAt = Date.now(), sentLl = k.route[0], first = true;
    const tick = async (ll, motion, quiet) => {
      const now = Date.now(), since = (now - sentAt) / 1000;
      (this.lastAt ??= new Map()).set(k.num, { ll, quiet });
      if (since >= cfg.intervalSecs || (since >= cfg.minIntervalSecs && H(sentLl[0], sentLl[1], ll[0], ll[1]) >= cfg.minDistance)) {
        sentAt = now; sentLl = ll;                       // the tracker doesn't know whether anyone heard it
        if (!quiet) this.emitIf(await this.pos(k.num, ll, now / 1000, motion));
      }
      if (now - lastTel > 15 * 60000) {
        lastTel = now;
        if (!quiet) this.emitIf(await this.tel(k.num, battery, now / 1000));
      }
      await wait(2000);
    };
    (this.lastAt ??= new Map()).set(k.num, { ll: k.route[0], quiet: false });
    await wait(k.delay * 1000);
    while (!this.stopped) {
      const there = k.route[k.route.length - 1], back = [...k.route].reverse();
      for (const [route, from, secs] of [[k.route, k.route[0], first ? 20 : stay[0]], [back, there, stay[1]]]) {
        for (const end = Date.now() + secs * 1000; Date.now() < end && !this.stopped;) await tick(from, { speed: 0 }, false);
        if (!L) continue;
        const dur = L / (k.speed * this.speedup) * 1000, start = Date.now();
        const hush = (first && k.quietFirst) || Math.random() < 0.5 ? (0.15 + Math.random() * 0.25) * dur : Infinity;
        const hushEnd = hush + Math.min(0.5 * dur, (6 + Math.random() * 5) * 60000);
        first = false;
        for (let at = 0; at < dur && !this.stopped; at = Date.now() - start) {
          battery = Math.max(8, battery - 0.016);
          const a = along(route, Math.max(0, at / dur - 5 / L)), b = along(route, Math.min(1, at / dur + 5 / L));
          const heading = (bearing(...a, ...b) + 5 * gauss() + 360) % 360;
          await tick(along(route, at / dur), { speed: k.speed * this.speedup * (0.95 + Math.random() * 0.15), heading }, at >= hush && at < hushEnd);
        }
      }
    }
  }
  async requestPosition(to) {
    // answers after a few seconds from where it is, unless it is out of reach
    const num = parseInt(to.slice(1), 16), at = this.lastAt?.get(num);
    if (at && !at.quiet) setTimeout(async () => this.emitIf(await this.pos(num, at.ll, Date.now() / 1000)), 2000 + Math.random() * 3000);
  }
  stop() { this.stopped = true; (this.timers || []).forEach(clearInterval); this.setStatus("idle"); }
}

export { MqttConn, BleConn, SerialConn, HttpConn, DemoConn, DEMO };
