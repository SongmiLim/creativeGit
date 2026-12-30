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
const VISITOR_KEY = "creative-git-visitor-key"; // the key this browser had before the owner signed in
const NAME = "creative-git-name";

/** Signs the site owner in on this browser. The server checks the key before it is kept. */
export async function signInOwner(typed: string): Promise<void> {
  const key = typed.trim();
  const isOwner = /^[A-Za-z0-9_-]{43}$/.test(key) && (await call("projects", {}, key)).isOwner;
  if (!isOwner) throw new AppError("wrong_key", "소유자 키가 맞지 않습니다. OWNER_KEY 값을 다시 복사해 주세요.");
  const before = visitorKey();
  if (before !== key) localStorage.setItem(VISITOR_KEY, before);
  localStorage.setItem(KEY, key);
}

/** Goes back to the visitor this browser was, so projects made before signing in can be changed again. */
export function signOutOwner(): void {
  const before = localStorage.getItem(VISITOR_KEY);
  if (before) localStorage.setItem(KEY, before);
  else localStorage.removeItem(KEY);
  localStorage.removeItem(VISITOR_KEY);
}

function visitorKey(): string {
  let key = localStorage.getItem(KEY);
  if (!key) {
    key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
    localStorage.setItem(KEY, key);
  }
  return key;
}

const MOODS = "Brave Calm Clever Cozy Curious Gentle Happy Jolly Lucky Mellow Quiet Shiny Sleepy Sunny Swift Witty".split(" ");
const ANIMALS = "Badger Bear Cat Deer Duck Fox Hedgehog Koala Otter Owl Panda Penguin Rabbit Seal Squirrel Whale".split(" ");
const pick = (words: string[]) => words[Math.floor(Math.random() * words.length)]!;
export const randomNickname = () => `${pick(MOODS)} ${pick(ANIMALS)}`;

/** Like Git's user.name: written into every commit. New visitors get a random one and can change it. */
export const nickname = {
  get(): string {
    let name = localStorage.getItem(NAME);
    if (!name) localStorage.setItem(NAME, (name = randomNickname()));
    return name;
  },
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

export function call(name: string, args: object = {}, key = visitorKey()): Promise<any> {
  const body = JSON.stringify({ call: name, args });
  return request("/api/store", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Creative-Git-Key": key },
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
