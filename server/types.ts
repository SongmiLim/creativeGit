// Shapes shared by the server and the screens.
import type { Criterion, LoopSpec, MergeConfig, ProposalConfig } from "./config.js";
import type { EvaluationRow, Question } from "./engine.js";
import type { Note } from "./loop.js";

export type { Criterion, EvaluationRow, LoopSpec, Note };

export type Commit = {
  id: string;
  assetId: string;
  parents: string[]; // merge commits: [A, B]
  message: string;
  author: string; // the name typed by its creator; not verified
  byOwner: boolean; // verified: made by the site owner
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

export type Project = {
  id: string;
  name: string;
  forkedFrom: string | null; // name of the original
  hidden: boolean; // by the site owner; only its creator and the owner still see it
  mine: boolean; // only then can it be changed
  byOwner: boolean;
};
/** One card on the first screen. */
export type ProjectCard = Project & { cover: string | null; author: string | null; branches: string[]; commitCount: number };
export type ProjectList = { projects: ProjectCard[]; isOwner: boolean };

export type RepoState = {
  project: Project;
  imageBase: string; // images are at <imageBase>/<asset id> and <asset id>-thumb
  head: { branch: string | null; commitId: string | null };
  branches: Branch[]; // without archived ones
  archived: Branch[];
  commits: Commit[]; // oldest first; only those a branch or HEAD leads to
  sessions: SessionSummary[]; // most recently used first
};

export type Judgment = "agree" | "disagree" | "unsure";
export type Verdict = EvaluationRow["verdict"];
export type FeedbackType = "correction" | "preference" | "new_requirement";

export type Feedback = {
  id: string;
  type: FeedbackType | "judgment" | "check"; // judgment: on an AI verdict. check: the person's own verdict on a criterion
  criterionId: string | null;
  judgment: Judgment | null;
  verdict?: Verdict | null; // check only; null takes it back
  text: string;
  author?: string; // name typed by the writer; missing on entries from before 2026-12-31
  createdAt: string;
};

export type Evaluation = { rubricVersion: string; evaluatorModel: string; isMock: boolean; rows: EvaluationRow[];
  criteria?: Question[]; // what was asked; missing on demo evaluations from before the AI check
  judges?: Judge[] }; // each judge's own answers; `rows` holds the lowest score of each criterion
export type Judge = { name: string; model: string; rows: EvaluationRow[]; error?: string }; // error: this judge did not answer
/** Kept in `parameters.auto` of an attempt that the AI check asked for, not a person. */
export type Auto = { first: string; round: number }; // first: the attempt that started the loop

export type Mode = "mock" | "live";

/** One try at a merge, with everything needed to explain or repeat it. */
export type Attempt = {
  id: string;
  number: number;
  mode: "initial" | "regenerate" | "revise" | "import";
  status: "running" | "succeeded" | "failed" | "cancelled";
  parentAttemptId: string | null; // candidate it continues from; null = made from A and B
  repeatedAttemptId: string | null; // attempt whose conditions were reused
  userIntent: string; // the request as it was at this moment
  usedFeedbackIds: string[];
  inputAssetIds: string[]; // in the order given to the model
  config: MergeConfig | null; // full workflow, prompt and rubric contents
  assetId: string | null;
  isMock: boolean;
  model: string | null;
  parameters: Record<string, unknown> | null; // of the generator, plus the chosen `base`
  seed: number | null;
  actualPrompt: string | null;
  plan: Record<string, unknown> | null;
  cost: number | null; // USD; null = unknown
  durationMs: number | null;
  error: string | null;
  draftNote: string;
  createdAt: string;
  evaluation: Evaluation | null;
  feedback: Feedback[]; // append-only
};

type SourceCommit = { id: string; assetId: string; message: string };

export type Session = {
  id: string;
  projectId: string;
  base: SourceCommit;
  incoming: SourceCommit;
  startBranch: string | null;
  startTip: string;
  userIntent: string;
  status: SessionStatus;
  selectedAttemptId: string | null;
  mergedCommitId: string | null;
  createdAt: string;
  updatedAt: string;
  currentBranchProblem: string | null; // why "current branch" is unavailable
  attempts: Attempt[];
};

// --- criteria ---

/** One sentence a person wants applied every time. Belongs to the browser that added it. */
export type PersonalCriterion = { id: string; text: string; author: string; feedbackId: string | null; createdAt: string };
export type CriteriaState = { common: Criterion[]; personal: PersonalCriterion[]; isOwner: boolean };
/** Kept in `parameters.criteria` of an attempt: exactly what was sent. */
export type UsedCriterion = { id: string; label: string; text: string; personal: boolean;
  definition?: string; requirement?: Criterion["requirement"] }; // for the AI check; missing on attempts from before it

export type RubricVersion = {
  number: number;
  criteria: Criterion[];
  note: string;
  author: string; // empty for the default set
  proposalId: string | null;
  createdAt: string; // empty while the default set is only shown, not stored
};
export type ProposalItem = {
  label: string;
  definition: string;
  requirement: "hard" | "soft";
  reason: string;
  replaces: string | null; // id of the criterion it would replace
  prompt: string; // the sentence for the image model
  feedbackIds: string[]; // the evidence
};
/** Feedback about the same kind of problem, as sorted by the AI. */
export type FeedbackGroup = { problem: string; feedbackIds: string[]; coveredBy: string | null }; // id of a criterion that catches it
/** The person's answer to one item. The wording may differ from the proposal. */
export type Decision = { accepted: boolean; label: string; definition: string; requirement: "hard" | "soft"; prompt: string; reason: string };
export type Proposal = {
  id: string;
  basedOn: number;
  feedbackIds: string[]; // everything the AI was given
  groups: FeedbackGroup[];
  items: ProposalItem[];
  decisions: Decision[] | null; // null until a person has decided
  isMock: boolean;
  model: string | null;
  config: ProposalConfig | null;
  actualPrompt: string | null;
  error: string | null;
  durationMs: number | null;
  createdAt: string;
};
export type FeedbackEntry = {
  id: string;
  type: FeedbackType;
  text: string;
  author: string | null;
  createdAt: string;
  request: string;
  failed: string[]; // criteria the person marked as not met on that result
  kept: boolean; // the writer wants it applied from now on
  person: number; // same number = same browser
  source: { projectId: string; projectName: string; sessionId: string; attemptNumber: number; assetId: string | null } | null; // null: a personal criterion typed directly
};
/** Overview of the common criteria. Anyone can change them; only the site owner also gets what is private. */
export type ManageState = {
  versions: RubricVersion[]; // of the common criteria, oldest first; the last one is in use
  proposals: Proposal[];
  feedback: FeedbackEntry[];
  checks: Record<string, Record<Verdict, number>>; // by criterion id
  isOwner: boolean;
};

export type ModeInfo = { workflow: string; inputMaxSide: number; model: string; loop?: LoopSpec | null };
/** GET /api/status. `live` is null when the server has no AI credentials. */
export type AppStatus = { mock: ModeInfo; live: ModeInfo | null };
