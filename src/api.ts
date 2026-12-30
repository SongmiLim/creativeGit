// The one object the screens use. Projects live on the server; generate() runs the AI steps from this tab.
import type { CriteriaState, Criterion, Decision, FeedbackEntry, Judgment, ManageState, ProjectList, RepoState, Session, Verdict } from "./types";
import { decodeInBrowser, prepareAsset } from "./store/assets";
import { call, nickname, uploadAsset } from "./store/client";
import { engineClient } from "./store/engineClient";
import { generate, type GenerateRequest, recover } from "./store/generate";
import { localProjects, moveToServer } from "./store/local";
import { propose } from "./store/propose";
import { attemptTable, criteriaTable, csv, feedbackTable, markdown, projectMarkdown, sessionMarkdown } from "./store/runlog";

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
  feedback: (): Promise<{ feedback: FeedbackEntry[]; isOwner: boolean }> => call("feedback"),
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
export type ExportFormat = "csv" | "json" | "md";
const TYPES = { csv: "text/csv", json: "application/json", md: "text/markdown" };
/** Only the chosen format is made. */
const save = (name: string, format: ExportFormat, make: Record<ExportFormat, () => unknown>) => {
  const content = make[format]();
  download(`creative-git-${name}.${format}`, format === "json" ? JSON.stringify(content, null, 2) : (content as string), TYPES[format]);
};

export async function exportFeedback(format: ExportFormat) {
  const { feedback, isOwner } = await api.feedback();
  const table = feedbackTable(feedback, isOwner);
  save("feedback", format, { csv: () => csv(table), json: () => feedback, md: () => markdown("모두의 피드백", table) });
}

export async function exportCriteria(format: ExportFormat) {
  const { common } = await api.criteria();
  const table = criteriaTable(common);
  save("criteria", format, { csv: () => csv(table), json: () => common, md: () => markdown("공통 기준", table) });
}

export async function exportSession(id: string, format: ExportFormat) {
  const session = await api.session(id);
  save(`merge-${id.slice(0, 7)}`, format, { csv: () => csv(attemptTable([session])), json: () => session, md: () => sessionMarkdown(session) });
}

export async function exportProject(id: string, format: ExportFormat) {
  const state = await api.project(id, true); // the log keeps archived work
  const [rubric, ...sessions] = await Promise.all([call("projectHistory", { projectId: id }), ...state.sessions.map((s) => api.session(s.id))] as const);
  save(`project-${id.slice(0, 7)}`, format, { csv: () => csv(attemptTable(sessions)), json: () => ({ ...state, sessions, rubric }), md: () => projectMarkdown(state, sessions) });
}
