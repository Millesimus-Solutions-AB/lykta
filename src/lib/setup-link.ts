/* The part of a setup link after "#setup=": base64url of the bytes below. Links from before this were JSON, which is still
 * read, and still written when places come along (a family's own way back in).
 *
 *   1                      version (JSON starts with "{")
 *   flags                  see below
 *   [broker]               text, unless it is the server the link itself leads to
 *   [prefix], name         the topic in two parts: msh/fam/ is left out
 *   [username]             text, unless it is the same as the topic's name
 *   password               18 raw bytes as Lykta's servers make them, or text
 *   [region, preset, channel number (2 bytes)]
 *   channels               name (text), key (length, bytes), until the end
 *
 * Text is its length in one byte, then UTF-8. */
import { b64decode, b64encode } from './mesh/protocol.js';

export type LinkData = {
	/** null: the server the link leads to */
	b: string | null; t: string; u?: string; p?: string;
	ch: { n: string; k: string }[];
	z?: any[]; f?: { region: number; preset: number; channelNum: number };
};
const BROKER = 1, PREFIX = 2, USER = 4, TEXT_PASSWORD = 8, RADIO = 16;
const USUAL = 'msh/fam/';
const enc = new TextEncoder(), dec = new TextDecoder('utf-8', { fatal: true });

export function packLink(d: LinkData): string {
	const out: number[] = [];
	const bytes = (b: Uint8Array) => { if (b.length > 255) throw new Error('too long'); out.push(b.length, ...b); };
	const text = (s: string) => bytes(enc.encode(s));
	const cut = d.t.lastIndexOf('/') + 1, prefix = d.t.slice(0, cut), name = d.t.slice(cut);
	const raw = /^[\w-]{24}$/.test(d.p ?? '') ? b64decode(d.p!) as Uint8Array : null;
	const flags = (d.b != null ? BROKER : 0) | (prefix !== USUAL ? PREFIX : 0) | ((d.u ?? '') !== name ? USER : 0) | (raw ? 0 : TEXT_PASSWORD) | (d.f ? RADIO : 0);
	out.push(1, flags);
	if (flags & BROKER) text(d.b!);
	if (flags & PREFIX) text(prefix);
	text(name);
	if (flags & USER) text(d.u ?? '');
	if (raw) out.push(...raw);
	else text(d.p ?? '');
	if (d.f) out.push(d.f.region & 255, d.f.preset & 255, (d.f.channelNum >> 8) & 255, d.f.channelNum & 255);
	for (const c of d.ch) { text(c.n); bytes(b64decode(c.k) as Uint8Array); }
	return b64encode(Uint8Array.from(out), true);
}

/** Throws if it is damaged, for example cut off. What it says still has to be checked: links come from outside. */
export function unpackLink(s: string): LinkData {
	const b = b64decode(s) as Uint8Array;
	if (b[0] !== 1) return JSON.parse(new TextDecoder().decode(b));
	let i = 2;
	const take = (n: number) => { if (i + n > b.length) throw new Error('cut off'); return b.subarray(i, (i += n)); };
	const text = () => dec.decode(take(take(1)[0]));
	const flags = b[1];
	const broker = flags & BROKER ? text() : null;
	const prefix = flags & PREFIX ? text() : USUAL, name = text();
	const u = flags & USER ? text() : name;
	const p = flags & TEXT_PASSWORD ? text() : (b64encode(take(18), true) as string);
	const r = flags & RADIO ? take(4) : null;
	const ch: LinkData['ch'] = [];
	while (i < b.length) ch.push({ n: text(), k: b64encode(take(take(1)[0]), true) as string });
	return { b: broker, t: prefix + name, u: u || undefined, p: p || undefined, ch, ...(r && { f: { region: r[0], preset: r[1], channelNum: (r[2] << 8) | r[3] } }) };
}
