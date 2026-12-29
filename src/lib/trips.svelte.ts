/* Trips (mesh/trip.js, docs/design/trips.md): a family shares a tracker with the teachers for a day, and teachers follow the
 * shared children.
 *
 * What a family shares is kept with its settings and synced to its devices (Tracker.shares). What teachers receive is kept
 * apart, on this device only: other people's children never end up in the family's own trackers, history or sync, and are
 * deleted here when the trip ends. */
import { TripConn, endCode, forParents, newTrip, parseTripLink, readTripPacket, tripMember } from './mesh/trip.js';
import { PALETTE } from './mesh/tracker.js';
import * as M from './mesh/protocol.js';
import { t } from './i18n.svelte.js';
import { knownBroker, reachableBroker } from './site.svelte.js';
import { toast } from 'svelte-sonner';
import type { GroupLink } from './state.svelte.js';

/** sk: only in the teachers' link. */
export type TripLink = GroupLink & { n: string; s: number; e: number; r: { region: number; preset: number; slot: number }; pk: string; h: string; sk?: string };
/** A tracker of ours that is shared. state: 'start' = being changed, or that was interrupted; 'on' = it sends to the trip. */
export type Share = { id: string; link: TripLink; node: string; name: string; key: string; state: 'start' | 'on'; prev: string | null; ended?: boolean; u: number };
type Received = { at: number; shares: { n: number; name: string; k: string }[] };
/** A trip this device follows as a teacher. code: it was ended early; the rest has then been deleted.
 * heard: per child, the numbers of the packets that have come. forged: children somebody has sent changed packets about.
 * crowded: so many shares came in that some had to go. */
export type StaffTrip = { heard?: Record<string, number[]>; forged?: string[]; crowded?: boolean; link: TripLink; made?: boolean; code?: string; received: Record<string, Received>; approved: string[]; hidden: string[]; pos: Record<string, any> };

const GATEWAY = 'gateway'; // the id in Tracker.shares for "our gateway comes along on this trip"
const STORE = 'staff-trips';
const MAX_FAMILIES = 200, MAX_HEARD = 2000; // every 5 minutes for a week
const now = () => Date.now() / 1000;
const read = (key: string, d: any) => { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? d; } catch { return d; } };
const over = (l: { e: number }) => now() >= l.e;

/** At start, also when no family is open: delete what teachers have about trips that are over. */
export function forgetEndedTrips() {
	for (const k of Object.keys(localStorage)) {
		if (!k.endsWith(`:${STORE}`)) continue;
		const all = read(k, []), left = all.filter((x: StaffTrip) => x?.link && !over(x.link));
		if (left.length === 0) localStorage.removeItem(k);
		else if (left.length !== all.length) localStorage.setItem(k, JSON.stringify(left));
	}
}

export class Trips {
	constructor(private app: any) {}

	/** Our trackers that are shared now, until they have been changed back. */
	shares = $state.raw<Share[]>([]);
	/** The trips this device follows as a teacher. */
	staff = $state.raw<StaffTrip[]>([]);
	/** The trip our gateway helps, if it was brought along. */
	gateway = $state.raw<TripLink | null>(null);
	/** Connection per trip (by topic). */
	status = $state.raw<Record<string, string>>({});
	/** The dialog: a link that was opened, or a tracker to change back. */
	dialog = $state.raw<{ link: TripLink } | { back: Share } | null>(null);

	private conns = new Map<string, any>();
	private tr: any = null;
	private saveT: any;
	private settingsT: any;

	private get psk(): Uint8Array | null { return this.app.familyPsk(); }
	private get rec(): Record<string, any> { return this.tr?.shares ?? {}; }

	// ---- life cycle, with the family's connection
	start(tr: any) {
		this.tr = tr;
		if (!this.psk) return;
		this.staff = read(tr.key(STORE), []);
		tr.addEventListener('shares', () => this.tr === tr && this.changed());
		addEventListener('storage', this.otherWindow);
		this.changed();
		this.tick();
	}
	stop() {
		if (this.saveT) this.save();
		clearTimeout(this.settingsT);
		removeEventListener('storage', this.otherWindow);
		for (const c of this.conns.values()) c.stop();
		this.conns.clear();
		this.tr = null;
		this.shares = [];
		this.staff = [];
		this.gateway = null;
		this.status = {};
	}
	private otherWindow = (e: StorageEvent) => {
		if (!this.tr || e.key !== this.tr.key(STORE)) return;
		this.staff = read(e.key!, []);
		this.connect();
	};

	/** Every half minute: trips end by the clock. */
	tick() {
		if (!this.tr) return;
		const left = this.staff.filter((x) => !over(x.link));
		if (left.length !== this.staff.length) {
			this.staff = left;
			this.save();
		}
		if (this.gateway && over(this.gateway)) this.tr.setShare(GATEWAY, null);
		const key = this.tr.key('trips-reminded'), told: string[] = read(key, []);
		for (const s of this.shares) {
			if (!this.isOver(s) || told.includes(s.id)) continue;
			told.push(s.id);
			localStorage.setItem(key, JSON.stringify(told));
			this.tr.event(s.node, 'trip', "{trip} is over. Change {name}'s tracker back to stop sharing it.", { trip: s.link.n, name: this.tr.name(this.tr.node(s.node)) });
		}
		this.connect();
	}
	isOver(s: Share) {
		return !!s.ended || over(s.link);
	}

	/** What we share was changed here or on another of the family's devices. */
	private changed() {
		const all = Object.entries(this.rec);
		this.shares = all.filter(([id, s]) => id !== GATEWAY && !s.gone).map(([id, s]) => ({ ...s, id }));
		const g = this.rec[GATEWAY];
		this.gateway = g && !g.gone && !over(g.link) ? g.link : null;
		this.connect();
		for (const c of this.conns.values()) void this.publish(c);
		this.gatewaySettings();
	}

	// ---- connections: one per trip we have something to do with
	private connect() {
		const want = new Map<string, TripLink>();
		for (const s of Object.values(this.rec)) {
			// Changed back: until the end, the teachers are told that it is no longer shared.
			if (s.link && (!s.gone || !over(s.link))) want.set(s.link.t, s.link);
		}
		for (const x of this.staff) want.set(x.link.t, x.link);
		for (const [topic, c] of this.conns) {
			if (want.has(topic) && want.get(topic)!.sk === c.link.sk) continue;
			c.stop();
			this.conns.delete(topic);
		}
		for (const [topic, link] of want) if (!this.conns.has(topic)) void this.open(topic, link);
		const status: Record<string, string> = {};
		for (const [topic, c] of this.conns) status[topic] = c.status;
		this.status = status;
	}
	private async open(topic: string, link: TripLink) {
		const tr = this.tr, saved = read(tr.key('trip-rosters'), {});
		const c = new TripConn({ ...link, b: reachableBroker(link.b) }, saved[topic] ?? []) as any;
		this.conns.set(topic, c);
		const mine = () => this.conns.get(topic) === c;
		c.addEventListener('status', () => {
			if (!mine()) return;
			this.status = { ...this.status, [topic]: c.status };
			c.said = ''; // the broker keeps things in memory only: send ours again after every reconnect
			if (c.status === 'connected') {
				void this.publish(c);
				this.gatewaySettings();
			}
		});
		c.addEventListener('rosters', () => mine() && this.gatewaySettings());
		c.addEventListener('shares', (e: any) => mine() && this.receive(topic, e.detail));
		c.addEventListener('ended', () => mine() && this.ended(topic));
		c.addEventListener('raw', (e: any) => mine() && void this.packet(topic, e.detail));
		await c.start();
	}

	/** Our part of a trip: which trackers to pass on, and the teachers' keys to them. */
	private async publish(c: any) {
		const psk = this.psk, topic = c.link.t;
		if (!psk || c.status !== 'connected') return;
		const x = this.staff.find((s) => s.link.t === topic);
		if (x?.code) await c.publishEnd(M.b64decode(x.code));
		const ours = Object.entries(this.rec).filter(([id, s]) => id !== GATEWAY && s.link?.t === topic).map(([, s]) => s);
		if (!ours.length && !x?.made) return;
		const active = ours.filter((s) => !s.gone);
		const nodes = active.map((s) => parseInt(s.node.slice(1), 16));
		const shares = active.filter((s) => s.state === 'on').map((s) => ({ n: parseInt(s.node.slice(1), 16), name: s.name, k: s.key }));
		const say = JSON.stringify([nodes, shares]);
		if (c.said === say) return;
		c.said = say;
		const member = await tripMember(psk, topic);
		await c.publishRoster(member.id, nodes); // from the teacher who made it too: the server removes accounts that are never used
		if (ours.length) await c.publishShares(member, shares);
	}

	// ---- packets
	private async packet(topic: string, raw: Uint8Array) {
		if (await this.app.fromGroup(raw)) return; // one of our own trackers
		const x = this.staff.find((s) => s.link.t === topic);
		if (!x || x.code) return;
		for (const { share, pkt } of (await (readTripPacket as any)(raw, this.all(x), now(), (s: any, id: number, cipher: string) => this.isNew(topic, s.id, id, cipher))) as any[]) {
			if (now() < x.link.s) return; // shared the evening before: where they live is not the teachers' business
			const d = pkt.data, time = Math.round(pkt.t);
			const y = this.staff.find((s) => s.link.t === topic); // as it is now: it may have ended meanwhile
			if (!y || y.code) return;
			if (d.lat == null || (d.lat === 0 && d.lon === 0) || time <= (y.pos[share.id]?.pos_time ?? 0)) continue;
			this.update(topic, { pos: { ...y.pos, [share.id]: { lat: d.lat, lon: d.lon, pos_time: time, speed: d.speed ?? null, heading: d.heading ?? null } } });
			if (this.app.followId === share.id) this.app.focus(d.lat, d.lon);
		}
	}
	private ciphers = new Map<string, string>();
	/** False if this packet number was used before. If it was for something else, somebody is changing packets on the way. */
	private isNew(topic: string, kid: string, id: number, cipher: string): boolean {
		const x = this.staff.find((s) => s.link.t === topic);
		if (!x) return false;
		const key = `${kid}:${id}`, before = this.ciphers.get(key), heard = x.heard?.[kid] ?? [];
		if (before && before !== cipher && !x.forged?.includes(kid)) this.update(topic, { forged: [...(x.forged ?? []), kid] });
		if (before || heard.includes(id)) return false;
		this.ciphers.set(key, cipher);
		if (this.ciphers.size > 5000) this.ciphers.delete(this.ciphers.keys().next().value!);
		this.update(topic, { heard: { ...x.heard, [kid]: [...heard, id].slice(-MAX_HEARD) } });
		return true;
	}
	/** A packet from one of our shared trackers, read with its trip key. */
	async own(raw: Uint8Array): Promise<any> {
		const list = this.shares.map((s) => ({ n: parseInt(s.node.slice(1), 16), k: s.key }));
		return list.length ? ((await readTripPacket(raw, list)) as any[])[0]?.pkt ?? null : null;
	}

	// ---- the home gateway (it helps one group at a time)
	private gatewaySettings() {
		clearTimeout(this.settingsT);
		this.settingsT = setTimeout(() => {
			if (!this.tr) return;
			const rosters: Record<string, any> = {};
			for (const [topic, c] of this.conns) rosters[topic] = [...c.rosters];
			localStorage.setItem(this.tr.key('trip-rosters'), JSON.stringify(rosters));
			void this.app.sendGatewaySettings();
		}, 1500); // the lists arrive one by one
	}
	/** Whether anything about trips has ever been said to the gateway. */
	get any() { return Object.keys(this.rec).length > 0; }
	/** The trip our gateway should help: one it was brought along on, or (if the family isn't in a group) one we share a
	 * tracker with, since the gateway can't read that tracker itself but can pass it on through the trip. */
	forGateway(inGroup: boolean): any {
		const usable = (l: TripLink) => l.b === this.app.profile?.broker; // it is connected to our server only
		const link = this.gateway && usable(this.gateway) ? this.gateway : inGroup ? null : this.shares.find((s) => usable(s.link))?.link;
		const c = link ? this.conns.get(link.t) ?? null : null;
		const x = c && this.staff.find((s) => s.link.t === link!.t);
		if (x) c.first = [...new Set(this.all(x).filter((k) => x.approved.includes(k.id)).map((k) => k.n))];
		return c;
	}
	/** Node numbers of ours that our gateway can't read now. */
	get sharedNums() { return this.shares.map((s) => parseInt(s.node.slice(1), 16)); }
	bringGateway(link: TripLink, on: boolean) {
		this.tr.setShare(GATEWAY, on ? { link: forParents(link) } : null);
	}

	// ---- families
	shareOf(nodeId: string): Share | null {
		return this.shares.find((s) => s.node === nodeId) ?? null;
	}
	/** Before the tracker is touched, so that its new key can't get lost if something goes wrong halfway. */
	begin(link: TripLink, node: any, name: string, profile: string | null): Share {
		const id = `${link.t}|${node.id}`, old = this.shareOf(node.id);
		if (old && old.id === id) return old; // trying again: the tracker may have the key already
		this.tr.setShare(id, { link: forParents(link), node: node.id, name, key: M.b64encode(M.randomPsk()), state: 'start',
			prev: profile ? node.profile ?? 'battery' : null }); // what to go back to, if it is changed for the trip
		return this.shareOf(node.id)!;
	}
	/** The tracker has confirmed its new settings. */
	shared(s: Share, name: string, profile: string | null) {
		const { id, u, ...r } = this.shareOf(s.node) ?? s;
		this.tr.setShare(id, { ...r, name, state: 'on' });
		if (profile) this.tr.edit(s.node, { profile });
	}
	/** The tracker is the family's own again (or was never changed). */
	returned(s: Share, profile: string | null = null) {
		this.tr.setShare(s.id, { gone: true, link: s.link });
		if (profile) this.tr.edit(s.node, { profile });
		const key = this.tr.key('trips-reminded');
		localStorage.setItem(key, JSON.stringify(read(key, []).filter((x: string) => x !== s.id)));
	}
	/** Can the trip be reached, and is it still on? Asked before a tracker is changed, or it would go silent for everyone. */
	async check(link: TripLink): Promise<'ok' | 'ended' | 'unreachable'> {
		const c = new TripConn({ ...link, b: reachableBroker(link.b) }) as any;
		try {
			return await new Promise((done) => {
				setTimeout(() => done('unreachable'), 10_000);
				c.addEventListener('ended', () => done('ended'));
				c.addEventListener('status', () => {
					if (c.status === 'connected') setTimeout(() => done('ok'), 700); // kept messages come right after
					if (c.status === 'error') done('unreachable');
				});
				void c.start();
			});
		} finally {
			c.stop();
		}
	}

	// ---- teachers
	private kidId(member: string, s: { n: number; k: string }) {
		return `trip:${member}:${s.n}:${s.k.slice(0, 8)}`; // with another key it is a new one, to be approved again
	}
	/** A new object each time, or what is shown wouldn't follow. */
	private update(topic: string, patch: Partial<StaffTrip>) {
		this.staff = this.staff.map((x) => (x.link.t === topic ? { ...x, ...patch } : x));
		this.saveT ??= setTimeout(() => this.save(), 1000);
	}
	private save() {
		clearTimeout(this.saveT);
		this.saveT = null;
		if (!this.tr) return;
		if (this.staff.length) localStorage.setItem(this.tr.key(STORE), JSON.stringify(this.staff));
		else localStorage.removeItem(this.tr.key(STORE));
	}
	private receive(topic: string, { member, at, shares }: Received & { member: string }) {
		const x = this.staff.find((s) => s.link.t === topic);
		if (!x || x.code || (x.received[member]?.at ?? 0) >= at) return;
		const received = { ...x.received, [member]: { at, shares } };
		let crowded = x.crowded;
		if (Object.keys(received).length > MAX_FAMILIES) {
			// Whoever has the families' link can send any number of made-up ones. The oldest that nobody has said yes to makes room.
			const out = Object.keys(received).find((m) => m !== member && !received[m].shares.some((s) => x.approved.includes(this.kidId(m, s))));
			if (!out) return;
			delete received[out];
			crowded = true;
		}
		const ids = new Set(Object.entries(received).flatMap(([m, r]) => r.shares.map((s) => this.kidId(m, s))));
		const known = <T>(o: Record<string, T> = {}) => Object.fromEntries(Object.entries(o).filter(([id]) => ids.has(id)));
		this.update(topic, { received, crowded, pos: known(x.pos), heard: known(x.heard) });
		this.gatewaySettings();
	}
	private all(x: StaffTrip) {
		return Object.entries(x.received).flatMap(([member, r]) => r.shares.map((s) => ({ ...s, id: this.kidId(member, s) }))).filter((s) => !x.hidden.includes(s.id));
	}
	/** The children of a trip, shaped like the family's trackers so that the map can show them. New ones wait for a yes.
	 * clash: another family says that it is their tracker. twin: another child has the same name. */
	kids(x: StaffTrip): any[] {
		const all = this.all(x), nums = new Map<number, number>(), names = new Map<string, number>();
		const plain = (name: string) => name.normalize('NFKC').toLowerCase();
		for (const s of all) {
			nums.set(s.n, (nums.get(s.n) ?? 0) + 1);
			names.set(plain(s.name), (names.get(plain(s.name)) ?? 0) + 1);
		}
		return all.map((s) => {
			const id = s.id, p = x.pos[id];
			return { id, node: M.nodeId(s.n), clash: nums.get(s.n)! > 1, twin: names.get(plain(s.name))! > 1, forged: !!x.forged?.includes(id), name: s.name, alias: s.name, color: PALETTE[s.n % PALETTE.length], kind: 'person', tracked: true, profile: 'longlife',
				approved: x.approved.includes(id), last_heard: p?.pos_time, ...p };
		});
	}
	/** For the map: approved children with a position. */
	get onMap(): any[] {
		return this.staff.filter((x) => !x.code).flatMap((x) => this.kids(x)).filter((k) => k.approved && k.lat != null);
	}
	approve(x: StaffTrip, ids: string[]) {
		this.update(x.link.t, { approved: [...new Set([...x.approved, ...ids])] });
		this.gatewaySettings();
	}
	hide(x: StaffTrip, id: string) {
		const { [id]: _, ...pos } = x.pos;
		this.update(x.link.t, { hidden: [...x.hidden, id], pos });
	}
	private follow(link: TripLink, made: boolean) {
		if (this.staff.some((x) => x.link.t === link.t)) return;
		this.staff = [...this.staff, { link, made, received: {}, approved: [], hidden: [], pos: {} }];
		this.save();
		this.connect();
	}
	join(link: TripLink) {
		this.follow(link, false);
	}
	async create(group: GroupLink, about: { n: string; s: number; e: number; r: TripLink['r'] }) {
		const link = (await newTrip(group, about)) as TripLink;
		this.follow(link, true);
		if (this.app.lyktaGateway && !this.gateway) this.bringGateway(link, true);
	}
	/** End it for everyone before its time. Families are told to change their trackers back. */
	async end(x: StaffTrip) {
		const code = M.b64encode((await endCode(x.link.sk!)) as Uint8Array);
		if (this.gateway?.t === x.link.t) this.bringGateway(x.link, false);
		// Keys, names and positions go now. The code stays until the end, to tell families that open Lykta later.
		this.staff = this.staff.map((y) => (y.link.t === x.link.t ? { link: forParents(x.link) as TripLink, code, received: {}, approved: [], hidden: [], pos: {} } : y));
		this.save();
		this.connect();
	}
	private ended(topic: string) {
		for (const s of this.shares) {
			if (s.link.t !== topic || s.ended) continue;
			const { id, u, ...r } = s;
			this.tr.setShare(id, { ...r, ended: true });
		}
		const x = this.staff.find((s) => s.link.t === topic);
		if (x && !x.code) {
			toast(t('{trip} was ended by a teacher', { trip: x.link.n }));
			this.staff = this.staff.filter((y) => y !== x);
			this.save();
		}
		if (this.gateway?.t === topic) this.tr.setShare(GATEWAY, null);
		this.tick();
	}

	/** A trip link in the address bar or pasted. False: it isn't one. */
	openLink(text: string): boolean {
		const link = parseTripLink(text) as TripLink | null;
		if (link) this.dialog = { link: { ...link, b: knownBroker(link.b) } };
		return !!link;
	}
}
