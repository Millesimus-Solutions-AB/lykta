/* Updating a radio to standard Meshtastic, the way Meshtastic's own web flasher does it: the same releases, files, addresses and steps.
 *
 * The rules for ESP32 programs and the drive functions follow https://github.com/meshtastic/web-flasher (stores/firmwareStore.ts and
 * utils/uf2Drive.ts), copyright the Meshtastic contributors, GPL-3.0. That code stays under GPL-3.0, whose section 13 allows
 * combining it with this program (AGPL-3.0). */

export type Release = { version: string; kind: 'stable' | 'alpha'; boards: string[] };
export type Device = { hw: number; board: string; arch: string; name: string; variant?: string; scheme?: string; softDevice?: string };
export type Offer = { releases: Release[]; devices: Device[] };
type Manifest = {
	files: { name: string; bytes: number; part_name?: string }[];
	part?: { name: string; subtype: string; offset: string; size: string }[];
};
export type Part = { data: Uint8Array; address: number };

export const isEsp = (d: Device) => d.arch.startsWith('esp32');
/** Radios that turn into a drive in install mode. */
export const isUf2 = (d: Device) => d.arch.startsWith('nrf52') || d.arch.startsWith('rp2');

let offer: Promise<Offer> | null = null;
export function meshtasticOffer(): Promise<Offer> {
	offer ??= fetch('api/meshtastic').then((r) => {
		if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) throw new Error("Couldn't get Meshtastic's list of versions. Try again later.");
		return r.json();
	});
	offer.catch(() => (offer = null)); // ask again next time
	return offer;
}

/** The boards this radio can be. More than one when the same model is sold in several versions: then its owner has to say which. */
export function boardsFor({ devices }: Offer, hw: number | undefined, env?: string): Device[] {
	const same = devices.filter((d) => d.hw === hw && (isEsp(d) || isUf2(d)));
	const unique = same.filter((d, i) => same.findIndex((x) => x.board === d.board) === i);
	const own = unique.find((d) => d.board === env); // what the radio itself says it was built as
	return own ? [own] : unique;
}

async function download(version: string, name: string, bytes?: number): Promise<Uint8Array<ArrayBuffer>> {
	const r = await fetch(`api/meshtastic/${version}/${name}`).catch(() => null);
	if (!r?.ok) throw new Error(r?.status === 429 ? 'Too many downloads right now. Try again later.' : "Couldn't download the firmware. Try again.");
	const data = new Uint8Array(await r.arrayBuffer());
	if (!data.length || (bytes && data.length !== bytes)) throw new Error('The download was damaged. Try again.');
	return data;
}
const manifestOf = async (version: string, board: string): Promise<Manifest> =>
	JSON.parse(new TextDecoder().decode(await download(version, `firmware-${board}-${version}.mt.json`)));

/** What an update writes to an ESP32: the program and the updater next to it. Everything else, such as the settings, is left alone. */
export function espPlan(m: Manifest, scheme?: string): { name: string; bytes: number; address: number }[] {
	const parts = m.part ?? [];
	// Some models call them something else ("app", "flashApp"), so the kind of partition also counts.
	const at = (name: string, subtype: string) => {
		const p = parts.find((x) => x.name === name) ?? parts.find((x) => x.subtype === subtype);
		return p && parseInt(p.offset, 16);
	};
	const app = m.files.find((f) => f.part_name === 'app0') ?? m.files.find((f) => /^firmware-.*\.bin$/.test(f.name) && !f.name.endsWith('.factory.bin'));
	const ota = m.files.find((f) => f.part_name === 'app1') ?? m.files.find((f) => /^bleota(-s3)?\.bin$/.test(f.name) || /^mt-.*-ota\.bin$/.test(f.name));
	const appAt = at('app0', 'ota_0'), otaAt = at('app1', 'ota_1');
	if (!app || !appAt) throw new Error("This version can't be installed on this radio. Choose another one.");
	const plan = [{ name: app.name, bytes: app.bytes, address: appAt }];
	if (ota && otaAt) plan.push({ name: ota.name, bytes: ota.bytes, address: otaAt });
	const MB = 1024 * 1024;
	const end = Math.max(0, ...parts.map((p) => parseInt(p.offset, 16) + parseInt(p.size, 16))) || ({ '4MB': 4, '8MB': 8, '16MB': 16 } as Record<string, number>)[scheme || '4MB'] * MB;
	if (!plan.every((f) => f.address + f.bytes <= end)) throw new Error("This version can't be installed on this radio. Choose another one.");
	return plan;
}

export async function espFiles(version: string, d: Device): Promise<Part[]> {
	const plan = espPlan(await manifestOf(version, d.board), d.scheme);
	const files: Part[] = [];
	for (const f of plan) {
		const data = await download(version, f.name, f.bytes);
		if (data[0] !== 0xe9) throw new Error('The download was damaged. Try again.'); // every ESP32 program starts like this
		files.push({ data, address: f.address });
	}
	return files;
}

export const uf2Name = (version: string, d: Device) => `firmware-${d.board}-${version}.uf2`;
export async function uf2File(version: string, d: Device): Promise<Uint8Array<ArrayBuffer>> {
	const data = await download(version, uf2Name(version, d));
	if (data.length % 512 || new DataView(data.buffer).getUint32(0, true) !== 0x0a324655) throw new Error('The download was damaged. Try again.');
	return data;
}

// ---- the drive (Chromium only, like USB)
export const canWriteDrive = () => typeof (window as any).showDirectoryPicker === 'function';
export const pickDrive = (): Promise<any> => (window as any).showDirectoryPicker({ id: 'uf2-drive', mode: 'readwrite' });

/** INFO_UF2.TXT on the drive, which every radio in install mode has; null on any other drive or folder. */
export async function driveInfo(drive: any): Promise<string | null> {
	for await (const entry of drive.values()) {
		if (entry.kind !== 'file' || entry.name.toUpperCase() !== 'INFO_UF2.TXT') continue;
		const file = await entry.getFile();
		return file.size > 16 * 1024 ? null : file.text();
	}
	return null;
}
/** False when the drive says it has another version of the chip maker's software than the firmware is made for: it wouldn't start. */
export function fits(info: string, d: Device) {
	const has = /SoftDevice:.*?(\d+\.\d+\.\d+)/i.exec(info)?.[1];
	return !has || !d.softDevice || has === d.softDevice;
}

/** Chrome writes to a temporary file and renames it when it's closed. The radio reads the program from any file and may restart before
 * that, so a failure to close is expected. */
export async function writeDrive(drive: any, name: string, data: Uint8Array) {
	const file = await (await drive.getFileHandle(name, { create: true })).createWritable();
	await file.write(data);
	await file.close().catch(() => {});
}
