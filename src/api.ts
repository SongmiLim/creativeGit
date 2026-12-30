// The one object the screens use. Projects live on the server; generate() runs the AI steps from this tab.
import type { CriteriaState, Criterion, Decision, Judgment, ManageState, ProjectList, RepoState, Session, Verdict } from "./types";
import { decodeInBrowser, prepareAsset } from "./store/assets";
import { call, nickname, uploadAsset } from "./store/client";
import { engineClient } from "./store/engineClient";
import { generate, type GenerateRequest, recover } from "./store/generate";
import { localProjects, moveToServer } from "./store/local";
import { propose } from "./store/propose";
import { sessionMarkdown } from "./store/runlog";

export type { GenerateRequest };
export type CommitTarget = { message: string; branch: string; expectedTip: string | null; createBranch: boolean };

/** Where each open project keeps its images. Filled whenever a project is loaded. */
const imageBases = new Map<string, string>();
async function repo(state: Promise<RepoState>): Promise<RepoState> {
  const value = await state;
  imageBases.set(value.project.id, value.imageBase);
  return value;
}
async function readImage(projectId: string, assetId: string): Promise<Blob> {
  // "reload": the copy cached for an <img> may lack the headers that let a script read it.
  const response = await fetch(`${imageBases.get(projectId)}/${assetId}`, { cache: "reload" }).catch(() => null);
  if (!response?.ok) throw new Error("이미지를 불러오지 못했습니다. 다시 시도해 주세요.");
  return response.blob();
}
const upload = async (projectId: string, file: Blob) => uploadAsset(projectId, await prepareAsset(file, decodeInBrowser));

export const api = {
  status: engineClient.status,
  async projects(): Promise<ProjectList> {
    await recover();
    return call("projects");
  },
  createProject: (name: string) => repo(call("createProject", { name })),
  renameProject: (projectId: string, name: string) => repo(call("renameProject", { projectId, name })),
  deleteProject: (projectId: string): Promise<void> => call("deleteProject", { projectId }),
  setHidden: (projectId: string, hidden: boolean) => repo(call("setHidden", { projectId, hidden })),
  fork: (projectId: string) => repo(call("fork", { projectId })),
  localProjects,
  moveToServer: (id: string, onProgress: (done: number, total: number) => void) => moveToServer(id, nickname.get(), decodeInBrowser, onProgress),

  project: (projectId: string, everything = false) => repo(call("project", { projectId, everything })),
  checkout: (projectId: string, target: { branch: string } | { commitId: string }) => repo(call("checkout", { projectId, ...target })),
  createBranch: (projectId: string, name: string, commitId: string, checkout: boolean) => repo(call("createBranch", { projectId, name, commitId, checkout })),
  archiveBranch: (projectId: string, name: string) => repo(call("archiveBranch", { projectId, name })),
  restoreBranch: (projectId: string, name: string) => repo(call("restoreBranch", { projectId, name })),
  async commitImage(projectId: string, file: Blob, target: CommitTarget): Promise<{ commitId: string; state: RepoState }> {
    const assetId = await upload(projectId, file);
    return call("commitImage", { projectId, assetId, author: nickname.get(), ...target });
  },

  startSession: (projectId: string, incomingCommitId: string): Promise<Session> => call("startSession", { projectId, incomingCommitId }),
  session: (sessionId: string): Promise<Session> => call("session", { sessionId }),
  updateSession: (sessionId: string, patch: { userIntent?: string; selectedAttemptId?: string }): Promise<Session> => call("updateSession", { sessionId, ...patch }),
  abandon: (sessionId: string): Promise<Session> => call("abandon", { sessionId }),
  generate: (sessionId: string, request: GenerateRequest) => generate(sessionId, request, engineClient, decodeInBrowser, readImage),
  importCandidate: async (session: Pick<Session, "id" | "projectId">, file: Blob): Promise<Session> =>
    call("importCandidate", { sessionId: session.id, assetId: await upload(session.projectId, file) }),
  saveNote: (sessionId: string, attemptId: string, note: string): Promise<Session> => call("saveNote", { sessionId, attemptId, note }),
  cancelAttempt: (sessionId: string, attemptId: string): Promise<Session> => call("cancelAttempt", { sessionId, attemptId }),
  judge: (sessionId: string, attemptId: string, criterionId: string, judgment: Judgment | null): Promise<Session> => call("judge", { sessionId, attemptId, criterionId, judgment }),
  check: (sessionId: string, attemptId: string, criterionId: string, verdict: Verdict | null): Promise<Session> => call("check", { sessionId, attemptId, criterionId, verdict }),

  criteria: (): Promise<CriteriaState> => call("criteria"),
  addPersonal: (text: string, feedbackId?: string): Promise<CriteriaState> => call("addPersonal", { text, feedbackId, author: nickname.get() }),
  removePersonal: (id: string): Promise<CriteriaState> => call("removePersonal", { id }),
  // Only for the site owner:
  manage: (): Promise<ManageState> => call("manage"),
  saveCommon: (basedOn: number, criteria: (Omit<Criterion, "id"> & { id?: string })[], note: string): Promise<ManageState> => call("saveCommon", { basedOn, criteria, note, author: nickname.get() }),
  propose,
  decideProposal: (proposalId: string, decisions: Decision[]): Promise<ManageState> => call("decideProposal", { proposalId, decisions, author: nickname.get() }),

  approve: (sessionId: string, attemptId: string, message: string, newBranch: string | null): Promise<Session> =>
    call("approve", { sessionId, attemptId, message, author: nickname.get(), newBranch }),
};

function download(name: string, text: string, type: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}
/** Everyone's feedback as a table that Excel opens. */
export async function exportFeedback() {
  const { feedback } = await api.manage();
  const cell = (value: unknown) => {
    const text = String(value ?? "");
    return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`; // a leading ' stops Excel from running it as a formula
  };
  const rows = feedback.map((f) => [f.createdAt, f.author, f.person, f.text, f.kept ? "예" : "", f.request, f.source?.projectName, f.source?.attemptNumber, f.failed.join(", ")]);
  const head = ["날짜", "닉네임", "사람 번호", "피드백", "앞으로도 반영", "요청문", "프로젝트", "결과 번호", "고쳐야 함"];
  download("creative-git-feedback.csv", "\uFEFF" + [head, ...rows].map((row) => row.map(cell).join(",")).join("\r\n"), "text/csv");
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
  const [rubric, ...sessions] = await Promise.all([call("projectHistory", { projectId: id }), ...state.sessions.map((s) => api.session(s.id))] as const);
  download(`creative-git-project-${id.slice(0, 7)}.json`, json({ ...state, sessions, rubric }), "application/json");
}
