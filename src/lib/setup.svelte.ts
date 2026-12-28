/* The family setup created by the guide. Kept in localStorage while the guide runs, so a reload never loses the key
 * that has already been written to the radios. */
import * as M from './mesh/protocol.js';
import { t } from './i18n.svelte.js';
import type { Kind } from './kinds.js';
import { setServer } from './site.svelte.js';
import { toast } from 'svelte-sonner';
import { app, DEFAULT_BROKER, TOPIC_PREFIX, setupLink, type GroupLink } from './state.svelte.js';

/** Broker address for home gateways: env setting, else this site's host on the TLS port. /api/info can override. */
export const GATEWAY_MQTT =
	(import.meta.env.PUBLIC_GATEWAY_MQTT as string) || (typeof location === 'undefined' ? '' : `${location.hostname}:8883`);

export type ServerInfo = { site?: string | null; groups?: boolean; catchUp?: { hours: number } | null; registration: boolean; topicPrefix: string; gateway: { address: string; tls: boolean } | null };
let infoPromise: Promise<ServerInfo | null> | null = null;
/** What the hosting server offers (null when the app is served without the Lykta server, e.g. in development). */
export function serverInfo(): Promise<ServerInfo | null> {
	infoPromise ??= fetch('api/info', { headers: { accept: 'application/json' } })
		.then((r) => (r.ok && (r.headers.get('content-type') || '').includes('json') ? r.json() : null))
		.then((i) => (setServer(i), i))
		.catch(() => null);
	return infoPromise;
}

/** Ask the server for a broker account for a new family. Returns its topic and login. */
/** A new family account. On larger installations the server also says which broker the family lives on. */
export async function registerFamily(): Promise<{
	topic: string; username: string; password: string;
	broker?: string; gateway?: { address: string; tls: boolean } | null;
}> {
	const r = await fetch('api/families', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
	const body = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(body.error || `The server said no (${r.status})`);
	return body;
}
/** A new group on the family's server. Its key is made here and only ever travels in the group link. */
export async function registerGroup(broker: string): Promise<GroupLink> {
	const r = await fetch('api/groups', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ broker }) });
	const body = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(body.error || `The server said no (${r.status})`);
	return { b: body.broker || DEFAULT_BROKER, t: body.topic, u: body.username, p: body.password, k: M.b64encode(M.randomPsk()) };
}
/** Make a group and join it. False when it didn't work (the family has then been told why). */
export async function createGroup(): Promise<boolean> {
	try {
		app.joinGroup(await registerGroup((app.profile as any).broker));
		return true;
	} catch (e: any) {
		toast.error(t("Couldn't create the group"), { description: t(e.message) });
		return false;
	}
}
const DEFAULT_USER = (import.meta.env.PUBLIC_MQTT_USERNAME as string) || '';
const DEFAULT_PASS = (import.meta.env.PUBLIC_MQTT_PASSWORD as string) || '';
const KEY = 'lykta:setup-draft';

export type Tracked = { id: string; name: string; kind?: Kind; profile?: string; publicKey?: string | null };
export type FamilyDraft = {
	name: string;
	psk: string; // base64, AES-256
	region: number;
	preset: number;
	channelNum: number;
	topic: string;
	broker: string;
	gatewayMqtt: string;
	/** Gateway uses TLS (port 8883). Undefined: guessed from the port. */
	gatewayTls?: boolean;
	username: string;
	password: string;
	trackers: Tracked[];
	gatewayId: string | null;
	/** Chose to start without a gateway and rely on a group. */
	noGateway?: boolean;
	/** The group to join when the map opens (only without a gateway of their own). */
	group?: GroupLink | null;
	/** Chose to let the server keep encrypted packets for a while (mesh/catchup.js). Off unless chosen. */
	catchUp?: boolean;
	/** Where the gateway stands (fixed position), if set during setup. */
	gatewayAt?: { lat: number; lon: number } | null;
	step: number;
	/** True once the server created this family's account: topic and login then come from the server. */
	registered?: boolean;
};

export const REGION_LABELS: Record<number, string> = {
	3: 'Europe (EU 868)', 1: 'North America (US 915)', 6: 'Australia & NZ (ANZ)', 2: 'Europe 433 MHz', 5: 'Japan',
	7: 'Korea', 8: 'Taiwan', 10: 'India', 11: 'New Zealand 865', 12: 'Thailand', 9: 'Russia', 15: 'Ukraine 868',
	17: 'Malaysia 919', 18: 'Singapore 923', 4: 'China', 13: '2.4 GHz (worldwide)'
};
export const PRESET_LABELS: Record<number, string> = {
	0: 'Long Fast: default, best range',
	4: 'Medium Fast: busy towns, less congestion',
	6: 'Short Fast: dense areas, short range',
	7: 'Long Moderate',
	1: 'Long Slow'
};

export function guessRegion(): number {
	const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
	if (tz.startsWith('America/')) return M.REGIONS.US;
	if (tz.startsWith('Australia/') || tz === 'Pacific/Auckland') return M.REGIONS.ANZ;
	const asia: Record<string, number> = {
		'Asia/Tokyo': M.REGIONS.JP, 'Asia/Seoul': M.REGIONS.KR, 'Asia/Taipei': M.REGIONS.TW, 'Asia/Kolkata': M.REGIONS.IN,
		'Asia/Bangkok': M.REGIONS.TH, 'Asia/Singapore': M.REGIONS.SG_923, 'Asia/Kuala_Lumpur': M.REGIONS.MY_919
	};
	return asia[tz] ?? M.REGIONS.EU_868;
}

const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 16) || 'family';
export const randomTopic = (name: string) =>
	`${TOPIC_PREFIX}${slug(name)}-${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 7)}`;

export function newDraft(): FamilyDraft {
	return {
		name: t('Family'),
		psk: M.b64encode(M.randomPsk()),
		region: guessRegion(),
		preset: 0,
		channelNum: 0,
		topic: randomTopic('family'),
		broker: DEFAULT_BROKER,
		gatewayMqtt: GATEWAY_MQTT,
		username: DEFAULT_USER,
		password: DEFAULT_PASS,
		trackers: [],
		gatewayId: null,
		step: 0
	};
}

export function loadDraft(): FamilyDraft | null {
	try {
		return JSON.parse(localStorage.getItem(KEY) || 'null');
	} catch {
		return null;
	}
}
export const saveDraft = (d: FamilyDraft) => localStorage.setItem(KEY, JSON.stringify(d));
export const clearDraft = () => localStorage.removeItem(KEY);

/** Options for the protocol/radio builders. Channel names are limited to 11 bytes by Meshtastic. */
export function familyOpts(d: Pick<FamilyDraft, 'name' | 'psk' | 'region' | 'preset' | 'channelNum'>) {
	return { name: d.name.slice(0, 11), psk: M.b64decode(d.psk), region: d.region, preset: d.preset, channelNum: d.channelNum };
}

export const channelLink = (d: FamilyDraft) => M.channelUrl(familyOpts(d));

export function downloadText(name: string, text: string) {
	const a = document.createElement('a');
	a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
	a.download = name;
	a.click();
	URL.revokeObjectURL(a.href);
}

/** Restoring: "My family is already set up" takes the link, or the whole text of this file. */
export const linkFileText = (link: string) =>
	[
		'Lykta family setup: keep this private. Anyone who has it can follow your family.',
		'',
		'To get back in, open this link, or paste it in Lykta under "My family is already set up":',
		link
	].join('\n');

export function backupText(d: FamilyDraft) {
	const { name, psk } = familyOpts(d);
	return [
		linkFileText(setupLink({ ...d, channels: [M.makeChannel(name, psk)] })),
		'',
		`Channel link (Meshtastic):  ${channelLink(d)}`,
		`Gateway root topic:         ${d.topic}`,
		`Broker for browsers:        ${d.broker}`,
		`Broker for the gateway:     ${d.gatewayMqtt}`,
		d.username ? `Broker username:            ${d.username}` : '',
		'',
		`Trackers: ${d.trackers.map((k) => `${k.name} (${k.id})`).join(', ') || '-'}`,
		`Gateway:  ${d.gatewayId ?? '-'}`
	].join('\n');
}
