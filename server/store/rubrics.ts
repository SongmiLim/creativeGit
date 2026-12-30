// Evaluation criteria of a project: versions, and AI proposals that a person accepts or rejects.
// Knows nothing about how proposals are made. The browser asks the AI and reports back, as for merges.
import type { Criterion } from "../config.js";
import type { Decision, FeedbackEntry, Proposal, ProposalItem, RubricState, RubricVersion } from "../types.js";
import { type Database, find, insert, newId, notFound, now, read, refuse, type Tx, update } from "./db.js";
import { checkAuthor, editProject, type Visitor, viewProject } from "./repository.js";

const MAX_CRITERIA = 20;
const MAX_VERSIONS = 200;
const MAX_PROPOSALS = 200;

type Row<T> = T & { projectId: string };
/** A criterion typed by a person. `id` is the current one it stands for, if any. */
export type CriterionDraft = { id?: string; label: string; definition: string; requirement: "hard" | "soft" };
export type NewProposal = Pick<Proposal, "basedOn" | "feedbackIds" | "groups" | "items" | "isMock" | "model" | "config" | "actualPrompt" | "error" | "durationMs">;

const versionsOf = (tx: Tx, projectId: string) => find<Row<RubricVersion>>(tx, "rubrics", { projectId }, "order by number");

type CommonRow = Omit<RubricVersion, "byOwner">;
/** Every version of the common criteria. Until the owner changes them, that is the recommended set. */
async function commonVersions(tx: Tx, starter: Criterion[]): Promise<RubricVersion[]> {
  const rows = await find<CommonRow>(tx, "common_rubrics", {}, "order by number");
  if (!rows.length) return [{ number: 1, criteria: starter, note: "추천 기준", author: "", byOwner: false, proposalId: null, createdAt: "" }];
  return rows.map((row) => ({ ...row, byOwner: true }));
}

/**
 * The criteria in use. Until something is recorded about them, that is the common set of the time
 * the project was made, so a later change of the common criteria never reaches existing projects.
 */
export async function currentRubric(tx: Tx, projectId: string, starter: Criterion[]): Promise<RubricVersion> {
  const [last] = await find<Row<RubricVersion>>(tx, "rubrics", { projectId }, "order by number desc limit 1");
  if (last) return last;
  const [project] = await find<{ createdAt: string }>(tx, "projects", { id: projectId });
  const common = (await commonVersions(tx, starter)).findLast((v) => v.createdAt <= (project?.createdAt ?? ""));
  return { number: 1, criteria: common?.criteria ?? starter, note: common && common.number > 1 ? `공통 기준(v${common.number})으로 시작` : "추천 기준으로 시작", author: "", byOwner: false, proposalId: null, createdAt: "" };
}

/** Same, but stores the recommended set first, so later changes to the file cannot rewrite history. */
export async function fixRubric(tx: Tx, projectId: string, starter: Criterion[]): Promise<RubricVersion> {
  const current = await currentRubric(tx, projectId, starter);
  if (current.createdAt) return current;
  const first = { ...current, createdAt: now() };
  await insert(tx, "rubrics", { ...first, projectId });
  return first;
}

function clean({ label, definition, requirement }: CriterionDraft): Omit<Criterion, "id"> {
  const text = { label: label.trim(), definition: definition.trim() };
  if (!text.label || text.label.length > 60) throw refuse("bad_criterion", "기준 이름을 적어 주세요(최대 60자).", 400);
  if (!text.definition || text.definition.length > 300) throw refuse("bad_criterion", "확인할 질문을 적어 주세요(최대 300자).", 400);
  return { ...text, requirement };
}

/** A criterion with different words is a different criterion, so earlier checks never count for it. */
function settle(draft: CriterionDraft, current: Criterion[]): Criterion {
  const next = clean(draft);
  const same = current.find((c) => c.id === draft.id && c.label === next.label && c.definition === next.definition);
  return same ? { ...same, requirement: next.requirement } : { id: newId(), ...next };
}

type Origin = { note: string; author: string; proposalId?: string };

function checkSet(current: RubricVersion, criteria: Criterion[]) {
  if (!criteria.length) throw refuse("bad_criterion", "기준은 하나 이상 있어야 합니다.", 400);
  if (criteria.length > MAX_CRITERIA) throw refuse("too_many", `기준은 ${MAX_CRITERIA}개까지 쓸 수 있습니다.`, 400);
  if (new Set(criteria.map((c) => c.label)).size !== criteria.length) throw refuse("bad_criterion", "이름이 같은 기준이 있습니다.", 400);
  if (current.number >= MAX_VERSIONS) throw refuse("too_many", `기준은 ${MAX_VERSIONS}번까지 바꿀 수 있습니다.`);
}

async function addCommonVersion(tx: Tx, who: Visitor, current: RubricVersion, criteria: Criterion[], fields: Origin) {
  if (!who.isOwner) throw refuse("owner_only", "공통 기준은 사이트 주인만 바꿀 수 있습니다.", 403);
  checkSet(current, criteria);
  if (!current.createdAt) { // keep what it was before the first change
    const { byOwner: _, ...first } = current;
    await insert(tx, "common_rubrics", { ...first, createdAt: new Date(0).toISOString() });
  }
  await insert(tx, "common_rubrics", { number: current.number + 1, criteria, note: fields.note.trim().slice(0, 500), author: checkAuthor(fields.author), proposalId: fields.proposalId, createdAt: now() });
}

/** One change of the common criteria at a time, from any project. */
async function lockCommon(tx: Tx, starter: Criterion[]): Promise<RubricVersion> {
  await tx.query("select pg_advisory_xact_lock(hashtext('common_rubrics'))");
  return (await commonVersions(tx, starter)).at(-1)!;
}

async function addVersion(tx: Tx, who: Visitor, projectId: string, current: RubricVersion, criteria: Criterion[], fields: Origin) {
  checkSet(current, criteria);
  await insert(tx, "rubrics", {
    projectId, number: current.number + 1, criteria, note: fields.note.trim().slice(0, 500), author: checkAuthor(fields.author),
    byOwner: who.isOwner, proposalId: fields.proposalId, createdAt: now(),
  });
}

/** Everything people wrote about results in this project, oldest first, and how often each criterion was checked. */
async function feedbackOf(tx: Tx, projectId: string, versions: RubricVersion[]): Promise<Pick<RubricState, "feedback" | "checks">> {
  const labels = new Map(versions.flatMap((v) => v.criteria.map((c) => [c.id, c.label])));
  const rows = await tx.query(
    `select session_id as "sessionId", number, asset_id as "assetId", user_intent as request, feedback from attempts
     where project_id = $1 and jsonb_array_length(feedback) > 0`,
    [projectId],
  );
  const feedback: FeedbackEntry[] = [];
  const checks: RubricState["checks"] = {};
  for (const row of rows) {
    const entries: any[] = row.feedback;
    const latest = new Map(entries.filter((f) => f.type === "check").map((f) => [f.criterionId as string, f.verdict]));
    for (const [id, verdict] of latest) {
      if (!verdict) continue;
      checks[id] ??= { pass: 0, needs_revision: 0, uncertain: 0 };
      checks[id][verdict as "pass"]++;
    }
    const failed = [...latest].filter(([, verdict]) => verdict === "needs_revision").map(([id]) => labels.get(id) ?? id);
    for (const { id, type, text, author = null, createdAt } of entries) {
      if (type === "check" || type === "judgment") continue;
      feedback.push({ id, type, text, author, createdAt, failed, request: row.request, sessionId: row.sessionId, attemptNumber: row.number, assetId: row.assetId });
    }
  }
  return { feedback: feedback.sort((a, b) => a.createdAt.localeCompare(b.createdAt)), checks };
}

export class Rubrics {
  constructor(private db: Database, private starter: Criterion[]) {}

  state(who: Visitor, projectId: string): Promise<RubricState> {
    return read(this.db, async (tx) => {
      const { mine } = await viewProject(tx, who, projectId);
      const stored = await versionsOf(tx, projectId);
      const versions = (stored.length ? stored : [await currentRubric(tx, projectId, this.starter)]).map(({ projectId: _, ...v }: any) => v as RubricVersion);
      const proposals = (await find<Row<Proposal>>(tx, "proposals", { projectId }, "order by created_at")).map(({ projectId: _, ...p }) => p);
      return { mine, versions, common: await commonVersions(tx, this.starter), canEditCommon: who.isOwner, proposals, ...(await feedbackOf(tx, projectId, versions)) };
    });
  }

  private async change(who: Visitor, projectId: string, work: (tx: Tx) => Promise<unknown>): Promise<RubricState> {
    await this.db.transaction(async (tx) => {
      await editProject(tx, who, projectId);
      await work(tx);
    });
    return this.state(who, projectId);
  }

  /** A person's own edit. `basedOn` is the version they were looking at. */
  save(who: Visitor, projectId: string, basedOn: number, drafts: CriterionDraft[], note: string, author: string): Promise<RubricState> {
    return this.change(who, projectId, async (tx) => {
      const current = await fixRubric(tx, projectId, this.starter);
      if (current.number !== basedOn) throw refuse("rubric_changed", "그사이 기준이 바뀌었습니다. 새로고침한 뒤 다시 고쳐 주세요.");
      const criteria = drafts.map((d) => settle(d, current.criteria));
      if (JSON.stringify(criteria) === JSON.stringify(current.criteria)) throw refuse("no_change", "바뀐 내용이 없습니다.", 400);
      await addVersion(tx, who, projectId, current, criteria, { note: note || "직접 고침", author });
    });
  }

  /** The owner's own edit of what new projects start with. */
  async saveCommon(who: Visitor, projectId: string, basedOn: number, drafts: CriterionDraft[], note: string, author: string): Promise<RubricState> {
    await this.db.transaction(async (tx) => {
      const current = await lockCommon(tx, this.starter);
      if (current.number !== basedOn) throw refuse("rubric_changed", "그사이 공통 기준이 바뀌었습니다. 새로고침한 뒤 다시 고쳐 주세요.");
      const criteria = drafts.map((d) => settle(d, current.criteria));
      if (JSON.stringify(criteria) === JSON.stringify(current.criteria)) throw refuse("no_change", "바뀐 내용이 없습니다.", 400);
      await addCommonVersion(tx, who, current, criteria, { note: note || "직접 고침", author });
    });
    return this.state(who, projectId);
  }

  /** Records what the AI answered, also when it failed. Changes no criterion. */
  addProposal(who: Visitor, projectId: string, proposal: NewProposal): Promise<RubricState> {
    return this.change(who, projectId, async (tx) => {
      const current = await fixRubric(tx, projectId, this.starter);
      const versions = await versionsOf(tx, projectId);
      const seen = versions.find((v) => v.number === proposal.basedOn);
      if (!seen) throw notFound("기준 버전");
      if ((await find(tx, "proposals", { projectId })).length >= MAX_PROPOSALS) throw refuse("too_many", `제안은 ${MAX_PROPOSALS}번까지 받을 수 있습니다.`);
      const known = new Set((await feedbackOf(tx, projectId, [current])).feedback.map((f) => f.id));
      const given = new Set(proposal.feedbackIds);
      for (const item of proposal.items) {
        clean(item);
        // Evidence must be something a person really wrote here.
        if (!item.feedbackIds.length || item.feedbackIds.some((id) => !given.has(id))) throw refuse("no_evidence", "근거가 없는 제안입니다.", 400);
        if (item.replaces && !seen.criteria.some((c) => c.id === item.replaces)) throw notFound("바꿀 기준");
      }
      if (proposal.groups.some((g) => g.feedbackIds.some((id) => !given.has(id)))) throw notFound("피드백");
      if (proposal.feedbackIds.some((id) => !known.has(id))) throw notFound("피드백");
      await insert(tx, "proposals", { ...proposal, id: newId(), projectId, createdAt: now() });
    });
  }

  /**
   * The person's answer to every item, given once. Accepted items become the next version. The owner
   * may also put them into the common criteria, for projects made from then on.
   */
  decide(who: Visitor, projectId: string, proposalId: string, decisions: Decision[], author: string): Promise<RubricState> {
    return this.change(who, projectId, async (tx) => {
      const [proposal] = await find<Row<Proposal>>(tx, "proposals", { id: proposalId, projectId });
      if (!proposal) throw notFound("제안");
      if (proposal.decisions) throw refuse("already_decided", "이미 결정한 제안입니다.");
      if (decisions.length !== proposal.items.length) throw refuse("undecided", "모든 제안에 채택이나 거절을 골라 주세요.", 400);
      const current = await fixRubric(tx, projectId, this.starter);
      let criteria = current.criteria;
      const accepted: string[] = [];
      const forAll: { next: Criterion; replaces: string | null }[] = [];
      decisions.forEach((decision, i) => {
        if (!decision.accepted) return;
        const { replaces } = proposal.items[i] as ProposalItem;
        const next: Criterion = { id: newId(), ...clean(decision) };
        if (replaces) {
          if (!criteria.some((c) => c.id === replaces)) throw refuse("rubric_changed", `"${next.label}"(으)로 바꾸려던 기준이 이미 바뀌었습니다. 이 제안은 거절해 주세요.`);
          criteria = criteria.map((c) => (c.id === replaces ? next : c));
        } else criteria = [...criteria, next];
        accepted.push(next.label);
        if (decision.common) forAll.push({ next, replaces });
      });
      await update(tx, "proposals", { id: proposalId }, { decisions });
      if (accepted.length) await addVersion(tx, who, projectId, current, criteria, { note: `AI 제안 채택: ${accepted.join(", ")}`, author, proposalId });
      if (!forAll.length) return;
      const common = await lockCommon(tx, this.starter);
      let shared = common.criteria;
      for (const { next, replaces } of forAll) {
        if (shared.some((c) => c.label === next.label && c.id !== replaces)) throw refuse("bad_criterion", `공통 기준에 이미 "${next.label}"이(가) 있습니다. 공통 기준에는 추가하지 않거나 이름을 바꿔 주세요.`, 400);
        shared = shared.some((c) => c.id === replaces) ? shared.map((c) => (c.id === replaces ? next : c)) : [...shared, next];
      }
      await addCommonVersion(tx, who, common, shared, { note: `AI 제안 채택: ${forAll.map((f) => f.next.label).join(", ")}`, author, proposalId });
    });
  }
}
