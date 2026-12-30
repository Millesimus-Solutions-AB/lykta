// @ts-nocheck
/* Small helpers that several files need. */

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What this browser has stored under a key, or the fallback if there is nothing there or it can't be read.
 * @param {string} key @param {any} [fallback] @returns {any} */
export function readJson(key, fallback = null) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}

// ---- sealed messages: [version 1][iv 12][AES-GCM]
// The context (the topic or kind of message) isn't in the message, but it can only be opened with the same one. That way
// nobody can pass off one kind of message as another.
const VERSION = 1, IV_END = 13, SHORTEST = 30;
const enc = new TextEncoder();

export async function sealBytes(key, context, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const secret = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(context) }, key, bytes);
  const out = new Uint8Array(IV_END + secret.byteLength);
  out[0] = VERSION;
  out.set(iv, 1);
  out.set(new Uint8Array(secret), IV_END);
  return out;
}

/** Null if it was sealed with another key or context, or has been changed. */
export async function openBytes(key, context, sealed) {
  if (sealed.length < SHORTEST || sealed[0] !== VERSION) return null;
  try {
    const iv = sealed.slice(1, IV_END);
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: enc.encode(context) }, key, sealed.slice(IV_END)));
  } catch { return null; }
}
