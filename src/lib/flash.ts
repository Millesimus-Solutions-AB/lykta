/* Installs Lykta's gateway firmware (the lykta-firmware repository) over USB, from the browser. Only the program is replaced, at the place
 * the official updater writes it, so the radio keeps all its settings. */
import * as M from './mesh/protocol.js';

export type FirmwareImage = { hw: number; chip: string; name: string; tested: boolean; file: string; size: number; sha256: string };
/** refused: it isn't signed by us, so nothing in it is used. */
export type FirmwareRelease = { version: string; upstream: string; address: number; images: FirmwareImage[]; refused?: boolean };

/** Public keys (Ed25519) that sign the firmware's list of programs: see Signing in the lykta-firmware repository. The list comes from
 * the same place as the programs, so its checksums alone only show that nothing was damaged on the way. */
const KEYS = ['Ipqle37RJ196oKmM9mFDMTbufq2nwhvee6CpqLocNK8='];

/** The list, if one of the keys signed exactly these bytes. */
export async function openManifest(bytes: Uint8Array<ArrayBuffer>, signature: Uint8Array<ArrayBuffer>, keys = KEYS): Promise<FirmwareRelease | null> {
	for (const k of keys) {
		const key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(k), (c) => c.charCodeAt(0)), 'Ed25519', false, ['verify']);
		if (await crypto.subtle.verify('Ed25519', key, signature, bytes)) return JSON.parse(new TextDecoder().decode(bytes));
	}
	return null;
}


let releasePromise: Promise<FirmwareRelease | null> | null = null;
/** The firmware this site offers. */
export function firmwareRelease(): Promise<FirmwareRelease | null> {
	releasePromise ??= loadRelease().catch(() => null);
	return releasePromise;
}

async function loadRelease(): Promise<FirmwareRelease | null> {
	const [list, sig] = await Promise.all(['manifest.json', 'manifest.json.sig'].map((f) => fetch(`api/gateway-firmware/${f}`, { cache: 'no-cache' })));
	if (!list.ok || !(list.headers.get('content-type') || '').includes('json')) return null;
	// Browsers too old to know this kind of signature refuse too.
	const release = sig.ok ? await openManifest(new Uint8Array(await list.arrayBuffer()), new Uint8Array(await sig.arrayBuffer())).catch(() => null) : null;
	if (!release) console.warn("gateway firmware: the signature is missing or isn't ours");
	return release ?? { version: '', upstream: '', address: 0, images: [], refused: true };
}

export async function downloadImage(img: FirmwareImage): Promise<Uint8Array> {
	const r = await fetch(`api/gateway-firmware/${img.file}`);
	if (!r.ok) throw new Error("Couldn't download the firmware. Try again.");
	const data = new Uint8Array(await r.arrayBuffer());
	const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
	const hex = Array.from(sum, (b) => b.toString(16).padStart(2, '0')).join('');
	if (hex !== img.sha256) throw new Error('The download was damaged. Try again.');
	return data;
}

/** The radio didn't go into install mode by itself. Nothing has been written. */
export class NeedsBootButton extends Error {}

/** Write the programs and restart the radio. The port must be closed; it is closed again afterwards. */
export async function writeFirmware(port: any, files: { data: Uint8Array; address: number }[], expectedChip: string, onProgress: (fraction: number) => void) {
	const { ESPLoader, Transport } = await import('esptool-js');
	const transport = new Transport(port, false);
	try {
		const loader = new ESPLoader({ transport, baudrate: 115200 });
		try {
			await loader.main();
		} catch (e: any) {
			throw new NeedsBootButton(e?.message);
		}
		if (loader.chip.CHIP_NAME !== expectedChip) throw new Error("This radio's chip doesn't match the firmware.");
		await loader.writeFlash({
			fileArray: files, flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep', eraseAll: false, compress: true,
			reportProgress: (i, written, total) => {
				const size = (n: number) => files.slice(0, n).reduce((sum, f) => sum + f.data.length, 0);
				onProgress((size(i) + (written / total) * files[i].data.length) / size(files.length));
			} // checked against an MD5 sum when done
		});
		await loader.after('hard_reset');
	} finally {
		await transport.disconnect().catch(() => {});
	}
}

export const isLykta = (version?: string) => /lykta/.test(version || '');
export const mqttRoot = (conn: any): string | undefined => {
	const raw = conn.moduleConfig[1];
	return raw ? M.F.str(M.pbDecode(raw), 8) : undefined;
};
