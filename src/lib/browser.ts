/* Things the browser does for several parts of the app: copy, save a file, make a QR code, ask the server. */
import QRCode from 'qrcode';
import { toast } from 'svelte-sonner';
import { t } from './i18n.svelte.js';

/** A phone, where USB doesn't work and the Meshtastic app usually is on this same device. */
export const onPhone = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse) and (max-width: 767px)').matches;

/** Copy a link and tell the user how it went. Returns whether it worked. */
export async function copyLink(link: string, done: string, description?: string): Promise<boolean> {
	try {
		await navigator.clipboard.writeText(link);
		toast.success(done, { description });
		return true;
	} catch {
		toast.error(t("Couldn't copy the link"));
		return false;
	}
}

/** A picture of a QR code, as an address for <img>. Null if the text is too long for one. */
export const qrCode = (text: string): Promise<string | null> =>
	QRCode.toDataURL(text, { margin: 2, width: 320, errorCorrectionLevel: 'L' }).catch(() => null);

export function saveFile(name: string, content: BlobPart, type?: string) {
	const a = document.createElement('a');
	a.href = URL.createObjectURL(new Blob([content], { type }));
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 60_000); // some browsers read it after the click
}

/** Ask the Lykta server. Null without an answer, for example in development, where there is no server. */
export async function getJson(path: string): Promise<any> {
	try {
		const r = await fetch(path, { headers: { accept: 'application/json' } });
		return r.ok && (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
	} catch {
		return null;
	}
}

/** The user closed the browser's list of radios without picking one: that isn't an error. */
export const pickerClosed = (e: any) => e?.name === 'NotFoundError';
/** What went wrong with a radio, in English (translate it with t). Empty if the list was only closed. */
export const radioError = (e: any): string => (pickerClosed(e) ? '' : e?.message || String(e));
