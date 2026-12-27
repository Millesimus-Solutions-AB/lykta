/* Installs Lykta's gateway firmware (the lykta-firmware repository) over USB, from the browser. Only the program is replaced, at the place
 * the official updater writes it, so the radio keeps all its settings. */
import * as M from './mesh/protocol.js';

export type FirmwareImage = { hw: number; chip: string; name: string; tested: boolean; file: string; size: number; sha256: string };
export type FirmwareRelease = { version: string; upstream: string; address: number; images: FirmwareImage[] };

let releasePromise: Promise<FirmwareRelease | null> | null = null;
/** The firmware this site offers. */
export function firmwareRelease(): Promise<FirmwareRelease | null> {
	releasePromise ??= fetch('/api/gateway-firmware/manifest.json', { cache: 'no-cache' })
		.then((r) => (r.ok && (r.headers.get('content-type') || '').includes('json') ? r.json() : null))
		.catch(() => null);
	return releasePromise;
}

export async function downloadImage(img: FirmwareImage): Promise<Uint8Array> {
	const r = await fetch(`/api/gateway-firmware/${img.file}`);
	if (!r.ok) throw new Error("Couldn't download the firmware. Try again.");
	const data = new Uint8Array(await r.arrayBuffer());
	const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
	const hex = Array.from(sum, (b) => b.toString(16).padStart(2, '0')).join('');
	if (hex !== img.sha256) throw new Error('The download was damaged. Try again.');
	return data;
}

/** The radio didn't go into install mode by itself. Nothing has been written. */
export class NeedsBootButton extends Error {}

/** Write the program and restart the radio. The port must be closed; it is closed again afterwards. */
export async function writeFirmware(port: any, data: Uint8Array, address: number, expectedChip: string, onProgress: (fraction: number) => void) {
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
			fileArray: [{ data, address }], flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep', eraseAll: false, compress: true,
			reportProgress: (_i, written, total) => onProgress(written / total) // checked against an MD5 sum when done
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
