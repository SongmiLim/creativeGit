// Talks to the store on the server, and remembers who this browser is.
import type { Upload } from "../../server/store/assets";
import type { PreparedAsset } from "./assets";

export class AppError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

// --- this browser ---------------------------------------------------------------

const KEY = "creative-git-key"; // proves which projects are mine; losing it means view-only
const NAME = "creative-git-name";

/** The site owner opens /#owner=<key> once in each browser. The key then leaves the address bar. */
export function acceptOwnerKey(): void {
  const key = /^#owner=([A-Za-z0-9_-]{43})$/.exec(location.hash)?.[1];
  if (!key) return;
  localStorage.setItem(KEY, key);
  history.replaceState(null, "", location.pathname);
}

function visitorKey(): string {
  let key = localStorage.getItem(KEY);
  if (!key) {
    key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
    localStorage.setItem(KEY, key);
  }
  return key;
}

/** Like Git's user.name: typed once, then written into every commit. */
export const authorName = {
  get: () => localStorage.getItem(NAME) ?? "",
  set: (name: string) => localStorage.setItem(NAME, name.trim()),
};

// --- requests --------------------------------------------------------------------

export async function request(path: string, init?: RequestInit): Promise<any> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new AppError("offline", "서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new AppError(data?.code ?? "server", data?.message ?? `서버가 작업을 끝내지 못했습니다(${response.status}). 잠시 후 다시 시도해 주세요.`);
  }
  return data;
}

export function call(name: string, args: object = {}): Promise<any> {
  const body = JSON.stringify({ call: name, args });
  return request("/api/store", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Creative-Git-Key": visitorKey() },
    body,
    keepalive: body.length < 60_000, // lets the last save finish when the page closes
  });
}

/** Uploads an image into a project. Returns its id. An image that is already there is not sent again. */
export async function uploadAsset(projectId: string, asset: PreparedAsset): Promise<string> {
  const { id, mime, width, height, blob, thumb } = asset;
  const { upload } = (await call("beginAsset", { projectId, id, mime, width, height, bytes: blob.size, thumbBytes: thumb.size })) as { upload: Upload };
  if (upload) {
    await Promise.all([put(upload.original, blob), put(upload.thumb, thumb)]);
    await call("finishAsset", { projectId, id });
  }
  return id;
}

async function put(url: string, blob: Blob): Promise<void> {
  const response = await fetch(url, { method: "PUT", headers: { "Content-Type": blob.type }, body: blob }).catch(() => null);
  if (!response?.ok) throw new AppError("upload_failed", "이미지를 올리지 못했습니다. 다시 시도해 주세요.");
}
