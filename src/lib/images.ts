import { pick } from "../i18n";
import type { ImageRef } from "../types";
import { backend } from "./backend";
import { toBase64 } from "./bytes";
import { newId } from "./storage";

/** Formati accettati dai modelli che vedono le immagini. */
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
export const MAX_IMAGES = 6;
/** Lato massimo e peso oltre i quali l'immagine viene ridotta prima di inviarla. */
const MAX_SIDE = 2048;
const MAX_BYTES = 3_500_000;

export function imageMime(path: string): string | null {
  return MIME[path.split(".").pop()?.toLowerCase() ?? ""] ?? null;
}

export interface PendingImage {
  name: string;
  mime: string;
  bytes: Uint8Array;
  /** URL per l'anteprima nel composer. */
  preview: string;
}

/** Prepara un'immagine incollata, trascinata o scelta: le immagini troppo grandi diventano JPEG ridotti. */
export async function prepareImage(blob: Blob, name: string): Promise<PendingImage> {
  const mime = blob.type || imageMime(name) || "";
  if (!Object.values(MIME).includes(mime)) throw new Error(pick(`Formato non supportato: ${name}`, `Unsupported format: ${name}`));
  let bytes = new Uint8Array(await blob.arrayBuffer());
  let type = mime;
  const bitmap = await createImageBitmap(blob).catch(() => null);
  if (bitmap && (bitmap.width > MAX_SIDE || bitmap.height > MAX_SIDE || bytes.length > MAX_BYTES) && mime !== "image/gif") {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const out = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
    if (out) {
      bytes = new Uint8Array(await out.arrayBuffer());
      type = "image/jpeg";
    }
  }
  bitmap?.close();
  return { name, mime: type, bytes, preview: URL.createObjectURL(new Blob([bytes], { type })) };
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/** Salva l'immagine nella cartella dati (`images/<chat>/`), così la chat resta leggera. */
export async function saveImage(chatId: string, img: { name: string; mime: string; bytes: Uint8Array }): Promise<ImageRef> {
  const file = `images/${chatId}/${newId()}.${EXT[img.mime] ?? "png"}`;
  await (await backend()).writeBytes(file, img.bytes);
  return { file, name: img.name, mime: img.mime };
}

const cache = new Map<string, string>();

/** Data URL dell'immagine salvata (per il modello e per le miniature). */
export async function imageDataUrl(ref: ImageRef): Promise<string> {
  const hit = cache.get(ref.file);
  if (hit) return hit;
  const bytes = await (await backend()).readBytes(null, ref.file);
  const url = `data:${ref.mime};base64,${toBase64(bytes)}`;
  cache.set(ref.file, url);
  return url;
}

/** Data URL di tutte le immagini dei messaggi; quelle che mancano vengono saltate. */
export async function loadImages(refs: ImageRef[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const ref of refs) {
    const url = await imageDataUrl(ref).catch(() => null);
    if (url) out.set(ref.file, url);
  }
  return out;
}
