// @ts-nocheck
/* Getting back into a family from its home gateway: the gateway holds the family key, the server's address and the
 * family's login. Reads them from a connected radio (see DirectConn), so nothing is asked of the server. */
import * as M from "./protocol.js";

const MQTT = 1, LORA = 6, ROLE_TRACKER = 5;

/** The family a connected gateway belongs to. Throws with a text for the user if the radio isn't a Lykta gateway. */
export function familyFromRadio(conn, nodes = []) {
  const { F } = M;
  const primary = conn.channelsSeen.filter((c) => c.index === 0).at(-1);
  const settings = primary?.settings && M.pbDecode(primary.settings);
  const psk = settings && F.bytes(settings, 2);
  if (!psk || psk.length < 16) throw new Error("This radio has no family key. Is it the right one?");
  const mq = conn.moduleConfig[MQTT] && M.pbDecode(conn.moduleConfig[MQTT]);
  const topic = mq && F.str(mq, 8), address = mq && F.str(mq, 2), username = mq && F.str(mq, 3), password = mq && F.str(mq, 4);
  if (!F.bool(mq || {}, 1) || !topic || !address)
    throw new Error("This radio has the family key, but it isn't a gateway. Connect your home gateway instead.");
  const lora = conn.config[LORA] ? M.pbDecode(conn.config[LORA]) : {};
  const own = conn.myNum != null ? M.nodeId(conn.myNum) : null;
  // Trackers the gateway remembers. Neighbours' trackers are on another channel (index 1 and up).
  const trackers = nodes.filter((n) => n.from !== own && n.channel === 0 && n.data.role === ROLE_TRACKER && n.data.long_name)
    .map((n) => ({ id: n.from, long_name: n.data.long_name, short_name: n.data.short_name }));
  return {
    topic, username: username || "", password: password || "", gateway: { address, tls: !!F.bool(mq, 7) },
    channel: M.makeChannel(primary.name, psk), trackers,
    family: { region: F.u32(lora, 7) || 0, preset: F.u32(lora, 2) || 0, channelNum: F.u32(lora, 11) || 0 },
  };
}

/** Reads the family from a connection that hasn't been started yet, and closes it again. */
export async function readFamily(conn) {
  const nodes = [];
  conn.addEventListener("packet", (e) => e.detail.type === "nodeinfo" && nodes.push(e.detail));
  try {
    await conn.start();
    await conn.ready();
    return familyFromRadio(conn, nodes);
  } finally {
    await conn.stop();
  }
}

/** The address browsers use for the server a gateway sends to. `site` is this site's own: its gateway address and broker. */
export function browserBroker(gateway, site) {
  const host = gateway.address.replace(/:\d+$/, "");
  if (!gateway.tls || gateway.address === site.gateway || host === site.host) return site.broker;
  return `wss://${host}/mqtt`; // the family lives on one of the extra brokers
}
