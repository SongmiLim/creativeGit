// Shapes returned by the backend. Keep in step with repository.py and merge/controller.py.

export type Commit = {
  id: string;
  assetId: string;
  parents: string[]; // merge commits: [A, B]
  message: string;
  createdAt: string;
  mergeSessionId: string | null;
  acceptedAttemptId: string | null;
};

export type Branch = { name: string; commitId: string | null };

export type SessionStatus = "draft" | "running" | "review" | "error" | "approved" | "cancelled";

export type SessionSummary = {
  id: string;
  baseCommitId: string;
  incomingCommitId: string;
  status: SessionStatus;
  userIntent: string;
  attemptCount: number;
};

export type Project = { id: string; name: string; isDemo: boolean };

export type RepoState = {
  project: Project;
  head: { branch: string | null; commitId: string | null };
  branches: Branch[];
  commits: Commit[]; // oldest first
  sessions: SessionSummary[]; // most recently used first
};

export type Judgment = "agree" | "disagree" | "unsure";
export type FeedbackType = "correction" | "preference" | "new_requirement";

export type Feedback = {
  id: string;
  type: FeedbackType | "judgment";
  criterionId: string | null;
  judgment: Judgment | null;
  humanScore: number | null;
  text: string;
  createdAt: string;
};

export type EvaluationRow = {
  criterionId: string;
  verdict: "pass" | "needs_revision" | "uncertain";
  score?: number;
  evidence: string;
  suggestedChange?: string;
};

export type Attempt = {
  id: string;
  number: number;
  mode: "initial" | "regenerate" | "revise" | "import";
  status: "running" | "succeeded" | "failed" | "cancelled";
  parentAttemptId: string | null;
  repeatedAttemptId: string | null;
  userIntent: string;
  usedFeedbackIds: string[];
  assetId: string | null;
  isMock: boolean;
  model: string | null;
  actualPrompt: string | null;
  plan: unknown;
  cost: number | null;
  durationMs: number | null;
  error: string | null;
  draftNote: string;
  createdAt: string;
  workflowVersion: string | null;
  promptVersion: string | null;
  rubric: { version: string; criteria: { id: string; label: string; definition: string }[] } | null;
  evaluation: { rubricVersion: string; evaluatorModel: string; isMock: boolean; rows: EvaluationRow[] } | null;
  feedback: Feedback[];
};

type SourceCommit = { id: string; assetId: string; message: string };

export type Session = {
  id: string;
  projectId: string;
  base: SourceCommit;
  incoming: SourceCommit;
  startBranch: string | null;
  userIntent: string;
  status: SessionStatus;
  selectedAttemptId: string | null;
  mergedCommitId: string | null;
  currentBranchProblem: string | null; // why "current branch" is unavailable
  attempts: Attempt[];
};

export type AppStatus = { workflow: string; mock: boolean };
