// Image files before they are uploaded. The server checks everything again.
import { AppError } from "./client";

export const MAX_MB = 10;
const MAX_PIXELS = 50_000_000;
const THUMB_SIZE = 480;

export type PreparedAsset = { id: string; mime: string; width: number; height: number; blob: Blob; thumb: Blob }; // id: sha256 of the file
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
        canvas.toBlob((result) => (result ? resolve(result) : reject(new Error("이미지 크기를 줄이지 못했습니다."))), type, 0.82),
      );
    },
  };
};

/** The real format, from the file's first bytes. The file name and claimed type are not trusted. */
function sniffMime(head: Uint8Array): string | null {
  const text = String.fromCharCode(...head.slice(0, 12));
  if (text.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (text.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (text.startsWith("RIFF") && text.slice(8) === "WEBP") return "image/webp";
  return null;
}

/** Validates by decoding, and makes the small version. */
export async function prepareAsset(file: Blob, decode: Decoder): Promise<PreparedAsset> {
  if (file.size > MAX_MB * 1024 * 1024) throw new AppError("file_too_large", `이미지는 ${MAX_MB}MB까지 올릴 수 있습니다.`);
  const data = await file.arrayBuffer();
  const mime = sniffMime(new Uint8Array(data));
  const blob = new Blob([data], { type: mime ?? "" });
  const picture = mime && (await decode(blob).catch(() => null));
  if (!picture) throw new AppError("bad_image", "열 수 있는 PNG, JPG, WebP 이미지를 골라 주세요.");
  try {
    const { width, height } = picture;
    if (width * height > MAX_PIXELS) throw new AppError("image_too_large", "이미지가 너무 큽니다(최대 5천만 화소).");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    const id = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const thumb = await picture.toBlob(THUMB_SIZE, "image/webp");
    return { id, mime, width, height, blob, thumb };
  } finally {
    picture.close();
  }
}
