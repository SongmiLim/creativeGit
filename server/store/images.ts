// Image files. The browser uploads straight to storage, because Vercel rejects bodies above 4.5 MB.
import { StorageClient } from "@supabase/storage-js";
import { ServerError } from "../errors.js";

export interface ImageStore {
  /** Address under which anyone can read `<projectId>/<file>`. */
  publicBase: string;
  /** An address that accepts one PUT of this file for a limited time. */
  uploadUrl(path: string): Promise<string>;
  read(path: string): Promise<Uint8Array | null>;
  write(path: string, data: Uint8Array, mime: string): Promise<void>;
  copy(from: string, to: string): Promise<void>;
  remove(paths: string[]): Promise<void>;
}

export const BUCKET = "images";

export function supabaseImages(projectUrl: string, secretKey: string): ImageStore {
  const base = `${projectUrl.replace(/\/+$/, "")}/storage/v1`;
  const bucket = new StorageClient(base, { apikey: secretKey, Authorization: `Bearer ${secretKey}` }).from(BUCKET);
  const failed = (error: Error) => {
    console.error("Storage error", error.message);
    return new ServerError(502, "storage_failed", "이미지 저장소에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  };
  return {
    publicBase: `${base}/object/public/${BUCKET}`,
    async uploadUrl(path) {
      const { data, error } = await bucket.createSignedUploadUrl(path, { upsert: true }); // a broken upload can be repeated
      if (error) throw failed(error);
      return data.signedUrl;
    },
    async read(path) {
      const { data, error } = await bucket.download(path);
      return error ? null : new Uint8Array(await data.arrayBuffer());
    },
    async write(path, data, mime) {
      const { error } = await bucket.upload(path, data, { contentType: mime, cacheControl: "3600", upsert: true });
      if (error) throw failed(error);
    },
    async copy(from, to) {
      const { error } = await bucket.copy(from, to);
      if (error) throw failed(error);
    },
    async remove(paths) {
      for (let i = 0; i < paths.length; i += 500) {
        const { error } = await bucket.remove(paths.slice(i, i + 500));
        if (error) throw failed(error);
      }
    },
  };
}
