import type { AppStatus, FeedbackType, Judgment, Project, RepoState, Session } from "./types";

export class ApiError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body && !form ? { "Content-Type": "application/json" } : undefined,
      body: form ? body : body ? JSON.stringify(body) : undefined,
      keepalive: method === "PATCH", // lets the last draft save finish while the page closes
    });
  } catch {
    throw new ApiError("Cannot reach the local server. Is it running?", "offline");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(data?.message ?? `Server error (${response.status}).`, data?.code ?? "server");
  }
  return data as T;
}

const imageForm = (file: File, fields: Record<string, string> = {}) => {
  const form = new FormData();
  form.append("image", file);
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return form;
};

export const api = {
  status: () => request<AppStatus>("GET", "/status"),
  projects: () => request<Project[]>("GET", "/projects"),
  createProject: (name: string) => request<RepoState>("POST", "/projects", { name }),
  resetDemo: () => request<RepoState>("POST", "/demo/reset"),
  project: (id: string) => request<RepoState>("GET", `/projects/${id}`),
  checkout: (id: string, target: { branch: string } | { commitId: string }) =>
    request<RepoState>("POST", `/projects/${id}/checkout`, target),
  createBranch: (id: string, name: string, commitId: string, checkout: boolean) =>
    request<RepoState>("POST", `/projects/${id}/branches`, { name, commitId, checkout }),
  commitImage: (
    id: string,
    file: File,
    target: { message: string; branch: string; expectedTip: string | null; createBranch: boolean },
  ) =>
    request<{ commitId: string; state: RepoState }>(
      "POST",
      `/projects/${id}/commits`,
      imageForm(file, {
        message: target.message,
        branch: target.branch,
        expectedTip: target.expectedTip ?? "",
        createBranch: String(target.createBranch),
      }),
    ),

  startSession: (projectId: string, incomingCommitId: string) =>
    request<Session>("POST", `/projects/${projectId}/sessions`, { incomingCommitId }),
  session: (id: string) => request<Session>("GET", `/sessions/${id}`),
  updateSession: (id: string, patch: { userIntent?: string; selectedAttemptId?: string }) =>
    request<Session>("PATCH", `/sessions/${id}`, patch),
  abandon: (id: string) => request<Session>("POST", `/sessions/${id}/abandon`),
  generate: (
    id: string,
    body: {
      mode: "initial" | "regenerate" | "revise";
      sourceAttemptId?: string;
      feedback?: string;
      feedbackType?: FeedbackType;
    },
  ) => request<Session>("POST", `/sessions/${id}/attempts`, body),
  importCandidate: (id: string, file: File) =>
    request<Session>("POST", `/sessions/${id}/attempts/import`, imageForm(file)),
  saveNote: (id: string, attemptId: string, draftNote: string) =>
    request<Session>("PATCH", `/sessions/${id}/attempts/${attemptId}`, { draftNote }),
  cancelAttempt: (id: string, attemptId: string) =>
    request<Session>("POST", `/sessions/${id}/attempts/${attemptId}/cancel`),
  judge: (id: string, attemptId: string, criterionId: string, judgment: Judgment | null) =>
    request<Session>("POST", `/sessions/${id}/attempts/${attemptId}/judgments`, { criterionId, judgment }),
  approve: (id: string, attemptId: string, message: string, newBranch: string | null) =>
    request<Session>("POST", `/sessions/${id}/approve`, { attemptId, message, newBranch }),
};

export const assetUrl = (id: string, thumb = false) => `/api/assets/${id}${thumb ? "?thumb=true" : ""}`;
