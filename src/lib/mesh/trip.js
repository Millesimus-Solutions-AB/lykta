// @ts-nocheck
/* Trips: for a day out, families share one tracker each with the teachers (docs/design/trips.md).
 *
 * A trip is a group (group.js) plus one random key per child. That key is put in a second channel on the tracker, which
 * then sends its positions there instead of on the family's channel. Only the child's family and the teachers get it: the
 * family sends it sealed to the trip's public key, whose private half is in the link for the teachers.
 *
 *   <trip>/r/<member>  retained. As in a group: the node numbers to pass on (only the shared ones)
 *   <trip>/p           a packet passed on, as in a group
 *   <trip>/s/<member>  retained. The family's shares { at, o: proof, shares: [{ n: node number, name, k: trip key }] }, sealed to
 *                      the teachers and then with the group's key
 * Everyone with a link can send on all of these. So <member> is a hash of a proof that only that family and the teachers know:
 * others can add a made-up child under a name of their own, but not speak for a family.
 *   <trip>/x           retained, once a teacher has ended the trip early: a code only a teacher can know */
import * as M from "./protocol.js";
import { GroupConn, hkdf, hex, fromFuture, parseGroupLink } from "./group.js";

export const TRIP_CHANNEL_NAME = "Trip";
export const MAX_DAYS = 7;
const MAX_SHARES = 10, FRESH_S = 600;
const enc = new TextEncoder(), dec = new TextDecoder();
const ECDH = { name: "ECDH", namedCurve: "P-256" };
const url64 = (u8) => M.b64encode(u8, true);
const bytesOf = (s, n) => { const b = M.b64decode(s); if (b.length !== n) throw new Error("length"); return b; };
const sha256 = async (b) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));

// ---- the links: a group's { b t u p k }, n name, s start, e end (s), r radio settings, pk public key, h end code's hash.
// Only the one for teachers has sk, the private key.
export const tripLink = (origin, l) => `${origin}#trip=${url64(enc.encode(JSON.stringify(l)))}`;
/** What families get: everything but the private key. */
export const forParents = (l) => { const { sk, ...rest } = l; return rest; };

/** Read a trip link (or an already parsed one). Returns null if it isn't a valid one. */
export function parseTripLink(x) {
  try {
    if (typeof x === "string") x = JSON.parse(dec.decode(M.b64decode(/[#&]trip=([A-Za-z0-9_-]+)/.exec(x)[1])));
    const g = parseGroupLink(x), { n, s, e, r, pk, h, sk } = x;
    if (!g || typeof n !== "string" || !n.trim() || n.length > 60) return null;
    if (![s, e].every(Number.isFinite) || e <= s || e - s > (MAX_DAYS + 1) * 86400) return null;
    if (!r || ![r.region, r.preset, r.slot].every(Number.isInteger)) return null;
    if (bytesOf(pk, 65)[0] !== 4) return null;
    bytesOf(h, 32);
    if (sk != null) bytesOf(sk, 32);
    return { ...g, n, s, e, r: { region: r.region, preset: r.preset, slot: r.slot }, pk, h, ...(sk != null ? { sk } : {}) };
  } catch { return null; }
}

/** A new trip on a group account (registerGroup). Returns the teachers' link. */
export async function newTrip(group, { n, s, e, r }) {
  const pair = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
  const pk = url64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const sk = (await crypto.subtle.exportKey("jwk", pair.privateKey)).d;
  return { ...group, n, s, e, r, pk, h: url64(await sha256(await endCode(sk))), sk };
}
/** The code that ends a trip. Its hash is in every link, so families know that a teacher sent it. */
export const endCode = (sk) => hkdf(M.b64decode(sk), "end", 256, "lykta-trip-v1");

const privateKey = (l) => {
  const p = M.b64decode(l.pk);
  return crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: url64(p.slice(1, 33)), y: url64(p.slice(33)), d: l.sk }, ECDH, false, ["deriveBits"]);
};
async function shareKey(priv, pubRaw, epk, l) {
  const pub = await crypto.subtle.importKey("raw", pubRaw, ECDH, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: pub }, priv, 256));
  const raw = await hkdf(secret, `share ${l.t} ${url64(epk)} ${l.pk}`, 256, "lykta-trip-v1");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
const memberOf = async (proof) => hex(await sha256(proof)).slice(0, 24);
/** Our name in a trip ({ id, o }), the same on all the family's devices. o goes in the shares, for the teachers only. */
export async function tripMember(familyPsk, topic) {
  const proof = await hkdf(familyPsk, `member ${topic}`, 256, "lykta-trip-v1");
  return { id: await memberOf(proof), o: M.b64encode(proof) };
}
/** [version 1][one-time public key 65][iv 12][AES-GCM], bound to the member it is from. */
export async function sealShares(l, member, body) {
  const pair = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
  const epk = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await shareKey(pair.privateKey, M.b64decode(l.pk), epk, l);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(`s/${member}`) }, key, enc.encode(JSON.stringify(body))));
  const out = new Uint8Array(78 + ct.length);
  out[0] = 1; out.set(epk, 1); out.set(iv, 66); out.set(ct, 78);
  return out;
}
/** Only with the teachers' link. Null if it can't be opened or doesn't make sense. */
export async function openShares(l, member, b) {
  try {
    if (b[0] !== 1) return null;
    const epk = b.slice(1, 66), key = await shareKey(await privateKey(l), epk, epk, l);
    const s = JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(66, 78), additionalData: enc.encode(`s/${member}`) }, key, b.slice(78))));
    if (typeof s.at !== "number" || !Array.isArray(s.shares) || fromFuture(s.at)) return null;
    if ((await memberOf(bytesOf(s.o, 32))) !== member) return null; // somebody else, in that family's name
    const shares = s.shares.filter((x) => {
      try { return Number.isInteger(x.n) && x.n > 0 && x.n < 0xffffffff && typeof x.name === "string" && bytesOf(x.k, 32); } catch { return false; }
    }).slice(0, MAX_SHARES).map(({ n, name, k }) => ({ n, name: name.trim().slice(0, 30) || M.nodeId(n), k }));
    return { at: s.at, shares };
  } catch { return null; }
}

/** Connection to a trip. Events: as GroupConn, "shares" { member, at, shares } (teachers) and "ended". */
export class TripConn extends GroupConn {
  first = []; // node numbers to pass on whatever the lists say: everyone in the trip can empty or fill those
  wanted(ours) {
    const own = new Set(ours);
    return [...new Set([...this.first, ...super.wanted(ours)])].filter((n) => !own.has(n));
  }
  subs() { return ["r/+", "p", "s/+", "x"]; }
  async receive(sub, bytes) {
    if (sub === "x") {
      const code = await this.sealer.open(sub, bytes);
      if (code && url64(await sha256(code)) === this.link.h) this.dispatchEvent(new CustomEvent("ended"));
    } else if (sub.startsWith("s/")) {
      if (!this.link.sk) return;
      const inner = await this.sealer.open(sub, bytes), member = sub.slice(2);
      const s = inner && (await openShares(this.link, member, inner));
      if (s) this.dispatchEvent(new CustomEvent("shares", { detail: { member, ...s } }));
    } else await super.receive(sub, bytes);
  }
  /** member: from tripMember. */
  async publishShares({ id, o }, shares) {
    await this.keep(`s/${id}`, await sealShares(this.link, id, { at: Date.now(), o, shares }));
  }
  async publishEnd(code) { await this.keep("x", code); }
}

const senderOf = (envelope) => { try { return M.F.u32(M.F.msg(M.pbDecode(envelope), 1), 1) >>> 0; } catch { return 0; } };
const cipherOf = (envelope) => hex(M.F.bytes(M.F.msg(M.pbDecode(envelope), 1), 5) ?? new Uint8Array());
const channelOf = (k) => M.makeChannel(TRIP_CHANNEL_NAME, M.b64decode(k));

/** Positions in a packet from a trip's (or group's) gateway, for those of the shares ({ n, k, … }) whose tracker and key it
 * is. Others can record packets and send them again later: the time inside the encrypted part decides.
 * The encryption hides but doesn't protect: whoever knows about what a packet says can change it without the key, also its
 * time. But only by using the same packet number again, so isNew(share, number, encrypted bytes) must refuse those. */
export async function readTripPacket(envelope, shares, now = Date.now() / 1000, isNew = () => true) {
  const from = senderOf(envelope), out = [];
  for (const share of shares.filter((s) => s.n === from)) {
    const pkt = await M.decodeEnvelope(envelope, [channelOf(share.k)]);
    if (!pkt || pkt.num !== from || !isNew(share, pkt.id, cipherOf(envelope))) continue;
    if (pkt.type !== "position" || !pkt.sent || Math.abs(now - pkt.sent) > FRESH_S) continue;
    out.push({ share, pkt: { ...pkt, t: Math.min(pkt.sent, now), gateway: undefined, viaGroup: true } });
  }
  return out;
}
