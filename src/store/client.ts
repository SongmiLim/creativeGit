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

const DOING = "하품하는 졸린 꼬물거리는 뒹구는 춤추는 콧노래하는 기지개켜는 몽글몽글한 말랑한 폭신한 수줍은 느긋한 반짝이는 통통한 멍때리는 산책하는 간식먹는 배고픈 엉뚱한 포근한".split(" ");
const WHO = "세이지 바질 민트 수달 고슴도치 아기곰 너구리 햄스터 펭귄 토끼 오리 다람쥐 감자 고구마 만두 찹쌀떡 푸딩 마시멜로 버섯 구름".split(" ");
const pick = (words: string[]) => words[Math.floor(Math.random() * words.length)]!;
export const randomNickname = () => `${pick(DOING)} ${pick(WHO)}`;

/** Like Git's user.name: written into every commit. New visitors get a random one and can change it. */
export const nickname = {
  get(): string {
    let name = localStorage.getItem(NAME);
    if (!name) localStorage.setItem(NAME, (name = randomNickname()));
    return name;
  },
  set: (name: string) => localStorage.setItem(NAME, name.trim()),
};

const COPIES = "creative-git-copies"; // project of someone else -> this browser's own version of it
export const ownVersions = {
  get: (projectId: string): string | undefined => JSON.parse(localStorage.getItem(COPIES) ?? "{}")[projectId],
  set: (projectId: string, copyId: string) => localStorage.setItem(COPIES, JSON.stringify({ ...JSON.parse(localStorage.getItem(COPIES) ?? "{}"), [projectId]: copyId })),
};

// --- requests --------------------------------------------------------------------

async function readLines(response: Response, onLine?: (line: any) => void): Promise<any> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  let last: any = null;
  for (;;) {
    const { done, value = "" } = await reader.read();
    const parts = (rest + value).split("\n");
    rest = parts.pop()!;
    for (const part of parts) onLine?.((last = JSON.parse(part)));
    if (done) return last?.judge ? null : last; // cut off before the result
  }
}

/** `onLine` hears every line of an answer that comes in lines; the last one is returned. */
export async function request(path: string, init?: RequestInit, onLine?: (line: any) => void): Promise<any> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new AppError("offline", "서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.");
  }
  const inLines = response.ok && response.headers.get("content-type")?.startsWith("application/x-ndjson");
  const data = await (inLines ? readLines(response, onLine) : response.json()).catch(() => null);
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
