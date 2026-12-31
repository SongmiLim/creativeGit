// Merge sessions: attempts, feedback, approval. Records what the engine did.
//
// The browser runs the AI steps (POST /api/merge, /api/evaluate) and reports back here: `begin`
// before, `record` after. Neither touches commits or branches. Only `approve` does.
import type { Base } from "../config.js";
import { grade, notesFrom } from "../loop.js";
import type { Attempt, Auto, Criterion, FeedbackType, Judgment, Note, Session, UsedCriterion, Verdict } from "../types.js";
import { type Database, find, insert, newId, notFound, now, read, refuse, type Tx, update } from "./db.js";
import {
  addBranch, addCommit, checkAuthor, editProject, getBranch, getCommit, headCommitId, moveBranch, type ProjectRow, requireAsset, setHead, viewProject, type Visitor,
} from "./repository.js";
import { chosen, commonCriteria } from "./rubrics.js";

export const MAX_TEXT = 4000;
const MAX_ATTEMPTS = 100; // per session
const MAX_SESSIONS = 200; // per project
const MAX_USED = { entries: 20, characters: 8000 }; // feedback sent with one attempt; the oldest is left out first

type SessionRow = Omit<Session, "base" | "incoming" | "currentBranchProblem" | "attempts"> & { baseCommitId: string; incomingCommitId: string };
type AttemptRow = Attempt & { projectId: string; sessionId: string };

function checkText(text: string): string {
  if (text.length > MAX_TEXT) throw refuse("text_too_long", `글은 ${MAX_TEXT}자까지 쓸 수 있습니다.`, 400);
  return text;
}

async function getSession(tx: Tx, id: string): Promise<SessionRow> {
  const [session] = await find<SessionRow>(tx, "sessions", { id });
  if (!session) throw notFound("병합 기록");
  return session;
}

/** Holds the session's project first, so everything read afterwards is current. */
async function editSession(tx: Tx, who: Visitor, id: string): Promise<{ session: SessionRow; project: ProjectRow }> {
  const project = await editProject(tx, who, (await getSession(tx, id)).projectId);
  return { session: await getSession(tx, id), project };
}

async function openSession(tx: Tx, who: Visitor, id: string) {
  const found = await editSession(tx, who, id);
  const { status } = found.session;
  if (status === "approved" || status === "cancelled") throw refuse("session_closed", `이미 ${status === "approved" ? "완료한" : "그만둔"} 합치기입니다.`);
  return found;
}

async function idleSession(tx: Tx, who: Visitor, id: string) {
  const found = await openSession(tx, who, id);
  if (found.session.status === "running") throw refuse("already_running", "이미 결과를 만드는 중입니다.");
  return found;
}

async function getAttempt(tx: Tx, sessionId: string, id: string): Promise<AttemptRow> {
  const [attempt] = await find<AttemptRow>(tx, "attempts", { sessionId, id });
  if (!attempt) throw notFound("시도");
  return attempt;
}

const attemptsOf = (tx: Tx, sessionId: string) => find<AttemptRow>(tx, "attempts", { sessionId }, "order by number");
const putSession = (tx: Tx, id: string, changes: Partial<SessionRow>) => update(tx, "sessions", { id }, { ...changes, updatedAt: now() });
const putAttempt = (tx: Tx, id: string, changes: Partial<AttemptRow>) => update(tx, "attempts", { id }, changes);

async function addAttempt(
  tx: Tx, session: SessionRow, fields: Pick<Attempt, "mode" | "status" | "userIntent"> & Partial<Attempt>,
): Promise<string> {
  const number = (await attemptsOf(tx, session.id)).length + 1;
  if (number > MAX_ATTEMPTS) throw refuse("too_many", `한 번 합칠 때 ${MAX_ATTEMPTS}번까지 시도할 수 있습니다.`);
  const id = fields.id ?? newId();
  await insert(tx, "attempts", {
    usedFeedbackIds: [], inputAssetIds: [], isMock: false, draftNote: "", createdAt: now(), feedback: [],
    ...fields, id, number, sessionId: session.id, projectId: session.projectId,
  });
  return id;
}

/** Why the merge may not go into the starting branch, or null if it may. */
async function currentBranchProblem(tx: Tx, session: SessionRow, project: ProjectRow): Promise<string | null> {
  const name = session.startBranch;
  if (!name) return "브랜치가 이어지지 않은 버전에서 시작한 합치기입니다.";
  if (project.headBranch !== name) return `현재 브랜치가 ${name}에서 다른 곳으로 바뀌었습니다.`;
  if ((await getBranch(tx, session.projectId, name)).commitId !== session.startTip) return `합치기를 시작한 뒤 ${name}에 새 버전이 생겼습니다.`;
  return null;
}

export type BeginRequest = {
  attemptId: string; // chosen by the browser, which marks it as its own before asking
  /**
   * initial:    the current request, from A and B, without feedback
   * regenerate: the recorded request, images and feedback of `sourceAttemptId` again
   * revise:     the current request plus feedback. From A and B again with all feedback of this
   *             session, or with `continueFrom` from `sourceAttemptId` with only the new feedback
   */
  mode: "initial" | "regenerate" | "revise";
  sourceAttemptId?: string; // revise: the attempt the feedback is about
  base?: Base; // ignored by regenerate, which repeats the recorded one
  continueFrom?: boolean;
  criteria?: string[]; // ids switched on, common and personal; ignored by regenerate, like the base
  feedback?: string;
  feedbackType?: FeedbackType;
  author?: string; // of the feedback
};
/** What the engine needs for this attempt. */
export type Job = { base: Base; inputAssetIds: string[]; // the base first
  userIntent: string; feedback: string[]; // of the person
  notes: string[]; // of the AI check
  criteria: UsedCriterion[]; sequence: number; session: Session };

/** What the browser may report about an attempt it ran. */
export type Outcome = Partial<
  Pick<Attempt, "assetId" | "isMock" | "model" | "parameters" | "seed" | "actualPrompt" | "plan" | "cost" | "config" | "evaluation" | "error" | "durationMs">
>;

const written = (attempts: AttemptRow[]) =>
  attempts.flatMap((a) => a.feedback).filter((f) => f.type !== "judgment" && f.type !== "check").sort((a, b) => a.createdAt.localeCompare(b.createdAt));

const autoOf = (a: Attempt) => a.parameters?.auto as Auto | undefined;
const notesOf = (a: Attempt) => (a.parameters?.notes as Note[] | undefined) ?? [];
/** The finished images of the loop this attempt belongs to, oldest first. */
const roundsOf = (attempts: AttemptRow[], attempt: AttemptRow) => {
  const first = autoOf(attempt)?.first ?? attempt.id;
  return attempts.filter((a) => a.status === "succeeded" && (a.id === first || autoOf(a)?.first === first));
};
const gradeOf = (a: Attempt) => (a.evaluation && a.config?.workflow.loop ? grade(a.evaluation, a.config.workflow.loop) : null);
/** Passed ones first, then by score. Equal ones: the earlier. */
const best = (rounds: AttemptRow[]) => {
  const value = (a: AttemptRow) => { const g = gradeOf(a); return g ? g.percent + (g.passed ? 1000 : 0) : -1; };
  return rounds.reduce<AttemptRow | undefined>((top, a) => (top && value(top) >= value(a) ? top : a), undefined);
};

/** The newest feedback that fits, oldest first. */
function latest(entries: Attempt["feedback"]) {
  let characters = 0;
  const from = entries.findLastIndex((f, i) => entries.length - i > MAX_USED.entries || (characters += f.text.length) > MAX_USED.characters);
  return entries.slice(from + 1);
}

export class Merges {
  constructor(private db: Database, private starter: Criterion[]) {}

  // --- session --------------------------------------------------------------

  async start(who: Visitor, projectId: string, incomingCommitId: string): Promise<Session> {
    const id = await this.db.transaction(async (tx) => {
      const project = await editProject(tx, who, projectId);
      await getCommit(tx, projectId, incomingCommitId);
      const base = await headCommitId(tx, project);
      if (!base) throw refuse("no_commit", "먼저 이미지를 추가해 주세요.");
      if (base === incomingCommitId) throw refuse("same_commit", "현재 버전이 아닌 다른 이미지를 골라 주세요.");
      if ((await find(tx, "sessions", { projectId })).length >= MAX_SESSIONS) throw refuse("too_many", `한 프로젝트에서 ${MAX_SESSIONS}번까지 합칠 수 있습니다.`);
      const session = {
        id: newId(), projectId, baseCommitId: base, incomingCommitId, startBranch: project.headBranch, startTip: base,
        userIntent: "", status: "draft", createdAt: now(), updatedAt: now(),
      };
      await insert(tx, "sessions", session);
      return session.id;
    });
    return this.detail(who, id);
  }

  async update(who: Visitor, sessionId: string, patch: { userIntent?: string; selectedAttemptId?: string }): Promise<Session> {
    await this.db.transaction(async (tx) => {
      await openSession(tx, who, sessionId);
      if (patch.userIntent !== undefined) checkText(patch.userIntent);
      if (patch.selectedAttemptId !== undefined) await getAttempt(tx, sessionId, patch.selectedAttemptId);
      await putSession(tx, sessionId, patch);
    });
    return this.detail(who, sessionId);
  }

  async abandon(who: Visitor, sessionId: string): Promise<Session> {
    await this.db.transaction(async (tx) => {
      await idleSession(tx, who, sessionId);
      await putSession(tx, sessionId, { status: "cancelled" });
    });
    return this.detail(who, sessionId);
  }

  // --- attempts -------------------------------------------------------------

  /** Records that an attempt starts, before anything is spent on it. */
  async begin(who: Visitor, sessionId: string, request: BeginRequest): Promise<Job> {
    const job = await this.db.transaction(async (tx) => {
      const { session } = await idleSession(tx, who, sessionId);
      const { mode, attemptId } = request;
      const source = request.sourceAttemptId ? await getAttempt(tx, sessionId, request.sourceAttemptId) : null;
      let base = request.base ?? "A";
      let userIntent = session.userIntent.trim();
      let parentAttemptId: string | null = null;
      let repeatedAttemptId: string | null = null;
      let usedFeedbackIds: string[] = [];
      let notes: Note[] = [];
      let criteria = mode === "regenerate" ? [] : await chosen(tx, who, this.starter, request.criteria ?? [], base);
      if (mode !== "initial" && !source) throw refuse("source_required", "먼저 시도를 골라 주세요.", 400);
      if (mode === "regenerate") {
        if (source!.mode === "import") throw refuse("nothing_to_repeat", "가져온 이미지는 피드백을 적어야 다시 만들 수 있습니다.");
        ({ userIntent, parentAttemptId, usedFeedbackIds } = source!);
        base = (source!.parameters?.base as Base | undefined) ?? "A"; // attempts from before the choice existed
        criteria = (source!.parameters?.criteria as UsedCriterion[] | undefined) ?? [];
        notes = notesOf(source!);
        repeatedAttemptId = source!.id;
      } else if (mode === "revise") {
        const text = checkText(request.feedback?.trim() ?? "");
        if (source!.status !== "succeeded") throw refuse("no_candidate", "완성된 결과를 골라 주세요.");
        const earlier = request.continueFrom ? [] : written(await attemptsOf(tx, sessionId));
        if (!text && !earlier.length) throw refuse("feedback_required", "피드백을 적어 주세요.", 400);
        const entry = { id: newId(), type: request.feedbackType ?? "correction", criterionId: null, judgment: null, text, ...(request.author?.trim() && { author: checkAuthor(request.author) }), createdAt: now() };
        if (text) await putAttempt(tx, source!.id, { draftNote: "", feedback: [...source!.feedback, entry] });
        if (request.continueFrom) parentAttemptId = source!.id;
        usedFeedbackIds = latest(text ? [...earlier, entry] : earlier).map((f) => f.id);
      }
      if (!userIntent) throw refuse("intent_required", "A와 B를 어떻게 합칠지 적어 주세요.", 400);

      const a = (await getCommit(tx, session.projectId, session.baseCommitId)).assetId;
      const b = (await getCommit(tx, session.projectId, session.incomingCommitId)).assetId;
      const inputAssetIds = [
        ...(base === "B" ? [b, a] : [a, b]),
        ...(parentAttemptId ? [(await getAttempt(tx, sessionId, parentAttemptId)).assetId!] : []),
      ];
      return this.run(tx, session, { id: attemptId, mode, userIntent, parentAttemptId, repeatedAttemptId, usedFeedbackIds, inputAssetIds, parameters: { base, criteria, ...(notes.length && { notes }) } });
    });
    return { ...job, session: await this.detail(who, sessionId) };
  }

  /** Records a running attempt and returns what the engine needs for it. */
  private async run(tx: Tx, session: SessionRow, fields: Pick<Attempt, "id" | "mode" | "userIntent" | "usedFeedbackIds" | "inputAssetIds"> & Partial<Attempt>): Promise<Omit<Job, "session">> {
    const attempts = await attemptsOf(tx, session.id);
    const all = attempts.flatMap((a) => a.feedback);
    await addAttempt(tx, session, { ...fields, status: "running" });
    await putSession(tx, session.id, { status: "running", selectedAttemptId: fields.id });
    const { base, criteria, notes = [] } = fields.parameters as { base: Base; criteria: UsedCriterion[]; notes?: Note[] };
    return {
      base, criteria, inputAssetIds: fields.inputAssetIds, userIntent: fields.userIntent, notes: notes.map((n) => n.text),
      feedback: fields.usedFeedbackIds.map((id) => all.find((f) => f.id === id)!.text),
      sequence: attempts.filter((a) => a.status === "succeeded" && a.mode !== "import").length,
    };
  }

  /** After an attempt ended: shows the best image of its loop, or the error if there is none. */
  private async settle(tx: Tx, sessionId: string, attemptId: string) {
    const attempts = await attemptsOf(tx, sessionId);
    const shown = best(roundsOf(attempts, attempts.find((a) => a.id === attemptId)!));
    await putSession(tx, sessionId, shown ? { status: "review", selectedAttemptId: shown.id } : { status: "error" });
  }

  /**
   * Stores the AI check of an image and ends its attempt. If the image is below the bar, the next try
   * starts in the same step, from the same images, with the reasons as notes. The loop stops when an
   * image passes or after `maxRetries`; a worse try does not end it, since results vary by chance. Nothing is approved here.
   */
  async advance(who: Visitor, sessionId: string, attemptId: string, outcome: Pick<Outcome, "evaluation" | "error" | "durationMs">, nextAttemptId: string): Promise<{ job: Job | null }> {
    const job = await this.db.transaction(async (tx) => {
      const { session } = await editSession(tx, who, sessionId);
      const current = await getAttempt(tx, sessionId, attemptId);
      if ((current.status !== "running" && current.status !== "cancelled") || !current.assetId || current.evaluation) throw refuse("already_finished", "이미 끝난 시도입니다.");
      const stopped = current.status === "cancelled";
      await putAttempt(tx, attemptId, { ...outcome, ...(!stopped && { status: "succeeded" }) });
      if (stopped) return null;
      const attempts = await attemptsOf(tx, sessionId);
      const done = attempts.find((a) => a.id === attemptId)!;
      const loop = done.config?.workflow.loop;
      const result = gradeOf(done);
      const { first, round } = autoOf(done) ?? { first: attemptId, round: 0 };
      const notes = done.evaluation ? notesFrom(done.evaluation, notesOf(done)) : [];
      const again = loop && result && !result.passed && round < loop.maxRetries && attempts.length < MAX_ATTEMPTS;
      if (!again) {
        await this.settle(tx, sessionId, attemptId);
        return null;
      }
      const { userIntent, parentAttemptId, usedFeedbackIds, inputAssetIds } = done;
      const { base = "A", criteria = [] } = done.parameters ?? {};
      return this.run(tx, session, { id: nextAttemptId, mode: "revise", userIntent, parentAttemptId, usedFeedbackIds, inputAssetIds, parameters: { base, criteria, ...(notes.length && { notes }), auto: { first, round: round + 1 } } });
    });
    return { job: job && { ...job, session: await this.detail(who, sessionId) } };
  }

  /**
   * Stores what the engine returned; `finalStatus` also ends the attempt. A cancelled attempt keeps
   * that status, but its results are still recorded. A finished one can no longer be changed.
   */
  async record(who: Visitor, sessionId: string, attemptId: string, outcome: Outcome, finalStatus?: "succeeded" | "failed"): Promise<Session> {
    await this.db.transaction(async (tx) => {
      const { session } = await editSession(tx, who, sessionId);
      const current = await getAttempt(tx, sessionId, attemptId);
      if (current.mode === "import" || (current.status !== "running" && current.status !== "cancelled")) {
        throw refuse("already_finished", "이미 끝난 시도입니다.");
      }
      if (outcome.assetId) {
        if (current.assetId) throw refuse("already_finished", "이미 이미지가 있는 시도입니다.");
        await requireAsset(tx, session.projectId, outcome.assetId);
      }
      const finishes = finalStatus && current.status === "running";
      if (finishes && finalStatus === "succeeded" && !(outcome.assetId ?? current.assetId)) throw refuse("no_image", "완성된 시도에는 이미지가 필요합니다.", 400);
      await putAttempt(tx, attemptId, {
        ...outcome, ...(outcome.parameters && { parameters: { ...outcome.parameters, ...current.parameters } }), ...(finishes && { status: finalStatus }),
      });
      if (finishes) await this.settle(tx, sessionId, attemptId);
    });
    return this.detail(who, sessionId);
  }

  /**
   * Ends an attempt whose tab was closed. The browser that started it asks for this. It is never
   * rerun by itself, because the call may already have used AI quota.
   */
  async recover(who: Visitor, sessionId: string, attemptId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await editSession(tx, who, sessionId);
      const attempt = await getAttempt(tx, sessionId, attemptId);
      if (attempt.status !== "running") return;
      const hasImage = attempt.assetId !== null;
      await putAttempt(tx, attemptId, {
        status: hasImage ? "succeeded" : "failed",
        error: hasImage ? "평가가 끝나기 전에 페이지가 닫혔습니다. 이미지는 저장됐습니다." : "생성이 끝나기 전에 페이지가 닫혔습니다.",
      });
      await this.settle(tx, sessionId, attemptId);
    });
  }

  async cancelAttempt(who: Visitor, sessionId: string, attemptId: string): Promise<Session> {
    await this.db.transaction(async (tx) => {
      await editSession(tx, who, sessionId);
      if ((await getAttempt(tx, sessionId, attemptId)).status !== "running") throw refuse("not_running", "이미 끝난 시도입니다.");
      await putAttempt(tx, attemptId, { status: "cancelled" });
      const attempts = await attemptsOf(tx, sessionId);
      const shown = best(roundsOf(attempts, attempts.find((a) => a.id === attemptId)!)); // stopped during a retry: the images before it count
      const hasCandidate = attempts.some((a) => a.status === "succeeded");
      await putSession(tx, sessionId, { status: hasCandidate ? "review" : "draft", ...(shown && { selectedAttemptId: shown.id }) });
    });
    return this.detail(who, sessionId);
  }

  async importCandidate(who: Visitor, sessionId: string, assetId: string): Promise<Session> {
    await this.db.transaction(async (tx) => {
      const { session } = await idleSession(tx, who, sessionId);
      await requireAsset(tx, session.projectId, assetId);
      const id = await addAttempt(tx, session, { mode: "import", status: "succeeded", userIntent: session.userIntent, assetId });
      await putSession(tx, sessionId, { status: "review", selectedAttemptId: id });
    });
    return this.detail(who, sessionId);
  }

  async saveNote(who: Visitor, sessionId: string, attemptId: string, draftNote: string): Promise<Session> {
    checkText(draftNote);
    await this.db.transaction(async (tx) => {
      await openSession(tx, who, sessionId);
      await getAttempt(tx, sessionId, attemptId);
      await putAttempt(tx, attemptId, { draftNote });
    });
    return this.detail(who, sessionId);
  }

  /** Changing one's mind adds an entry; the latest one counts. `null` means "not reviewed". */
  async judge(who: Visitor, sessionId: string, attemptId: string, criterionId: string, judgment: Judgment | null): Promise<Session> {
    await this.db.transaction(async (tx) => {
      await openSession(tx, who, sessionId);
      const attempt = await getAttempt(tx, sessionId, attemptId);
      if (![...(attempt.evaluation?.criteria ?? []), ...(attempt.config?.rubric?.criteria ?? [])].some((c) => c.id === criterionId)) throw notFound("평가 항목");
      const entry = { id: newId(), type: "judgment" as const, criterionId, judgment, text: "", createdAt: now() };
      await putAttempt(tx, attemptId, { feedback: [...attempt.feedback, entry] });
    });
    return this.detail(who, sessionId);
  }

  /** The person's own verdict on one of the common criteria. Works like `judge`. */
  async check(who: Visitor, sessionId: string, attemptId: string, criterionId: string, verdict: Verdict | null): Promise<Session> {
    await this.db.transaction(async (tx) => {
      await openSession(tx, who, sessionId);
      const attempt = await getAttempt(tx, sessionId, attemptId);
      if (attempt.status !== "succeeded") throw refuse("no_candidate", "완성된 결과를 골라 주세요.");
      if (!(await commonCriteria(tx, this.starter)).some((c) => c.id === criterionId)) throw notFound("평가 기준");
      const entry = { id: newId(), type: "check" as const, criterionId, judgment: null, verdict, text: "", createdAt: now() };
      await putAttempt(tx, attemptId, { feedback: [...attempt.feedback, entry] });
    });
    return this.detail(who, sessionId);
  }

  // --- approval -------------------------------------------------------------

  /** Creates the two-parent commit. `newBranch = null` merges into the starting branch. */
  async approve(who: Visitor, sessionId: string, attemptId: string, message: string, author: string, newBranch: string | null): Promise<Session> {
    await this.db.transaction(async (tx) => {
      const { session, project } = await idleSession(tx, who, sessionId);
      const { projectId } = session;
      const attempt = await getAttempt(tx, sessionId, attemptId);
      if (attempt.status !== "succeeded") throw refuse("no_candidate", "완성된 결과를 골라 주세요.");
      if (newBranch === null) {
        const problem = await currentBranchProblem(tx, session, project);
        if (problem) throw refuse("branch_moved", `${problem} 새 브랜치에 저장해 주세요.`);
      }
      const commitId = await addCommit(tx, projectId, {
        assetId: attempt.assetId!, parents: [session.baseCommitId, session.incomingCommitId], message, author, byOwner: who.isOwner,
        mergeSessionId: sessionId, acceptedAttemptId: attemptId,
      });
      let branch = session.startBranch!;
      if (newBranch === null) await moveBranch(tx, projectId, branch, session.startTip, commitId);
      else branch = await addBranch(tx, projectId, newBranch, commitId);
      await setHead(tx, projectId, { branch });
      await putSession(tx, sessionId, { status: "approved", selectedAttemptId: attemptId, mergedCommitId: commitId });
    });
    return this.detail(who, sessionId);
  }

  // --- reading --------------------------------------------------------------

  detail(who: Visitor, sessionId: string): Promise<Session> {
    return read(this.db, async (tx) => {
      const row = await getSession(tx, sessionId);
      const project = await viewProject(tx, who, row.projectId);
      const { baseCommitId, incomingCommitId, ...session } = row;
      const source = async (id: string) => {
        const { assetId, message } = await getCommit(tx, row.projectId, id);
        return { id, assetId, message };
      };
      return {
        ...session,
        base: await source(baseCommitId),
        incoming: await source(incomingCommitId),
        currentBranchProblem: await currentBranchProblem(tx, row, project),
        attempts: (await attemptsOf(tx, sessionId)).map(({ sessionId: _, projectId: __, ...attempt }) => (project.mine ? attempt : { ...attempt, draftNote: "" })),
      };
    });
  }
}
