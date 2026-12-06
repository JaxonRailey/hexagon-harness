import { pick } from "../i18n";
import { verifyAsync } from "@noble/ed25519";
import publicKeyFile from "../../update-key.pub?raw";
import { backend } from "./backend";
import { fromBase64 } from "./bytes";

/** File con l'ultima versione pubblicata (scritto da `npm run release`). */
export const MANIFEST_URL = "https://hexagon-harness.app/latest.json";

/**
 * Chiave pubblica Ed25519 (32 byte, base64) con cui sono firmati gli aggiornamenti, in `update-key.pub`
 * (la legge anche Rust). La scrive `npm run release:keygen`; vuota = aggiornamenti non configurati.
 */
export const UPDATE_PUBLIC_KEY = publicKeyFile.trim();

export interface UpdateManifest {
  version: string;
  notes: string;
  url: string;
  sha256: string;
  signature: string;
}

export class UpdateError extends Error {}

/** Pagina da cui scaricare l'installer dove l'aggiornamento automatico non c'è (macOS e Linux). */
export const DOWNLOAD_URL = "https://hexagon-harness.app/";

/**
 * L'installer firmato è solo quello di Windows: altrove si aggiorna scaricando la nuova versione dal sito.
 * Nel dubbio (agente utente assente) si resta sul comportamento di Windows.
 */
export function canSelfUpdate(userAgent: string = typeof navigator === "undefined" ? "" : navigator.userAgent): boolean {
  if (!userAgent) return true;
  return /Windows/i.test(userAgent);
}

/** Testo firmato: lega l'hash dell'installer alla sua versione. */
export function signedText(version: string, sha256: string): string {
  return `hexagon-update\n${version}\n${sha256.toLowerCase()}`;
}

/** Confronto fra versioni "1.2.3" (eventuale suffisso "-beta" ignorato): >0 se a è più nuova. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.trim().replace(/^v/i, "").split(/[-+]/)[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** Legge e controlla la forma del manifesto (non la firma). */
export function parseManifest(raw: unknown): UpdateManifest {
  const m = raw as Record<string, unknown> | null;
  const str = (k: string) => (typeof m?.[k] === "string" ? (m[k] as string) : "");
  const out = { version: str("version"), notes: str("notes"), url: str("url"), sha256: str("sha256").toLowerCase(), signature: str("signature") };
  if (!/^\d+\.\d+\.\d+/.test(out.version) || !/^https?:\/\//.test(out.url) || !/^[0-9a-f]{64}$/.test(out.sha256) || !out.signature) {
    throw new UpdateError(pick("Il file degli aggiornamenti non è valido.", "The updates file is not valid."));
  }
  return out;
}

/** true se la firma del manifesto è stata fatta con la chiave dell'app. */
export async function verifyManifest(m: UpdateManifest, publicKey = UPDATE_PUBLIC_KEY): Promise<boolean> {
  if (!publicKey) return false;
  try {
    return await verifyAsync(fromBase64(m.signature), new TextEncoder().encode(signedText(m.version, m.sha256)), fromBase64(publicKey));
  } catch {
    return false;
  }
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Aggiornamento disponibile, oppure null (già aggiornato, non configurato, firma non valida).
 * Con `quiet` gli errori di rete diventano null: all'avvio non si disturba l'utente.
 */
export async function checkUpdate(current: string, opts: { url?: string; publicKey?: string; quiet?: boolean } = {}): Promise<UpdateManifest | null> {
  const key = opts.publicKey ?? UPDATE_PUBLIC_KEY;
  if (!key) return null;
  try {
    // Il parametro evita copie vecchie nella cache.
    const res = await (await backend()).fetch(`${opts.url ?? MANIFEST_URL}?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) throw new UpdateError(pick(`Controllo degli aggiornamenti non riuscito (errore ${res.status}).`, `Update check failed (error ${res.status}).`));
    const manifest = parseManifest(await res.json());
    if (compareVersions(manifest.version, current) <= 0) return null;
    if (!(await verifyManifest(manifest, key))) throw new UpdateError(pick("Aggiornamento non valido: la firma non corrisponde.", "Invalid update: the signature does not match."));
    return manifest;
  } catch (e) {
    if (opts.quiet) return null;
    if (e instanceof UpdateError) throw e;
    throw new UpdateError(pick(`Controllo degli aggiornamenti non riuscito: ${e instanceof Error ? e.message : String(e)}`, `Update check failed: ${e instanceof Error ? e.message : String(e)}`));
  }
}

/** Scarica l'installer e lo restituisce solo se l'hash è quello firmato. */
export async function downloadVerified(m: UpdateManifest, onProgress?: (ratio: number) => void): Promise<Uint8Array> {
  const res = await (await backend()).fetch(m.url);
  if (!res.ok || !res.body) throw new UpdateError(pick(`Download dell'aggiornamento non riuscito (errore ${res.status}).`, `Update download failed (error ${res.status}).`));
  const total = Number(res.headers.get("content-length")) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    if (total) onProgress?.(Math.min(1, received / total));
  }
  const data = new Uint8Array(received);
  let at = 0;
  for (const c of chunks) {
    data.set(c, at);
    at += c.length;
  }
  if ((await sha256Hex(data)) !== m.sha256) throw new UpdateError(pick("Aggiornamento non valido: il file scaricato non corrisponde.", "Invalid update: the downloaded file does not match."));
  onProgress?.(1);
  return data;
}
