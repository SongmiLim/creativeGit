// Image files. Stored once by content hash and never modified.
import { AppError, type AssetRow, type Database, notFound, now, type Tx } from "./db";

export const MAX_MB = 20;
const MAX_PIXELS = 50_000_000;
const THUMB_SIZE = 480;

export type Picture = { width: number; height: number; toBlob(maxSide: number, type: "image/webp" | "image/png"): Promise<Blob>; close(): void };
/** Decodes an image. Replaced in tests, where there is no canvas. */
export type Decoder = (blob: Blob) => Promise<Picture>;

export const decodeInBrowser: Decoder = async (blob) => {
  const bitmap = await createImageBitmap(blob);
  return {
    width: bitmap.width,
    height: bitmap.height,
    close: () => bitmap.close(),
    async toBlob(maxSide, type) {
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d")!;
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return new Promise((resolve, reject) =>
        canvas.toBlob((result) => (result ? resolve(result) : reject(new Error("Could not resize the image."))), type, 0.82),
      );
    },
  };
};

/** The real format, from the file's first bytes. The file name and claimed type are not trusted. */
export function sniffMime(head: Uint8Array): string | null {
  const text = String.fromCharCode(...head.slice(0, 12));
  if (text.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (text.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (text.startsWith("RIFF") && text.slice(8) === "WEBP") return "image/webp";
  return null;
}

/** Validates by decoding. Runs before the transaction, because decoding would end it. */
export async function prepareAsset(file: Blob, decode: Decoder): Promise<AssetRow> {
  if (file.size > MAX_MB * 1024 * 1024) throw new AppError("file_too_large", `Images can be up to ${MAX_MB} MB.`);
  const data = await file.arrayBuffer();
  const mime = sniffMime(new Uint8Array(data));
  const blob = new Blob([data], { type: mime ?? "" });
  const picture = mime && (await decode(blob).catch(() => null));
  if (!picture) throw new AppError("bad_image", "Choose a valid PNG, JPG or WebP image.");
  try {
    const { width, height } = picture;
    if (width * height > MAX_PIXELS) throw new AppError("image_too_large", "The image has too many pixels (50 MP maximum).");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    const id = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const thumb = await picture.toBlob(THUMB_SIZE, "image/webp");
    return { id, mime, width, height, bytes: file.size, blob, thumb, createdAt: now() };
  } finally {
    picture.close();
  }
}

export async function saveAsset(tx: Tx, asset: AssetRow): Promise<string> {
  const store = tx.objectStore("assets");
  if (!(await store.getKey(asset.id))) await store.add(asset);
  return asset.id;
}

export async function loadAsset(db: Database, id: string): Promise<AssetRow> {
  const asset = await db.read((tx) => tx.objectStore("assets").get(id));
  if (!asset) throw notFound("Image");
  return asset;
}
