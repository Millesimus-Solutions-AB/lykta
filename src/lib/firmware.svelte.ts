/* Radio firmware tracking. A radio's firmware version is only known when this device talks to it directly
 * (setup guide, "Connect to a radio nearby"): the mesh itself doesn't broadcast it. Kept per device in localStorage. */
const KEY = 'lykta:radio-firmware';
export const FLASHER_URL = 'https://flasher.meshtastic.org/';

export type RadioFirmware = { version: string; hw?: number; seenAt: number };

function readAll(): Record<string, RadioFirmware> {
	try {
		return JSON.parse(localStorage.getItem(KEY) || '{}');
	} catch {
		return {};
	}
}
let known = $state<Record<string, RadioFirmware>>(typeof localStorage === 'undefined' ? {} : readAll());

export function recordFirmware(id: string, version: string | undefined, hw?: number) {
	if (!id || !version) return;
	known = { ...readAll(), [id]: { version, hw, seenAt: Date.now() } };
	localStorage.setItem(KEY, JSON.stringify(known));
}
export const firmwareOf = (id: string): RadioFirmware | undefined => known[id];

/** "2.6.11.60ec05e" -> [2, 6, 11] */
const parts = (v: string) => (/(\d+)\.(\d+)\.(\d+)/.exec(v) || []).slice(1, 4).map(Number);
export function isOlder(version: string, latest: string) {
	const a = parts(version), b = parts(latest);
	if (a.length < 3 || b.length < 3) return false;
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
	// Same Meshtastic version: Lykta's own builds of it are numbered (2.7.26.lykta2).
	const build = (v: string) => +(/lykta(\d+)/.exec(v)?.[1] ?? NaN);
	return build(version) < build(latest); // false when either isn't Lykta's
}
/** Radios newer than the latest stable Meshtastic: the first version that is built for them (by hardware model). */
const FIRST_BUILD: Record<number, string> = {
	128: '2.8.0' // SenseCAP MeshTracker X1: ships with its maker's own 2.7.23, and there is no 2.7.26 for it
};
/** Whether there is a newer version that this radio can actually run. */
export const canUpdate = (fw: RadioFirmware, latest: string) =>
	isOlder(fw.version, latest) && !(fw.hw != null && FIRST_BUILD[fw.hw] && isOlder(latest, FIRST_BUILD[fw.hw]));
export const shortVersion = (v: string) => parts(v).join('.') || v;

type Latest = { latest: string | null; url: string | null; checkedAt: string | null };
let latest = $state<Latest | null>(null);
let asked = false;
/** Latest stable Meshtastic firmware, as checked by the Lykta server (null in development). */
export function latestFirmware(): Latest | null {
	if (!asked && typeof fetch !== 'undefined') {
		asked = true;
		fetch('api/firmware')
			.then((r) => (r.ok && (r.headers.get('content-type') || '').includes('json') ? r.json() : null))
			.then((j) => (latest = j?.latest ? j : null))
			.catch(() => {});
	}
	return latest;
}
