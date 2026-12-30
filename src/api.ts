// The one object the screens use. Data lives in this browser; only generate() reaches the server.
import { decodeInBrowser, loadAsset } from "./store/assets";
import { Database } from "./store/db";
import { loadDemoImage, seedDemo } from "./store/demo";
import { engineClient } from "./store/engineClient";
import { Merges } from "./store/merges";
import { Repository } from "./store/repository";
import { sessionMarkdown } from "./store/runlog";

async function open() {
  const db = await Database.open();
  const repo = new Repository(db, decodeInBrowser);
  if (!(await repo.projects()).length) await seedDemo(db, decodeInBrowser, loadDemoImage, true);
  void navigator.storage?.persist?.(); // asks the browser not to clear this data when space runs low
  return { db, repo, merges: new Merges(db, decodeInBrowser, engineClient) };
}

let opened: ReturnType<typeof open> | undefined;
const store = () => {
  opened ??= open().catch((error) => {
    opened = undefined; // let "Try again" really try again
    throw error;
  });
  return opened;
};

type Tail<T> = T extends (...args: infer A) => infer R ? { args: A; result: R } : never;
const viaRepo = <K extends keyof Repository>(name: K) =>
  async (...args: Tail<Repository[K]>["args"]): Promise<Awaited<Tail<Repository[K]>["result"]>> =>
    ((await store()).repo[name] as any)(...args);
const viaMerges = <K extends keyof Merges>(name: K) =>
  async (...args: Tail<Merges[K]>["args"]): Promise<Awaited<Tail<Merges[K]>["result"]>> =>
    ((await store()).merges[name] as any)(...args);

export const api = {
  status: engineClient.status,
  async projects() {
    const { repo, merges } = await store();
    await merges.recover();
    return repo.projects();
  },
  async resetDemo() {
    const { db, repo } = await store();
    return repo.state((await seedDemo(db, decodeInBrowser, loadDemoImage))!);
  },
  createProject: viaRepo("createProject"),
  project: viaRepo("state"),
  checkout: viaRepo("checkout"),
  createBranch: viaRepo("createBranch"),
  archiveBranch: viaRepo("archiveBranch"),
  restoreBranch: viaRepo("restoreBranch"),
  commitImage: viaRepo("commitImage"),

  startSession: viaMerges("start"),
  session: viaMerges("detail"),
  updateSession: viaMerges("update"),
  abandon: viaMerges("abandon"),
  generate: viaMerges("generate"),
  importCandidate: viaMerges("importCandidate"),
  saveNote: viaMerges("saveNote"),
  cancelAttempt: viaMerges("cancelAttempt"),
  judge: viaMerges("judge"),
  approve: viaMerges("approve"),
};

const urls = new Map<string, Promise<string>>();
/** An address for an <img>. Assets never change, so each is created once. */
export function assetUrl(id: string, thumb = false): Promise<string> {
  const key = `${id}${thumb ? ":thumb" : ""}`;
  let url = urls.get(key);
  if (!url) {
    url = store().then(async ({ db }) => {
      const asset = await loadAsset(db, id);
      return URL.createObjectURL(thumb ? asset.thumb : asset.blob);
    });
    url.catch(() => urls.delete(key));
    urls.set(key, url);
  }
  return url;
}

function download(name: string, text: string, type: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
const json = (value: unknown) => JSON.stringify(value, null, 2);

export async function exportSession(id: string, format: "json" | "md") {
  const session = await api.session(id);
  const name = `creative-git-session-${id.slice(0, 7)}.${format}`;
  if (format === "md") download(name, sessionMarkdown(session), "text/markdown");
  else download(name, json(session), "application/json");
}

export async function exportProject(id: string) {
  const state = await api.project(id, true); // the log keeps archived work
  const sessions = await Promise.all(state.sessions.map((s) => api.session(s.id)));
  download(`creative-git-project-${id.slice(0, 7)}.json`, json({ ...state, sessions }), "application/json");
}
