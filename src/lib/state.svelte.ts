/* Global app state (Svelte 5 runes). Owns the tracker (local data) and the active connection. */
import { tick } from 'svelte';
import { toast } from 'svelte-sonner';
import { recordFirmware } from './firmware.svelte.js';
import { Tracker } from './mesh/tracker.js';
import { Sync } from './mesh/sync.js';
import { GroupConn, gatewaySealer, gatewaySettings, memberId, parseGatewayStatus, parseGroupLink, readGroupPacket } from './mesh/group.js';
import { Trips, forgetEndedTrips } from './trips.svelte.js';
import { CatchUp } from './mesh/catchup.js';
import { MqttConn, BleConn, SerialConn, HttpConn, DemoConn } from './mesh/connections.js';
import * as M from './mesh/protocol.js';
import { t } from './i18n.svelte.js';
import { eventText } from './format.js';
import { steadyTrail } from './mesh/trail.js';
import { packLink, unpackLink } from './setup-link.js';
import { DEFAULT_BROKER, brokerAt, brokerForLink, knownBroker, linkBase, reachableBroker } from './site.svelte.js';

export type Channel = { name: string; key: string | null; hash: number; isDefaultKey: boolean };
export type GroupLink = { b: string; t: string; u: string; p: string; k: string };
/** What a gateway with Lykta's firmware last said about itself. */
export type GatewayFirmware = { id: string; version: string; inGroup: boolean; passedOn: number; at: number };
export type Profile =
	| { kind: 'mqtt'; broker: string; topic: string; username?: string; password?: string; channels: Channel[] }
	| { kind: 'ble' | 'serial' | 'http'; url?: string }
	| { kind: 'demo' };

export { DEFAULT_BROKER };
export const TOPIC_PREFIX = (import.meta.env.PUBLIC_TOPIC_PREFIX as string) || 'msh/fam/';

const PROFILE_KEY = 'lykta:profile';
const FAMILIES_KEY = 'lykta:families'; // every family this device has the key to, the latest first

/** The families that can be opened again. The demo or a radio nearby takes PROFILE_KEY, and nobody else has the key. */
export function savedFamilies(): Profile[] {
	const read = (k: string) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
	const list: Profile[] = read(FAMILIES_KEY) ?? [], last = read(PROFILE_KEY);
	return last?.kind === 'mqtt' ? [last, ...list.filter((f) => profileId(f) !== profileId(last))] : list;
}
/** What a family is called here, and whom it tracks: channel names are often the same. */
export function familyInfo(p: any): { id: string; name: string; trackers: string[] } {
	const id = profileId(p);
	let nodes: any[] = [];
	try { nodes = JSON.parse(localStorage.getItem(`lykta:${id}:nodes`) || '[]'); } catch { /* only the name, then */ }
	return {
		id, name: p.family?.name ?? p.channels?.[0]?.name ?? p.topic,
		trackers: nodes.filter((n) => n.tracked && !n.is_gateway).map((n) => n.alias || n.long_name || n.id)
	};
}
/** Tabs in the simple view (Nodes and History are detailed-only). */
export const SIMPLE_TABS = ['activity', 'zones', 'settings'];

/** The link that sets up another device: channel key, server and login. The key stays in the part after #. With places it is
 * several times longer. Without them, a new device gets them from the family's sync. */
export function setupLink(p: { broker: string; topic: string; username?: string; password?: string; channels: any[]; region?: number; preset?: number; channelNum?: number; family?: any }, zones: any[] = []) {
	const base = linkBase(), broker = brokerForLink(p.broker), r = p.family ?? p;
	const s = {
		b: broker, t: p.topic, u: p.username, p: p.password,
		ch: p.channels.filter((c) => c.key).map((c) => ({ n: c.name, k: c.key })),
		...(r.region && { f: { region: r.region, preset: r.preset ?? 0, channelNum: r.channelNum ?? 0 } })
	};
	if (!zones.length) return `${base}#setup=${packLink({ ...s, b: broker === brokerAt(base) ? null : broker })}`;
	const z = zones.map(({ id, name, kind, lat, lon, radius, u }) => ({ id, name, kind, lat, lon, radius, u }));
	return `${base}#setup=${M.b64encode(new TextEncoder().encode(JSON.stringify({ ...s, z })), true)}`;
}
/** What to put after # to open a setup link found in a pasted text (a link, or a whole backup file). A short link doesn't name
 * its server when that is where it leads, so its address comes along. Null: no link in there. */
export function pastedSetup(text: string): string | null {
	const m = text.match(/(https?:\/\/[^\s#]+)?#(setup=[\w=-]+)/);
	return m && `${m[2]}${m[1] ? `&at=${encodeURIComponent(m[1])}` : ''}`;
}

function profileId(p: Profile) {
	if (p.kind === 'demo') return 'demo';
	if (p.kind === 'mqtt') return 'mqtt-' + p.topic.replace(/[^a-zA-Z0-9]+/g, '_');
	return 'radio';
}

const DAY = 86400;
type Setup = { p: Extract<Profile, { kind: 'mqtt' }>; zones: any[] };
/** What a setup link holds. Links come from outside, so nothing in one is trusted to be right. Throws if it can't be used. */
function parseSetup(b64: string, at?: string): Setup {
	const s = unpackLink(b64);
	const text = (x: unknown) => typeof x === 'string' && x.length > 0 && x.length < 300;
	const broker = knownBroker(s.b ?? (at && new URL(at).origin !== location.origin ? brokerAt(at) : DEFAULT_BROKER));
	if (!text(broker) || !/^wss?:\/\//.test(broker) || !text(s.t) || /[#+]/.test(s.t) || !Array.isArray(s.ch) || !s.ch.length) throw new Error('invalid');
	const zones = (Array.isArray(s.z) ? s.z : []).filter((z: any) =>
		z && typeof z.name === 'string' && Math.abs(z.lat) <= 90 && Math.abs(z.lon) <= 180 && (z.radius == null || (z.radius > 0 && z.radius < 100_000)));
	const small = (x: unknown) => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 65536;
	const f = s.f && small(s.f.region) && small(s.f.preset) && small(s.f.channelNum) ? { region: s.f.region, preset: s.f.preset, channelNum: s.f.channelNum } : null;
	return {
		p: { kind: 'mqtt', broker, topic: s.t, username: s.u, password: s.p, channels: s.ch.map((c: any) => M.makeChannel(c.n, M.b64decode(c.k))), ...(f && { family: f }) } as any,
		zones
	};
}

class AppState {
	profile = $state<Profile | null>(null);
	status = $state('idle');
	statusDetail = $state('');
	/** Why there is no connection, shown until it is back (the status itself keeps changing while Lykta tries again). */
	problem = $state('');
	nodes = $state.raw<any[]>([]);
	zones = $state.raw<any[]>([]);
	events = $state.raw<any[]>([]);
	now = $state(Date.now() / 1000);
	/** Since when this device has been trying to reach the server while someone could see it (s). */
	private downSince = $state(Date.now() / 1000);
	/** No contact for long enough to say so. A phone drops the link while Lykta is in the background, so every opening
	 * starts with a few seconds without one, and that shouldn't look like something is wrong. */
	lostContact = $derived(this.profile?.kind === 'mqtt' && this.status !== 'connected' && this.now - this.downSince >= 15);
	/** The status in words that stay the same while Lykta tries again and again. */
	shownStatus = $derived(
		this.profile?.kind !== 'mqtt' || this.status === 'connected' ? this.status : this.problem || this.lostContact ? 'not connected' : 'connecting'
	);
	followId = $state<string | null>(null);
	selectedId = $state<string | null>(null);
	addZoneMode = $state(false);
	pendingZoneKind = $state<string | null>(null);
	tab = $state('activity');
	/** Phones: how far the bottom sheet is pulled up (map, half or full screen). */
	sheet = $state<'peek' | 'half' | 'full'>('half');
	/** Detailed view: how many seconds back the lines on the map go. */
	trail = $state<'86400' | '3600' | '0'>('86400');
	/** Simple view: lines for the last 24 hours. Off until switched on, and remembered on this device. */
	trails = $state(typeof localStorage !== 'undefined' && localStorage.getItem('lykta:trails') === '1');
	async setTrails(on: boolean) {
		this.trails = on;
		try { localStorage.setItem('lykta:trails', on ? '1' : '0'); } catch {}
		if (!on) return;
		// Nothing is drawn for someone who hasn't moved: say so, or the button seems broken.
		const tr = this.tracker, now = Date.now() / 1000;
		const all = await Promise.all(this.tracked.map((n) => tr.track(n.id, now - DAY, now + 60)));
		if (this.tracker === tr && this.trails && !all.some((p: any[]) => steadyTrail(p, this.zones).length > 1)) toast(t('No movements in the last 24 hours'));
	}
	/** Debug setting (Settings → Debug, detailed view): the measured coverage map. Per device. */
	coverage = $state(typeof localStorage !== 'undefined' && localStorage.getItem('lykta:coverage') === '1');
	setCoverage(on: boolean) {
		this.coverage = on;
		try { localStorage.setItem('lykta:coverage', on ? '1' : '0'); } catch {}
	}
	/** Debug setting: buttons in the History tab for removing wrong positions and events. Per device. */
	fixHistory = $state(typeof localStorage !== 'undefined' && localStorage.getItem('lykta:fix-history') === '1');
	setFixHistory(on: boolean) {
		this.fixHistory = on;
		try { localStorage.setItem('lykta:fix-history', on ? '1' : '0'); } catch {}
	}
	warning = $state('');
	stats = $state({ received: 0, decoded: 0, foreign: 0, plaintext: 0 });
	notify = $state(typeof Notification !== 'undefined' && Notification.permission === 'granted' && !this.notifyOff());
	/** Turned off here, though the browser still allows it. */
	private notifyOff() {
		try { return localStorage.getItem('lykta:notify') === 'off'; } catch { return false; }
	}
	setNotify(on: boolean) {
		this.notify = on;
		try { on ? localStorage.removeItem('lykta:notify') : localStorage.setItem('lykta:notify', 'off'); } catch {}
	}
	/** keepView: the same period again, so the map stays where it is. */
	history = $state<{ nodeId: string; points: any[]; events: any[]; t0: number; t1: number; keepView?: boolean } | null>(null);
	historyIdx = $state(0);
	ready = $state(false);
	/** Simple: plain status, fewer tabs, no technical details. Detailed: everything. Per device. Simple by default;
	 * whoever sets up the family picks one at the end of the setup guide. */
	view = $state<'simple' | 'detailed'>(
		typeof localStorage !== 'undefined' && localStorage.getItem('lykta:view') === 'detailed' ? 'detailed' : 'simple'
	);
	/** Sync with the family's other devices (remote profiles only). */
	/** Learn usual trips from this device's history (destination and ETA guesses). Stays on this device. */
	learnTrips = $state(typeof localStorage === 'undefined' || localStorage.getItem('lykta:learn') !== 'off');
	syncEnabled = $state(typeof localStorage === 'undefined' || localStorage.getItem('lykta:sync') !== 'off');
	syncStatus = $state<{ peers: number; lastSync: number | null; received: { positions: number; events: number } } | null>(null);
	sync: any = null;
	/** Catch-up (mesh/catchup.js): the server keeps the family's encrypted packets in memory for a while. The family's choice. */
	private catchUp: any = null;
	catchUpOn = $state(false);
	/** When this device last fetched something it had missed, and how many positions. */
	catchUpLast = $state<{ at: number; n: number } | null>(null);
	/** Goes up when history was added other than by live packets, so trails are drawn again. */
	historyRev = $state(0);
	setCatchUp(on: boolean) {
		this.catchUp?.set(on);
	}

	tracker: any = null;
	conn: any = null;
	/** When the connection last came up (null while it is down). */
	listeningSince: number | null = null;
	/** The home gateway seems to be off or offline: nothing heard from any radio (see Tracker.watchGateway). */
	gatewayDown = $state<{ since: number } | null>(null);
	pointListeners = new Set<(nodeId: string, p: any) => void>();
	focusListeners = new Set<(lat: number, lon: number, zoom?: number) => void>();
	private timers: any[] = [];
	private raf = 0;

	get simple() {
		return this.view === 'simple';
	}
	/** Simple view: whether Settings also shows the less common settings. Not remembered. */
	moreSettings = $state(false);
	/** section: the id of the part to scroll to. */
	openSettings(section?: string) {
		if (this.sheet === 'peek') this.sheet = 'half';
		this.tab = 'settings';
		if (section) void tick().then(() => document.getElementById(section)?.scrollIntoView({ block: 'start' }));
	}

	/** The list of radios: its own tab in the detailed view, on top of the page in the simple one. */
	radiosOpen = $state(false);
	showRadios() {
		if (this.simple) this.radiosOpen = true;
		else this.tab = 'nodes';
	}

	setView(v: 'simple' | 'detailed') {
		this.view = v;
		localStorage.setItem('lykta:view', v);
		if (v === 'simple' && !SIMPLE_TABS.includes(this.tab)) this.tab = 'activity';
	}

	get tracked() {
		return this.nodes.filter((n) => n.tracked);
	}
	/** What the map shows: the family's own, and the children on a trip this device follows as a teacher. */
	get mapNodes(): any[] {
		const kids = this.trips.onMap;
		return kids.length ? [...this.nodes, ...kids] : this.nodes;
	}
	/** What the family calls a radio we are connected to. The radio itself only has a neutral name (see neutralName). */
	radioName(conn: any): string {
		const id = M.nodeId(conn.myNum), n = this.tracker?.node(id, false);
		return n?.alias || conn.owner?.long_name || id;
	}

	/** Goes by our own status, since a change in the connection's doesn't redraw anything. */
	get canPing() {
		return this.status === 'connected' && !!this.conn?.canPing;
	}

	/** "Where are you?" asked per tracker on this device: when, and when it was next heard from. */
	pings = $state.raw<Record<string, { at: number; answered?: number }>>({});
	/** Waiting up to 2 minutes; firmware answers the same asker at most every 3 minutes, so the button rests that long. */
	pingState(id: string): { state: 'waiting' | 'answered' | 'silent'; at: number; answered?: number; ready: boolean } | null {
		const p = this.pings[id];
		if (!p) return null;
		const ready = this.now - p.at >= 180;
		if (p.answered) return this.now - p.answered < 60 ? { state: 'answered', ...p, ready } : null;
		if (this.now - p.at < 120) return { state: 'waiting', ...p, ready };
		return this.now - p.at < 900 ? { state: 'silent', ...p, ready } : null;
	}
	async ping(id: string) {
		const prev = this.pingState(id);
		if (this.trips.shareOf(id)) return; // it doesn't answer with positions on the family's channel now
		if (!this.canPing || (prev && !prev.ready)) return;
		this.pings = { ...this.pings, [id]: { at: Date.now() / 1000 } };
		try {
			await this.conn.requestPosition(id);
		} catch (e) {
			console.error(e);
			const { [id]: _, ...rest } = this.pings;
			this.pings = rest;
			toast.error(t("Couldn't send the request"));
		}
	}

	/** Searches started on this device: it keeps asking those trackers for their position (other devices just follow). */
	searchingHere = $state.raw<Set<string>>(new Set());
	/** Lost pet, missing bike: follow it on the map and keep asking where it is (every 3 minutes, the most firmware
	 * answers). Making the tracker itself report faster is a separate step (the search profile, needs a radio). */
	startSearch(id: string) {
		const n = this.tracker?.node(id, false);
		if (!n) return;
		this.tracker.edit(id, { search: { since: Math.round(Date.now() / 1000), prev: n.profile && n.profile !== 'search' ? n.profile : n.search?.prev ?? null } });
		this.searchingHere = new Set([...this.searchingHere, id]);
		this.followId = id;
		void this.ping(id);
	}
	stopSearch(id: string) {
		this.tracker?.edit(id, { search: null });
		this.searchingHere = new Set([...this.searchingHere].filter((x) => x !== id));
	}
	private searchTick() {
		for (const id of this.searchingHere) {
			const n = this.tracker?.node(id, false);
			if (!n?.search) { this.searchingHere = new Set([...this.searchingHere].filter((x) => x !== id)); continue; }
			const p = this.pingState(id);
			if (this.canPing && (!p || p.ready)) void this.ping(id);
		}
	}

	get connLabel() {
		return t(this.conn?.label ?? '');
	}

	/** The group of families we share gateways with (mesh/group.js), and what has come in through it. */
	group = $state<{ link: GroupLink; status: string; detail: string; families: number; received: number; last: number | null } | null>(null);
	/** A group link that was just opened, waiting for a yes in the join dialog. */
	pendingGroup = $state<GroupLink | null>(null);
	private groupConn: any = null;
	/** Trackers shared with teachers for a trip, and trips followed as a teacher (trips.svelte.ts). */
	trips = new Trips(this);

	/** The family's private channel key: needed for sync and groups (as is a secure page, for the browser's crypto). */
	familyPsk(): Uint8Array | null {
		const p = this.profile;
		if (p?.kind !== 'mqtt' || typeof crypto?.subtle === 'undefined') return null;
		const ch = p.channels.find((c) => c.key && !c.isDefaultKey);
		const psk = ch ? M.b64decode(ch.key!) : null;
		return psk && psk.length >= 16 ? psk : null;
	}
	get canGroup() {
		return !!this.familyPsk();
	}

	/** Connect to the joined group, or drop the connection if the family has left (also from another device). */
	private async startGroup() {
		const link: GroupLink | null = this.tracker?.group?.link ?? null;
		const old = this.groupConn;
		if (old && link && old.link.t === link.t) return;
		const psk = this.familyPsk();
		this.groupConn = null;
		this.group = null;
		if (old) {
			// Left or switched: stop the others from passing on our trackers.
			if (psk) await Promise.race([old.publishRoster(await memberId(psk, old.link.t), []), new Promise((r) => setTimeout(r, 3000))]).catch(() => {});
			old.stop();
		}
		if (!link) void this.sendGatewaySettings();
		if (!link || !psk || this.groupConn) return;

		const tr = this.tracker;
		const saved = JSON.parse(localStorage.getItem(tr.key('group-rosters')) || 'null');
		const conn = new GroupConn({ ...link, b: reachableBroker(link.b) }, saved?.t === link.t ? saved.rosters : []) as any;
		this.groupConn = conn;
		const member = await memberId(psk, link.t);
		if (this.groupConn !== conn) return;
		const families = () => conn.current(member).length + 1;
		this.closeGroupCard();
		this.group = { link, status: 'connecting', detail: '', families: families(), received: 0, last: null };
		const update = (patch: object) => { if (this.groupConn === conn && this.group) this.group = { ...this.group, ...patch }; };
		let published = '';
		const roster = (evenIfEmpty: boolean) => {
			const nodes = [...tr.nodes.values()].filter((n: any) => n.tracked).map((n: any) => n.num).sort();
			// A device that has just been added doesn't know the trackers yet: don't replace the list with an empty one.
			if (conn.status !== 'connected' || (!nodes.length && !evenIfEmpty) || published === String(nodes)) return;
			published = String(nodes);
			void conn.publishRoster(member, nodes);
		};
		const onSettings = () => (this.groupConn === conn ? roster(true) : tr.removeEventListener('settings', onSettings));
		tr.addEventListener('settings', onSettings);
		tr.addEventListener('zones', () => this.groupConn === conn && roster(false)); // settings merged from another device
		conn.addEventListener('status', (e: any) => {
			update(e.detail);
			published = ''; // the broker keeps lists in memory only: send ours again after every reconnect
			roster(false);
			if (conn.status === 'connected') settings();
		});
		let settingsT: any;
		const settings = () => {
			clearTimeout(settingsT);
			settingsT = setTimeout(() => {
				if (this.groupConn !== conn || conn.status !== 'connected') return;
				localStorage.setItem(tr.key('group-rosters'), JSON.stringify({ t: link.t, rosters: [...conn.rosters] }));
				void this.sendGatewaySettings();
			}, 1500); // the lists arrive one by one
		};
		conn.addEventListener('rosters', () => {
			update({ families: families() });
			settings();
		});
		conn.addEventListener('raw', async (e: any) => {
			if (this.groupConn !== conn) return;
			const r = await this.fromGroup(e.detail);
			if (r?.fresh) update({ received: (this.group?.received ?? 0) + 1, last: r.pkt.t });
		});
		await conn.start();
	}
	/** A packet that came through a group or a trip. Null if it isn't from one of our trackers. fresh: not seen before. */
	async fromGroup(raw: Uint8Array): Promise<{ pkt: any; fresh: boolean } | null> {
		const tr = this.tracker, p = this.profile as any;
		if (!tr || p?.kind !== 'mqtt') return null;
		const pkt: any = (await readGroupPacket(raw, p.channels, (id: string) => !!tr.node(id, false)?.tracked)) ?? (await this.trips.own(raw));
		if (!pkt || this.tracker !== tr) return null;
		const fresh = !tr.seen.has(`${pkt.from}:${pkt.id}`); // or our own gateway or another one was first
		if (fresh) tr.onPacket(pkt);
		return { pkt, fresh };
	}
	/** Tell our gateway which group we're in and what to pass on. The broker keeps it for when the gateway reconnects. */
	async sendGatewaySettings() {
		const psk = this.familyPsk(), tr = this.tracker, conn = this.conn;
		if (!psk || !(tr?.group || this.trips.any) || conn?.status !== 'connected') return; // never been in a group: nothing to say
		const trip = this.trips.forGateway(!!tr.group?.link);
		const link = trip?.link ?? tr.group?.link ?? null, from = trip ?? this.groupConn;
		if (link && !from) return;
		// Our own trackers aren't passed on, except those shared with a trip: their positions can't be read with our key.
		const shared = this.trips.sharedNums;
		const ours = [...tr.nodes.values()].filter((n: any) => n.tracked).map((n: any) => n.num).filter((n: number) => !shared.includes(n));
		const body = await gatewaySettings(link, link ? [...new Set([...shared, ...from.wanted(ours)])] : []);
		conn.publish('lykta/gw', await (await gatewaySealer(psk, conn.cfg.topic)).seal('gw', body), { retain: true });
	}

	/** Our gateway's last word that it runs Lykta's firmware, which groups need. */
	private gatewayFw = $state<GatewayFirmware | null>(null);
	private async onGatewayStatus(bytes: Uint8Array, retained: boolean) {
		const psk = this.familyPsk(), tr = this.tracker;
		if (!psk || !tr) return;
		const s = parseGatewayStatus(await (await gatewaySealer(psk, this.conn.cfg.topic)).open('fw', bytes));
		if (!s || (retained && !s.at)) return;
		this.gatewayFw = { ...s, at: retained ? s.at : Date.now() / 1000 };
		const node = tr.node(s.id);
		if (!node.is_gateway) {
			node.is_gateway = true;
			tr.save();
			this.refresh();
		}
		localStorage.setItem(tr.key('gateway-fw'), JSON.stringify(this.gatewayFw));
	}
	/** The gateway if it runs Lykta's firmware. It reports every 30 min, so if it is heard from long after its last
	 * report, it has gone back to standard firmware. If it is just quiet, it is only switched off. */
	get lyktaGateway(): (GatewayFirmware & { online: boolean }) | null {
		const g = this.gatewayFw;
		if (!g) return null;
		const online = this.now - g.at < 45 * 60;
		const heard = this.nodes.find((n) => n.id === g.id)?.last_heard ?? 0;
		return online || heard < g.at + 45 * 60 ? { ...g, online } : null;
	}
	/** No gateway of our own has ever been heard: such a family can still be in a group, and lean on the others' gateways. */
	get noGateway() {
		return !this.gatewayFw && !this.nodes.some((n) => n.is_gateway);
	}
	/** Set when the family chose to start without a gateway, so the first steps point to a group instead. */
	choseNoGateway = $state(false);
	setChoseNoGateway() {
		localStorage.setItem(this.tracker.key('no-gateway'), '1');
		this.choseNoGateway = true;
	}
	/** Gateways pass packets on through their own server, so the group has to be on the same one. */
	get groupReachable() {
		return !this.group || this.group.link.b === (this.profile as any)?.broker;
	}

	joinGroup(link: GroupLink) {
		this.pendingGroup = null;
		this.tracker?.setGroup(link);
	}
	/** The front page's card about groups: gone for good on this device once closed, or once the family has been in a group. */
	groupCardDone = $state(true);
	closeGroupCard() {
		if (this.groupCardDone) return;
		localStorage.setItem(this.tracker.key('group-card'), '1');
		this.groupCardDone = true;
	}
	leaveGroup() {
		this.tracker?.setGroup(null);
	}
	private stopGroup() {
		this.groupConn?.stop();
		this.groupConn = null;
		this.group = null;
	}

	/** A group link in the address bar: take it out of there and ask before joining. */
	private readGroupHash() {
		if (!location.hash.includes('group=')) return;
		const link = parseGroupLink(location.hash);
		history.replaceState(null, '', location.pathname);
		if (link) this.pendingGroup = { ...link, b: knownBroker(link.b) };
		else toast.error(t("That isn't a valid group link"));
	}

	private readTripHash() {
		if (!location.hash.includes('trip=')) return;
		const text = location.hash;
		history.replaceState(null, '', location.pathname);
		if (!this.trips.openLink(text)) toast.error(t("That isn't a valid trip link"));
	}

	/** On page load: import a shared setup link, or resume the last remote/demo profile. */
	/** The families on this device, the open one first. Only that one is followed: the others give no alerts. */
	families = $state.raw<any[]>([]);
	async switchFamily(p: any) {
		toast.dismiss(); // messages about the other family's trackers
		this.alarms.clear();
		this.ready = false; // not the start page while it opens
		await this.reopen(p).finally(() => (this.ready = true));
	}
	/** Delete a family that isn't open from this device. */
	removeFamily(p: any) {
		this.forgetFamily(p);
		this.families = savedFamilies();
	}
	/** Add a family from a pasted setup link, or the whole text of a backup file. Returns whether there was a link in it. */
	addFamily(text: string) {
		const hash = pastedSetup(text);
		if (hash) location.hash = hash; // read like an opened link
		return !!hash;
	}

	/** A setup link for another family was opened on a device that already has one: waiting for a yes in SetupAdd. */
	pendingSetup = $state<Setup | null>(null);

	/** A setup link in the address bar: take it out of there and use it. Returns whether it was. */
	private async readSetupHash() {
		const m = location.hash.match(/setup=([^&]+)/), at = location.hash.match(/&at=([^&]+)/)?.[1] ?? '';
		if (!m) return false;
		history.replaceState(null, '', location.pathname);
		let s: Setup;
		try {
			s = parseSetup(m[1], decodeURIComponent(at));
		} catch {
			toast.error(t('That setup link is invalid'));
			return false;
		}
		const known = savedFamilies() as any[], keys = (p: any) => JSON.stringify(p.channels?.map((c: any) => c.key));
		// Ask first, also when a link would give a family another key: links come from outside.
		if (known.length && !known.some((f) => f.topic === s.p.topic && keys(f) === keys(s.p))) {
			this.pendingSetup = s;
			return false;
		}
		await this.useSetup(s);
		return true;
	}
	async useSetup(s: Setup) {
		this.pendingSetup = null;
		if (!localStorage.getItem('lykta:view')) this.setView('simple');
		const known = (savedFamilies() as any[]).find((f) => profileId(f) === profileId(s.p));
		toast.dismiss();
		this.alarms.clear();
		await this.connect({ ...(known?.family && { family: known.family }), ...s.p } as Profile, s.zones); // links don't hold the radio settings
		this.markLinkSaved(); // whoever opened a link has one
		toast.success(t('Setup imported'), { description: t('This device now follows {topic}', { topic: s.p.topic }) });
	}

	private listening = false;
	async boot() {
		document.addEventListener('visibilitychange', () => {
			if (!document.hidden) this.now = this.downSince = Date.now() / 1000; // the time in the background doesn't count
		});
		this.families = savedFamilies();
		forgetEndedTrips();
		this.readGroupHash();
		this.readTripHash();
		if (!this.listening) addEventListener('hashchange', () => { this.readGroupHash(); this.readTripHash(); void this.readSetupHash(); });
		this.listening = true;
		if (await this.readSetupHash()) {
			this.ready = true;
			return;
		}
		try {
			const saved = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
			if (saved?.kind === 'mqtt') saved.broker = knownBroker(saved.broker);
			if (saved && (saved.kind === 'mqtt' || saved.kind === 'demo')) await this.connect(saved);
			else if (saved) this.profile = null; // direct radios need a click (browser security)
		} catch (e) {
			console.error(e);
		}
		this.ready = true;
	}

	/** Back to a family that was left with "Disconnect". */
	reopen(p: Profile) {
		return this.connect({ ...p, broker: knownBroker((p as any).broker) } as Profile);
	}

	lastDirect(): Profile | null {
		try {
			const s = JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null');
			return s && ['ble', 'serial', 'http'].includes(s.kind) ? s : null;
		} catch {
			return null;
		}
	}

	async connect(p: Profile, importZones?: any[]) {
		await this.disconnect(false);
		const tr = new Tracker(profileId(p), { learn: this.learnTrips });
		await tr.init();
		if (importZones?.length) tr.importZones(importZones);
		this.tracker = tr;
		tr.addEventListener('node', (e: any) => {
			// Anything heard from a tracker after asking counts as its answer.
			const p = e.detail.heard && this.pings[e.detail.node.id];
			if (p && !p.answered) this.pings = { ...this.pings, [e.detail.node.id]: { ...p, answered: Date.now() / 1000 } };
			if (e.detail.point) for (const f of this.pointListeners) f(e.detail.node.id, e.detail.point);
			if (e.detail.point && this.followId === e.detail.node.id) this.focus(e.detail.node.lat, e.detail.node.lon);
			this.refresh();
		});
		tr.addEventListener('zones', () => this.refresh());
		tr.addEventListener('forgotten', () => void this.disconnect(false)); // in another window of this browser
		tr.addEventListener('group', () => void this.startGroup());
		tr.addEventListener('gateway-position', (e: any) => {
			if (tr.seedHome(t('Home'), e.detail.lat, e.detail.lon)) {
				this.focus(e.detail.lat, e.detail.lon, 15);
				toast.success(t('Home placed where the gateway is'), { description: t('Drag it on the map under Places if it is a bit off.') });
			}
		});
		tr.addEventListener('event', (e: any) => this.onEvent(e.detail.event, e.detail.alert));

		let conn: any;
		this.choseNoGateway = localStorage.getItem(tr.key('no-gateway')) === '1';
		this.groupCardDone = localStorage.getItem(tr.key('group-card')) === '1';
		this.linkSaved = localStorage.getItem(tr.key('link-saved')) === '1';
		this.linkLater = Number(localStorage.getItem(tr.key('link-later'))) || 0;
		if (p.kind === 'mqtt') {
			conn = new MqttConn({ ...p, broker: reachableBroker(p.broker) } as any);
			this.gatewayFw = JSON.parse(localStorage.getItem(tr.key('gateway-fw')) || 'null');
			conn.addEventListener('sync', (e: any) => e.detail.sub === 'fw' && void this.onGatewayStatus(e.detail.payload, e.detail.retained));
			conn.addEventListener('status', (e: any) => e.detail.status === 'connected' && void this.sendGatewaySettings());
		}
		else if (p.kind === 'ble') conn = new BleConn();
		else if (p.kind === 'serial') conn = new SerialConn();
		else if (p.kind === 'http') conn = new HttpConn(p.url || '');
		else conn = new DemoConn(tr, { home: t('Home'), bike: t('Cargo bike'), gateway: t('Home gateway') });
		this.downSince = Date.now() / 1000;
		conn.addEventListener('status', (e: any) => {
			if (this.status === 'connected' && e.detail.status !== 'connected') this.downSince = Date.now() / 1000;
			this.status = e.detail.status;
			// The gateway watch only counts silence while this device could actually hear the broker.
			this.listeningSince = e.detail.status === 'connected' ? Date.now() / 1000 : null;
			this.statusDetail = e.detail.detail || '';
			if (e.detail.status === 'connected') this.problem = '';
			if (e.detail.status === 'error') {
				const why = e.detail.detail || 'Connection error';
				if (why !== this.problem) toast.error(t(why)); // once, not at every new try
				this.problem = why;
			}
			const c = conn as any;
			if (e.detail.status === 'connected' && c.metadata && c.myNum) recordFirmware(M.nodeId(c.myNum), c.metadata.firmware, c.metadata.hw);
		});
		conn.addEventListener('packet', (e: any) => {
			if (!this.catchUp?.hold(e.detail)) tr.onPacket(e.detail);
		});
		tr.addEventListener('synced', () => this.historyRev++);
		tr.addEventListener('moved', (e: any) => {
			const { from, to } = e.detail;
			if (this.followId === from) this.followId = to;
			if (this.selectedId === from) this.selectedId = to;
			const h: any = this.history;
			if (h?.nodeId === from) this.history = { ...h, nodeId: to };
		});
		tr.addEventListener('removed', () => {
			this.historyRev++;
			void this.reloadHistory();
		});
		// Only with a private key: with a public one, whoever keeps the packets could read them.
		if (p.kind === 'mqtt' && p.channels.some((c: any) => c.key && !c.isDefaultKey && M.b64decode(c.key).length >= 16)) {
			const cu = new CatchUp({ conn, tracker: tr, channels: p.channels });
			const show = () => {
				this.catchUpOn = cu.on;
				this.catchUpLast = cu.last;
				this.refresh();
			};
			cu.addEventListener('change', show);
			this.catchUp = cu;
			show();
			cu.start();
		}
		conn.addEventListener('warning', (e: any) => {
			this.warning = e.detail;
			toast.warning(t(e.detail), { duration: 15000 });
		});
		this.conn = conn;
		// A radio nearby: stay on the page until it answers. The person may close the browser's list, or it may be out of reach.
		const direct = p.kind !== 'mqtt' && p.kind !== 'demo';
		const show = () => {
			this.profile = p;
			const known = savedFamilies(); // before the latest one is replaced
			localStorage.setItem(FAMILIES_KEY, JSON.stringify(p.kind === 'mqtt' ? [p, ...known.filter((f) => profileId(f) !== profileId(p))] : known));
			localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
			this.families = savedFamilies();
			this.refresh();
		};
		if (!direct) show();

		try {
			await conn.start();
			if (direct) show();
		} catch (e: any) {
			// e.g. the user closed the Bluetooth/USB picker
			this.status = 'error';
			this.statusDetail = e?.name === 'NotFoundError' ? '' : e?.message || String(e);
			if (e?.name !== 'NotFoundError') toast.error(t(this.statusDetail));
			await this.disconnect(false);
			return false;
		}
		this.timers.push(setInterval(() => (this.now = Date.now() / 1000), 1000));
		this.timers.push(setInterval(() => (tr as any).check({ listeningSince: p.kind === 'mqtt' || p.kind === 'demo' ? this.listeningSince : null }), 30000));
		this.timers.push(setInterval(() => (this.stats = { ...conn.stats }), 2000));
		this.timers.push(setInterval(() => this.searchTick(), 15000));
		if (p.kind === 'mqtt' && this.syncEnabled) await this.startSync();
		if (p.kind === 'mqtt') {
			void this.startGroup();
			this.trips.start(tr);
			this.timers.push(setInterval(() => this.trips.tick(), 30000));
		}
		const tracked = this.tracked;
		if (tracked.length === 1) this.followId = tracked[0].id;
		return true;
	}

	/** Encrypted sync of places, node settings and history with the family's other devices. */
	async startSync() {
		const p = this.profile;
		if (this.sync || !p || p.kind !== 'mqtt' || !this.conn || !this.tracker) return;
		const psk = this.familyPsk();
		if (!psk) return; // needs a private key and https
		const idKey = this.tracker.key('device');
		let deviceId = localStorage.getItem(idKey);
		if (!deviceId) localStorage.setItem(idKey, (deviceId = crypto.randomUUID()));
		const s = new Sync({ conn: this.conn, tracker: this.tracker, psk, topic: p.topic, deviceId });
		s.addEventListener('change', (e: any) => (this.syncStatus = e.detail));
		this.tracker.addEventListener('synced', () => this.refresh());
		await s.start();
		this.sync = s;
		this.syncStatus = s.status;
	}
	stopSync() {
		this.sync?.stop();
		this.sync = null;
		this.syncStatus = null;
	}
	async setLearn(on: boolean) {
		this.learnTrips = on;
		localStorage.setItem('lykta:learn', on ? 'on' : 'off');
		await this.tracker?.setLearning(on);
		this.refresh();
	}
	async setSync(on: boolean) {
		this.syncEnabled = on;
		localStorage.setItem('lykta:sync', on ? 'on' : 'off');
		if (on) await this.startSync();
		else this.stopSync();
	}

	/** Delete what this device keeps about one family that it no longer follows. */
	private forgetFamily(p: Extract<Profile, { kind: 'mqtt' }>) {
		const id = profileId(p);
		const rest = savedFamilies().filter((f) => profileId(f) !== id);
		try { if (profileId(JSON.parse(localStorage.getItem(PROFILE_KEY)!)) === id) localStorage.removeItem(PROFILE_KEY); } catch { /* none open */ }
		localStorage.setItem(FAMILIES_KEY, JSON.stringify(rest));
		for (const k of Object.keys(localStorage)) if (k.startsWith(`lykta:${id}:`)) localStorage.removeItem(k);
		localStorage.removeItem(`lykta:gs-dismissed:${p.topic}`);
		indexedDB.deleteDatabase(`lykta-${id}`); // open in another window: that one lets go of it (see 'forgotten')
	}

	/** The last family is gone: leave nothing behind, also not from families of older versions. Choices like language stay. */
	private async forgetAll(demo: boolean) {
		localStorage.removeItem(PROFILE_KEY);
		if (demo || savedFamilies().length) return;
		localStorage.removeItem(FAMILIES_KEY);
		for (const k of Object.keys(localStorage)) if (/^lykta:[^:]+:/.test(k)) localStorage.removeItem(k);
		const dbs = (await indexedDB.databases?.().catch(() => [])) ?? [];
		for (const { name } of dbs) if (name?.startsWith('lykta-')) indexedDB.deleteDatabase(name);
	}

	async disconnect(forget: boolean) {
		const left = this.profile;
		this.stopSync();
		this.catchUp?.stop();
		this.catchUp = null;
		this.catchUpOn = false;
		this.catchUpLast = null;
		this.stopGroup();
		this.trips.stop();
		this.gatewayFw = null;
		this.timers.forEach(clearInterval);
		this.timers = [];
		if (this.conn) await this.conn.stop();
		this.tracker?.close();
		if (forget && this.tracker) await this.tracker.destroy();
		this.conn = null;
		this.tracker = null;
		this.profile = null;
		this.nodes = [];
		this.zones = [];
		this.events = [];
		this.history = null;
		this.pings = {};
		this.gatewayDown = null;
		this.searchingHere = new Set();
		this.followId = null;
		this.status = 'idle';
		this.problem = '';
		if (!forget) return;
		if (left?.kind === 'mqtt') this.forgetFamily(left);
		await this.forgetAll(left?.kind === 'demo');
		this.families = savedFamilies();
	}

	refresh() {
		cancelAnimationFrame(this.raf);
		this.raf = requestAnimationFrame(() => {
			if (!this.tracker) return;
			this.nodes = this.tracker.views();
			this.zones = [...this.tracker.zones];
			this.events = this.tracker.events.slice(0, 150);
			this.gatewayDown = this.tracker.gatewayDown ?? null;
			// The alarm was answered ("It's fine") or turned off: its message has done its job.
			for (const n of this.nodes) if (!n.guard_alarm && this.alarms.delete(n.id)) toast.dismiss(`moved-${n.id}`);
		});
	}

	private alarms = new Set<string>();
	onEvent(ev: any, alert: boolean) {
		this.refresh();
		if (!alert) return;
		if (this.simple && (ev.kind === 'online' || ev.kind === 'charge')) return; // technical; forecasts are detailed-only
		const title = t(({ arrive: 'Arrived', enter: 'Arrived', depart: 'On the way', stale: 'Tracker silent',
			battery: 'Low battery', charge: 'Charge tonight', gateway: 'Home gateway offline?', gateway_ok: 'Home gateway back', message: 'Message', online: 'Back online', moved: 'Movement alarm', trip: 'The trip is over' } as any)[ev.kind] || 'Lykta');
		const text = eventText(ev);
		const warn = ev.kind === 'stale' || ev.kind === 'battery' || ev.kind === 'charge' || ev.kind === 'gateway' || ev.kind === 'trip';
		if (ev.kind === 'moved') {
			this.alarms.add(ev.node);
			toast.error(title, { id: `moved-${ev.node}`, description: text, duration: Infinity });
		}
		else (warn ? toast.warning : toast)(title, { description: text });
		if (this.notify && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
			const opts = { body: text, tag: ev.kind + ev.node, icon: '/icon-192.png', badge: '/icon-192.png', requireInteraction: ev.kind === 'moved' };
			// Phones (Android, installed iPhone app) only allow notifications through the service worker.
			navigator.serviceWorker?.getRegistration()
				.then((reg) => {
					if (reg) return reg.showNotification(title, opts);
					new Notification(title, opts);
				})
				.catch(() => {
					try {
						new Notification(title, opts);
					} catch {
						/* not allowed here */
					}
				});
		}
	}

	focus(lat: number, lon: number, zoom?: number) {
		for (const f of this.focusListeners) f(lat, lon, zoom);
	}

	get isPhone() {
		return typeof matchMedia !== 'undefined' && matchMedia('(max-width: 767px)').matches;
	}

	follow(id: string | null) {
		this.followId = id;
		if (id && this.isPhone) this.sheet = 'peek'; // show the map
		const n = this.mapNodes.find((x) => x.id === id);
		if (n?.lat != null) this.focus(n.lat, n.lon, 16);
	}

	/** iPhone/iPad Safari only supports notifications for apps added to the Home Screen. */
	get needsHomeScreen() {
		const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1 && !/Android/.test(navigator.userAgent));
		const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;
		return ios && !standalone;
	}

	async enableNotifications() {
		if (this.needsHomeScreen)
			return toast(t('Add Lykta to your Home Screen first'), {
				description: t('On iPhone, notifications only work in the installed app: tap Share, then "Add to Home Screen", and turn notifications on there.'),
				duration: 12000
			});
		if (typeof Notification === 'undefined') return toast.error(t('This browser does not support notifications'));
		const r = await Notification.requestPermission();
		this.setNotify(r === 'granted');
		if (!this.notify) toast.error(t('Notifications were blocked in the browser settings'));
	}

	/** Whether this device has saved or shared the setup link (or came in through one). There is no other way back in. */
	private linkSaved = $state(true);
	private linkLater = $state(0);
	get remindLink() {
		return this.profile?.kind === 'mqtt' && !this.linkSaved && this.now > this.linkLater;
	}
	markLinkSaved() {
		if (!this.tracker || this.profile?.kind !== 'mqtt') return;
		localStorage.setItem(this.tracker.key('link-saved'), '1');
		this.linkSaved = true;
	}
	snoozeLink() {
		this.linkLater = Date.now() / 1000 + 7 * 86400;
		localStorage.setItem(this.tracker.key('link-later'), String(this.linkLater));
	}

	/** Back into a family read from its gateway (see restore.js). Its trackers are shown again under their own names. */
	async restoreFamily(f: any, broker: string) {
		if (!localStorage.getItem('lykta:view')) this.setView('simple');
		const ok = await this.connect({
			kind: 'mqtt', broker, topic: f.topic, username: f.username, password: f.password, channels: [f.channel], family: f.family
		} as any);
		if (!ok) return false;
		for (const k of f.trackers) {
			if (this.tracker.node(k.id, false)) continue; // known on this device: keep its own settings
			// Not through edit(): that would count as a newer change and overwrite names on a device that comes back.
			Object.assign(this.tracker.node(k.id), { long_name: k.long_name, short_name: k.short_name, tracked: true });
		}
		this.tracker.save();
		this.refresh();
		return true;
	}

	/** places: in the link itself. For a family's own way back in, when no other device may be left to get them from. */
	shareLink(places = !this.syncEnabled): string | null {
		const p = this.profile;
		if (!p || p.kind !== 'mqtt') return null;
		return setupLink(p, places ? this.zones : []);
	}

	/** The time of a position just put back (undo): the slider goes to it, so pressing Remove again takes the same one. */
	restoredAt: number | null = null;
	/** Something was removed from the history, here or on another device: show the same period again, at the same time. */
	private async reloadHistory() {
		const h = this.history, tr = this.tracker;
		if (!h) return;
		const at = this.restoredAt ?? h.points[this.historyIdx]?.t ?? 0;
		this.restoredAt = null;
		const [points, events] = await Promise.all([tr.track(h.nodeId, h.t0, h.t1), tr.eventsBetween(h.nodeId, h.t0, h.t1)]);
		if (this.history !== h) return;
		this.history = { ...h, points, events, keepView: true };
		const next = points.findIndex((p: any) => p.t >= at);
		this.historyIdx = next < 0 ? Math.max(0, points.length - 1) : next;
	}

	async loadHistory(nodeId: string, t0: number, t1: number) {
		const points = await this.tracker.track(nodeId, t0, t1);
		const events = await this.tracker.eventsBetween(nodeId, t0, t1);
		this.history = { nodeId, points, events, t0, t1 };
		this.historyIdx = 0;
		this.followId = null;
		if (this.isPhone && this.sheet === 'full') this.sheet = 'half';
		return points.length;
	}
}

export const app = new AppState();
