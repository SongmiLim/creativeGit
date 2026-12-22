// Merge sessions: attempts, feedback, approval. Records what the engine does.
//
// Generating and reviewing never touch commits or branches. Only `approve` does.
import type { Attempt, FeedbackType, Judgment, Mode, Session } from "../types";
import { type Decoder, loadAsset, prepareAsset, saveAsset } from "./assets";
import { AppError, type AttemptRow, type Database, newId, notFound, now, type SessionRow, type Tx } from "./db";
import type { EngineClient, ImageInput } from "./engineClient";
import { addBranch, addCommit, getBranch, getCommit, getProject, headCommitId, moveBranch, setHead } from "./repository";

const MAX_TEXT = 4000;
const lockName = (attemptId: string) => `creative-git-attempt-${attemptId}`;

function checkText(text: string): string {
  if (text.length > MAX_TEXT) throw new AppError("text_too_long", `Keep the text under ${MAX_TEXT} characters.`);
  return text;
}

async function getSession(tx: Tx, id: string): Promise<SessionRow> {
  const session = await tx.objectStore("sessions").get(id);
  if (!session) throw notFound("Merge session");
  return session;
}

async function openSession(tx: Tx, id: string): Promise<SessionRow> {
  const session = await getSession(tx, id);
  if (session.status === "approved" || session.status === "cancelled") {
    throw new AppError("session_closed", `This merge session is already ${session.status}.`);
  }
  return session;
}

async function idleSession(tx: Tx, id: string): Promise<SessionRow> {
  const session = await openSession(tx, id);
  if (session.status === "running") throw new AppError("already_running", "A candidate is already being generated.");
  return session;
}

async function getAttempt(tx: Tx, sessionId: string, id: string): Promise<AttemptRow> {
  const attempt = await tx.objectStore("attempts").get(id);
  if (attempt?.sessionId !== sessionId) throw notFound("Attempt");
  return attempt;
}

const attemptsOf = async (tx: Tx, sessionId: string) =>
  (await tx.objectStore("attempts").index("session").getAll(sessionId)).sort((a, b) => a.number - b.number);

const putSession = (tx: Tx, session: SessionRow, changes: Partial<SessionRow>) =>
  tx.objectStore("sessions").put({ ...session, ...changes, updatedAt: now() });

async function addAttempt(tx: Tx, sessionId: string, fields: Pick<Attempt, "mode" | "status" | "userIntent"> & Partial<Attempt>): Promise<AttemptRow> {
  const attempt: AttemptRow = {
    id: newId(), sessionId,
    number: (await tx.objectStore("attempts").index("session").count(sessionId)) + 1,
    parentAttemptId: null, repeatedAttemptId: null, usedFeedbackIds: [], inputAssetIds: [], config: null,
    assetId: null, isMock: false, model: null, parameters: null, seed: null, actualPrompt: null, plan: null,
    cost: null, durationMs: null, error: null, draftNote: "", createdAt: now(), evaluation: null, feedback: [],
    ...fields,
  };
  await tx.objectStore("attempts").add(attempt);
  return attempt;
}

/** Why the merge may not go into the starting branch, or null if it may. */
async function currentBranchProblem(tx: Tx, session: SessionRow): Promise<string | null> {
  const name = session.startBranch;
  if (!name) return "HEAD was detached when this merge started.";
  const project = await getProject(tx, session.projectId);
  if (project.headBranch !== name) return `${name} is no longer checked out.`;
  if ((await getBranch(tx, session.projectId, name)).commitId !== session.startTip) return `${name} has new commits since this merge started.`;
  return null;
}

export type GenerateRequest = {
  engine: Mode;
  /**
   * initial:    the current request, from A and B
   * regenerate: the recorded request, images and feedback of `sourceAttemptId` again
   * revise:     the current request plus feedback, starting from `sourceAttemptId`
   */
  mode: "initial" | "regenerate" | "revise";
  sourceAttemptId?: string;
  feedback?: string;
  feedbackType?: FeedbackType;
};
type Job = { sessionId: string; attempt: AttemptRow; engine: Mode; feedback: string[]; sequence: number };

export class Merges {
  constructor(private db: Database, private decode: Decoder, private engine: EngineClient) {}

  /**
   * Attempts cut off by a closed tab. Each running attempt holds a browser lock for as long as its
   * tab lives, so an unlocked one has been abandoned. They are never rerun by themselves, because
   * the call may already have used AI quota.
   */
  async recover(): Promise<void> {
    const running = await this.db.read(async (tx) => (await tx.objectStore("attempts").getAll()).filter((a) => a.status === "running"));
    if (!running.length) return;
    const held = new Set((await navigator.locks.query()).held?.map((lock) => lock.name));
    for (const { id, sessionId } of running.filter((a) => !held.has(lockName(a.id)))) {
      await this.db.write(async (tx) => {
        const attempt = await getAttempt(tx, sessionId, id);
        if (attempt.status !== "running") return;
        const hasImage = attempt.assetId !== null;
        await tx.objectStore("attempts").put({
          ...attempt,
          status: hasImage ? "succeeded" : "failed",
          error: hasImage ? "Evaluation failed: the page was closed before it finished." : "The page was closed before this finished.",
        });
        await putSession(tx, await getSession(tx, sessionId), { status: hasImage ? "review" : "error" });
      });
    }
  }

  // --- session --------------------------------------------------------------

  async start(projectId: string, incomingCommitId: string): Promise<Session> {
    const id = await this.db.write(async (tx) => {
      const project = await getProject(tx, projectId);
      await getCommit(tx, projectId, incomingCommitId);
      const base = await headCommitId(tx, project);
      if (!base) throw new AppError("no_commit", "Commit an image before merging.");
      if (base === incomingCommitId) throw new AppError("same_commit", "Choose a commit other than HEAD.");
      const session: SessionRow = {
        id: newId(), projectId, baseCommitId: base, incomingCommitId, startBranch: project.headBranch, startTip: base,
        userIntent: "", status: "draft", selectedAttemptId: null, mergedCommitId: null, createdAt: now(), updatedAt: now(),
      };
      await tx.objectStore("sessions").add(session);
      return session.id;
    });
    return this.detail(id);
  }

  async update(sessionId: string, patch: { userIntent?: string; selectedAttemptId?: string }): Promise<Session> {
    await this.db.write(async (tx) => {
      const session = await openSession(tx, sessionId);
      if (patch.userIntent !== undefined) checkText(patch.userIntent);
      if (patch.selectedAttemptId !== undefined) await getAttempt(tx, sessionId, patch.selectedAttemptId);
      await putSession(tx, session, patch);
    });
    return this.detail(sessionId);
  }

  async abandon(sessionId: string): Promise<Session> {
    await this.db.write(async (tx) => putSession(tx, await idleSession(tx, sessionId), { status: "cancelled" }));
    return this.detail(sessionId);
  }

  // --- attempts -------------------------------------------------------------

  /** Records the attempt and returns. The work continues in this tab; the record shows progress. */
  generate(sessionId: string, request: GenerateRequest): Promise<Session> {
    const attemptId = newId();
    return new Promise((resolve, reject) => {
      navigator.locks
        .request(lockName(attemptId), async () => {
          const job = await this.begin(sessionId, attemptId, request);
          resolve(await this.detail(sessionId));
          await this.run(job);
        })
        .catch(reject);
    });
  }

  private begin(sessionId: string, attemptId: string, request: GenerateRequest): Promise<Job> {
    return this.db.write(async (tx) => {
      const session = await idleSession(tx, sessionId);
      const { mode } = request;
      const source = request.sourceAttemptId ? await getAttempt(tx, sessionId, request.sourceAttemptId) : null;
      let userIntent = session.userIntent.trim();
      let parentAttemptId: string | null = null;
      let repeatedAttemptId: string | null = null;
      let usedFeedbackIds: string[] = [];
      if (mode !== "initial" && !source) throw new AppError("source_required", "Choose an attempt first.");
      if (mode === "regenerate") {
        if (source!.mode === "import") throw new AppError("nothing_to_repeat", "An imported image cannot be regenerated.");
        ({ userIntent, parentAttemptId, usedFeedbackIds } = source!);
        repeatedAttemptId = source!.id;
      } else if (mode === "revise") {
        const text = checkText(request.feedback?.trim() ?? "");
        if (source!.status !== "succeeded") throw new AppError("no_candidate", "Choose a finished candidate to revise.");
        if (!text) throw new AppError("feedback_required", "Write feedback before revising.");
        const entry = { id: newId(), type: request.feedbackType ?? "correction", criterionId: null, judgment: null, text, createdAt: now() };
        await tx.objectStore("attempts").put({ ...source!, draftNote: "", feedback: [...source!.feedback, entry] });
        parentAttemptId = source!.id;
        usedFeedbackIds = [entry.id];
      }
      if (!userIntent) throw new AppError("intent_required", "Describe how A and B should be merged.");

      const attempts = await attemptsOf(tx, sessionId);
      const all = attempts.flatMap((a) => a.feedback);
      const feedback = usedFeedbackIds.map((id) => all.find((f) => f.id === id)!.text);
      const sequence = attempts.filter((a) => a.status === "succeeded" && a.mode !== "import").length;
      const inputAssetIds = [
        (await getCommit(tx, session.projectId, session.baseCommitId)).assetId,
        (await getCommit(tx, session.projectId, session.incomingCommitId)).assetId,
        ...(parentAttemptId ? [(await getAttempt(tx, sessionId, parentAttemptId)).assetId!] : []),
      ];
      const attempt = await addAttempt(tx, sessionId, {
        id: attemptId, mode, status: "running", userIntent, parentAttemptId, repeatedAttemptId, usedFeedbackIds, inputAssetIds,
      });
      await putSession(tx, session, { status: "running", selectedAttemptId: attemptId });
      return { sessionId, attempt, engine: request.engine, feedback, sequence };
    });
  }

  private async run({ sessionId, attempt, engine, feedback, sequence }: Job): Promise<void> {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    /** Saves a result. Cancelled attempts keep that status, but their results are still recorded. */
    const record = (changes: Partial<AttemptRow>, finalStatus?: "succeeded" | "failed") =>
      this.db.write(async (tx) => {
        const current = await getAttempt(tx, sessionId, attempt.id);
        const finishes = finalStatus && current.status === "running";
        await tx.objectStore("attempts").put({ ...current, ...changes, durationMs: elapsed(), status: finishes ? finalStatus : current.status });
        if (finishes) await putSession(tx, await getSession(tx, sessionId), { status: finalStatus === "succeeded" ? "review" : "error" });
      });

    try {
      const status = await this.engine.status();
      const info = status[engine];
      if (!info) throw new AppError("live_unavailable", "AI mode is not set up on this server. Use mock mode.");
      const roles = ["A", "B", "candidate"] as const;
      const images = await Promise.all(attempt.inputAssetIds.map((id, i) => this.input(roles[i]!, id, info.inputMaxSide)));
      const input = { mode: engine, intent: attempt.userIntent, feedback, sequence, images };
      const { image, prompt, ...result } = await this.engine.merge(input);
      const asset = await prepareAsset(image, this.decode);
      await this.db.write((tx) => saveAsset(tx, asset));
      const needsEvaluation = result.config.workflow.evaluator !== null;
      await record({ ...result, actualPrompt: prompt, assetId: asset.id }, needsEvaluation ? undefined : "succeeded");
      if (!needsEvaluation) return;

      // From here on the image is safe, whatever happens to the evaluation.
      let outcome: Partial<AttemptRow>;
      try {
        const candidate = await this.input("candidate", asset.id, info.inputMaxSide);
        outcome = { evaluation: await this.engine.evaluate({ ...input, images: [...images, candidate], plan: result.plan }) };
      } catch (error) {
        outcome = { error: `Evaluation failed: ${(error as Error).message}` };
      }
      await record(outcome, "succeeded");
    } catch (error) {
      await record({ error: (error as Error).message || "Generation failed." }, "failed");
    }
  }

  private async input(role: ImageInput["role"], assetId: string, maxSide: number): Promise<ImageInput> {
    const picture = await this.decode((await loadAsset(this.db, assetId)).blob);
    try {
      return { role, assetId, png: await picture.toBlob(maxSide, "image/png") };
    } finally {
      picture.close();
    }
  }

  async cancelAttempt(sessionId: string, attemptId: string): Promise<Session> {
    await this.db.write(async (tx) => {
      const attempt = await getAttempt(tx, sessionId, attemptId);
      if (attempt.status !== "running") throw new AppError("not_running", "This attempt is no longer running.");
      await tx.objectStore("attempts").put({ ...attempt, status: "cancelled" });
      const hasCandidate = (await attemptsOf(tx, sessionId)).some((a) => a.status === "succeeded");
      await putSession(tx, await getSession(tx, sessionId), { status: hasCandidate ? "review" : "draft" });
    });
    return this.detail(sessionId);
  }

  async importCandidate(sessionId: string, file: Blob): Promise<Session> {
    const asset = await prepareAsset(file, this.decode);
    await this.db.write(async (tx) => {
      const session = await idleSession(tx, sessionId);
      const assetId = await saveAsset(tx, asset);
      const attempt = await addAttempt(tx, sessionId, { mode: "import", status: "succeeded", userIntent: session.userIntent, assetId });
      await putSession(tx, session, { status: "review", selectedAttemptId: attempt.id });
    });
    return this.detail(sessionId);
  }

  async saveNote(sessionId: string, attemptId: string, draftNote: string): Promise<Session> {
    checkText(draftNote);
    await this.db.write(async (tx) => {
      await openSession(tx, sessionId);
      await tx.objectStore("attempts").put({ ...(await getAttempt(tx, sessionId, attemptId)), draftNote });
    });
    return this.detail(sessionId);
  }

  /** Changing one's mind adds an entry; the latest one counts. `null` means "not reviewed". */
  async judge(sessionId: string, attemptId: string, criterionId: string, judgment: Judgment | null): Promise<Session> {
    await this.db.write(async (tx) => {
      await openSession(tx, sessionId);
      const attempt = await getAttempt(tx, sessionId, attemptId);
      if (!attempt.config?.rubric?.criteria.some((c) => c.id === criterionId)) throw notFound("Criterion");
      const entry = { id: newId(), type: "judgment" as const, criterionId, judgment, text: "", createdAt: now() };
      await tx.objectStore("attempts").put({ ...attempt, feedback: [...attempt.feedback, entry] });
    });
    return this.detail(sessionId);
  }

  // --- approval -------------------------------------------------------------

  /** Creates the two-parent commit. `newBranch = null` merges into the starting branch. */
  async approve(sessionId: string, attemptId: string, message: string, newBranch: string | null): Promise<Session> {
    await this.db.write(async (tx) => {
      const session = await idleSession(tx, sessionId);
      const { projectId } = session;
      const attempt = await getAttempt(tx, sessionId, attemptId);
      if (attempt.status !== "succeeded") throw new AppError("no_candidate", "Choose a finished candidate to approve.");
      if (newBranch === null) {
        const problem = await currentBranchProblem(tx, session);
        if (problem) throw new AppError("branch_moved", `${problem} Save to a new branch instead.`);
      }
      const commitId = await addCommit(tx, projectId, {
        assetId: attempt.assetId!, parents: [session.baseCommitId, session.incomingCommitId], message,
        mergeSessionId: sessionId, acceptedAttemptId: attemptId,
      });
      let branch = session.startBranch!;
      if (newBranch === null) await moveBranch(tx, projectId, branch, session.startTip, commitId);
      else branch = await addBranch(tx, projectId, newBranch, commitId);
      await setHead(tx, projectId, { branch });
      await putSession(tx, session, { status: "approved", selectedAttemptId: attemptId, mergedCommitId: commitId });
    });
    return this.detail(sessionId);
  }

  // --- reading --------------------------------------------------------------

  detail(sessionId: string): Promise<Session> {
    return this.db.read(async (tx) => {
      const { baseCommitId, incomingCommitId, ...session } = await getSession(tx, sessionId);
      const source = async (id: string) => {
        const { assetId, message } = await getCommit(tx, session.projectId, id);
        return { id, assetId, message };
      };
      return {
        ...session,
        base: await source(baseCommitId),
        incoming: await source(incomingCommitId),
        currentBranchProblem: await currentBranchProblem(tx, { ...session, baseCommitId, incomingCommitId }),
        attempts: (await attemptsOf(tx, sessionId)).map(({ sessionId: _, ...attempt }) => attempt),
      };
    });
  }
}
