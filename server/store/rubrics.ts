// Criteria: the common ones, which anyone may change for everyone (DL-031), and the personal ones of each browser.
// Both are sent with a generation if the person has them switched on (see `chosen`).
// Knows nothing about how the AI proposes. The browser asks the AI and reports back, as for merges.
import type { Base, Criterion } from "../config.js";
import { fitsBase } from "../loop.js";
import type { CriteriaState, Decision, FeedbackEntry, ManageState, PersonalCriterion, Proposal, ProposalItem, RubricVersion, UsedCriterion } from "../types.js";
import { type Database, find, insert, newId, notFound, now, read, refuse, type Tx, update } from "./db.js";
import { checkAuthor, creatorId, ensureCreator, type Visitor, viewProject } from "./repository.js";

const MAX_CRITERIA = 50;
const MAX_VERSIONS = 500;
const MAX_PROPOSALS = 1000;
const MAX_PERSONAL = 20; // in use, per browser
export const MAX_PERSONAL_TEXT = 200;

/** A criterion typed by a person. `id` is the current one it stands for, if any. */
export type CriterionDraft = Pick<Criterion, "label" | "definition" | "requirement" | "prompt" | "startsOff"> & { id?: string };
export type NewProposal = Omit<Proposal, "id" | "decisions" | "createdAt">;
type Record_<T> = { id: string; kind: string; creatorId: string; body: T; decisions: Decision[] | null; removedAt: string | null; createdAt: string };
type PersonalBody = { text: string; author: string; feedbackId: string | null };

/** Every version of the common criteria. Until the owner changes them, that is the default set. */
async function commonVersions(tx: Tx, starter: Criterion[]): Promise<RubricVersion[]> {
  const rows = await find<RubricVersion>(tx, "common_rubrics", {}, "order by number");
  if (!rows.length) return [{ number: 1, criteria: starter, note: "기본 기준", author: "", proposalId: null, createdAt: "" }];
  return rows;
}
export const commonCriteria = async (tx: Tx, starter: Criterion[]) => (await commonVersions(tx, starter)).at(-1)!.criteria;

async function personalOf(tx: Tx, who: Visitor): Promise<PersonalCriterion[]> {
  const me = await creatorId(tx, who);
  if (!me) return [];
  const rows = await find<Record_<PersonalBody>>(tx, "criteria_records", { creatorId: me, kind: "personal" }, "and removed_at is null order by created_at, id");
  return rows.map(({ id, body, createdAt }) => ({ id, ...body, createdAt }));
}

/**
 * What is sent for the ids a person has switched on, worded as it is now. Ids that are gone are left
 * out. So are rules for the other way of merging: keeping one image as it was, or mixing both.
 */
export async function chosen(tx: Tx, who: Visitor, starter: Criterion[], ids: string[], base: Base): Promise<UsedCriterion[]> {
  if (!ids.length) return [];
  const wanted = new Set(ids);
  const common = (await commonCriteria(tx, starter)).filter((c) => fitsBase(c, base));
  return [
    ...common.map((c) => ({ id: c.id, label: c.label, text: c.prompt || c.definition, personal: false, definition: c.definition, requirement: c.requirement })),
    ...(await personalOf(tx, who)).map((p) => ({ id: p.id, label: p.text, text: p.text, personal: true, definition: p.text, requirement: "soft" as const })),
  ].filter((c) => wanted.has(c.id));
}

function clean({ label, definition, requirement, prompt = "", startsOff = false }: CriterionDraft): Omit<Criterion, "id"> {
  const text = { label: label.trim(), definition: definition.trim(), prompt: prompt.trim() };
  if (!text.label || text.label.length > 60) throw refuse("bad_criterion", "기준 이름을 적어 주세요(최대 60자).", 400);
  if (!text.definition || text.definition.length > 300) throw refuse("bad_criterion", "확인할 질문을 적어 주세요(최대 300자).", 400);
  if (text.prompt.length > 300) throw refuse("bad_criterion", "AI에게 보낼 문장은 300자까지 쓸 수 있습니다.", 400);
  return { ...text, requirement, startsOff };
}

/**
 * `known`: the ones in use first, then those of earlier versions, so going back to one restores the same criteria.
 * A criterion with a different name or question is a different one, so earlier checks never count for it.
 */
function settle(draft: CriterionDraft, known: Criterion[]): Criterion {
  const next = clean(draft);
  const old = known.find((c) => c.id === draft.id);
  return old && old.label === next.label && old.definition === next.definition ? { ...old, ...next } : { ...old, ...next, id: newId() };
}

/** One change of the common criteria at a time. */
async function lockCommon(tx: Tx, starter: Criterion[]): Promise<RubricVersion> {
  await tx.query("select pg_advisory_xact_lock(hashtext('common_rubrics'))");
  return (await commonVersions(tx, starter)).at(-1)!;
}

async function addVersion(tx: Tx, current: RubricVersion, criteria: Criterion[], fields: { note: string; author: string; proposalId?: string }) {
  if (!criteria.length) throw refuse("bad_criterion", "기준은 하나 이상 있어야 합니다.", 400);
  if (criteria.length > MAX_CRITERIA) throw refuse("too_many", `기준은 ${MAX_CRITERIA}개까지 쓸 수 있습니다.`, 400);
  if (new Set(criteria.map((c) => c.label)).size !== criteria.length) throw refuse("bad_criterion", "이름이 같은 기준이 있습니다.", 400);
  if (current.number >= MAX_VERSIONS) throw refuse("too_many", `기준은 ${MAX_VERSIONS}번까지 바꿀 수 있습니다.`);
  if (!current.createdAt) { // keep what it was before the first change
    await insert(tx, "common_rubrics", { ...current, createdAt: new Date(0).toISOString() });
  }
  await insert(tx, "common_rubrics", { number: current.number + 1, criteria, note: fields.note.trim().slice(0, 500), author: checkAuthor(fields.author), proposalId: fields.proposalId, createdAt: now() });
}

/** Everything people wrote on this site, oldest first, and how often each criterion was checked. */
async function collect(tx: Tx, labels: Map<string, string>, publicOnly = false, me: string | null = null): Promise<Pick<ManageState, "feedback" | "checks">> {
  const people = new Map<string, number>(); // numbers instead of ids: the screen only needs to count people
  const person = (id: string) => people.get(id) ?? people.set(id, people.size + 1).get(id)!;
  const personal = (await find<Record_<PersonalBody>>(tx, "criteria_records", { kind: "personal" }, "and removed_at is null order by created_at")).filter((p) => !publicOnly || p.creatorId === me);
  const kept = new Set(personal.map((p) => p.body.feedbackId));
  const rows = await tx.query(
    `select a.project_id as "projectId", a.session_id as "sessionId", a.number, a.asset_id as "assetId", a.user_intent as request, a.feedback,
            p.creator_id as "creatorId", p.name as "projectName"
     from attempts a join projects p on p.id = a.project_id where jsonb_array_length(a.feedback) > 0${publicOnly ? " and p.ready and not p.hidden" : ""}`,
  );
  const feedback: FeedbackEntry[] = [];
  const checks: ManageState["checks"] = {};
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
      feedback.push({
        id, type, text, author, createdAt, failed, request: row.request, kept: kept.has(id), person: person(row.creatorId),
        source: { projectId: row.projectId, projectName: row.projectName, sessionId: row.sessionId, attemptNumber: row.number, assetId: row.assetId },
      });
    }
  }
  const known = new Set(feedback.map((f) => f.id));
  for (const { id, body, creatorId, createdAt } of personal) {
    if (body.feedbackId && known.has(body.feedbackId)) continue; // already in the list, marked as kept
    feedback.push({ id, type: "preference", text: body.text, author: body.author, createdAt, failed: [], request: "", kept: true, person: person(creatorId), source: null });
  }
  return { feedback: feedback.sort((a, b) => a.createdAt.localeCompare(b.createdAt)), checks };
}

export class Rubrics {
  /** `retired`: defaults of earlier releases, only to name them in old checks. */
  constructor(private db: Database, private starter: Criterion[], private retired: Criterion[] = []) {}

  /** What this person can switch on and off. */
  criteria(who: Visitor): Promise<CriteriaState> {
    return read(this.db, async (tx) => ({ common: await commonCriteria(tx, this.starter), personal: await personalOf(tx, who), isOwner: who.isOwner }));
  }

  /** Adds a personal criterion. `feedbackId`: the feedback it repeats, for the owner's overview. */
  async addPersonal(who: Visitor, text: string, author: string, feedbackId: string | null): Promise<CriteriaState> {
    const wording = text.trim().replace(/\s+/g, " ");
    if (!wording || wording.length > MAX_PERSONAL_TEXT) throw refuse("bad_criterion", `기준은 ${MAX_PERSONAL_TEXT}자까지 적을 수 있습니다.`, 400);
    await this.db.transaction(async (tx) => {
      const creator = await ensureCreator(tx, who); // also makes one person's requests wait for each other
      const mine = await personalOf(tx, who);
      if (mine.some((p) => p.text === wording)) return; // already there
      if (mine.length >= MAX_PERSONAL) throw refuse("too_many", `내 기준은 ${MAX_PERSONAL}개까지 둘 수 있습니다. 안 쓰는 것을 지워 주세요.`);
      const body: PersonalBody = { text: wording, author: checkAuthor(author), feedbackId };
      await insert(tx, "criteria_records", { id: newId(), kind: "personal", creatorId: creator, body, createdAt: now() });
    });
    return this.criteria(who);
  }

  async removePersonal(who: Visitor, id: string): Promise<CriteriaState> {
    await this.db.transaction(async (tx) => {
      if (!(await personalOf(tx, who)).some((p) => p.id === id)) throw notFound("내 기준");
      await update(tx, "criteria_records", { id }, { removedAt: now() });
    });
    return this.criteria(who);
  }

  /**
   * The overview: all versions, proposals, and what people wrote. Anyone may look. Visitors get only what
   * they could already read in the projects open to them: nothing from hidden ones, nobody else's personal
   * criteria, and no AI prompt or reason that was built on those.
   */
  manage(who: Visitor): Promise<ManageState> {
    return read(this.db, async (tx) => {
      const versions = await commonVersions(tx, this.starter);
      const collected = await collect(tx, new Map([...this.retired, ...versions.flatMap((v) => v.criteria)].map((c) => [c.id, c.label])), !who.isOwner, await creatorId(tx, who));
      const rows = await find<Record_<NewProposal>>(tx, "criteria_records", { kind: "proposal" }, "order by created_at");
      const proposals = rows.map(({ id, body, decisions, createdAt }): Proposal => ({ ...body, id, decisions, createdAt }));
      if (who.isOwner) return { versions, proposals, ...collected, isOwner: true };
      const open = new Set(collected.feedback.map((f) => f.id));
      const seen = <T extends { feedbackIds: string[] }>(value: T): T => ({ ...value, feedbackIds: value.feedbackIds.filter((id) => open.has(id)) });
      return {
        versions, ...collected, isOwner: false,
        proposals: proposals.map((p) => ({
          ...seen(p), actualPrompt: null, config: null,
          groups: p.groups.map(seen).filter((g) => g.feedbackIds.length > 0),
          items: p.items.map((item) => ({ ...seen(item), reason: item.feedbackIds.every((id) => open.has(id)) ? item.reason : "" })),
        })),
      };
    });
  }

  /** A person's own edit, or a return to an earlier version. `basedOn` is the version they were looking at. It counts from the next generation on. */
  async save(who: Visitor, basedOn: number, drafts: CriterionDraft[], note: string, author: string): Promise<ManageState> {
    await this.db.transaction(async (tx) => {
      await ensureCreator(tx, who);
      const current = await lockCommon(tx, this.starter);
      if (current.number !== basedOn) throw refuse("rubric_changed", "그사이 기준이 바뀌었습니다. 새로고침한 뒤 다시 고쳐 주세요.");
      const known = (await commonVersions(tx, this.starter)).toReversed().flatMap((v) => v.criteria);
      const criteria = drafts.map((d) => settle(d, known));
      const essence = (list: Criterion[]) => JSON.stringify(list.map((c) => [c.id, c.requirement, c.prompt ?? "", Boolean(c.startsOff)]));
      if (essence(criteria) === essence(current.criteria)) throw refuse("no_change", "바뀐 내용이 없습니다.", 400);
      await addVersion(tx, current, criteria, { note: note || "직접 고침", author });
    });
    return this.manage(who);
  }

  /** Records what the AI answered, also when it failed. Changes no criterion. */
  async addProposal(who: Visitor, proposal: NewProposal): Promise<ManageState> {
    await this.db.transaction(async (tx) => {
      const current = await lockCommon(tx, this.starter);
      const seen = (await commonVersions(tx, this.starter)).find((v) => v.number === proposal.basedOn);
      if (!seen) throw notFound("기준 버전");
      if (current.number !== seen.number) throw refuse("rubric_changed", "그사이 기준이 바뀌었습니다. 새로고침한 뒤 다시 받아 주세요.");
      if ((await find(tx, "criteria_records", { kind: "proposal" })).length >= MAX_PROPOSALS) throw refuse("too_many", `제안은 ${MAX_PROPOSALS}번까지 받을 수 있습니다.`);
      const known = new Set((await collect(tx, new Map())).feedback.map((f) => f.id));
      const given = new Set(proposal.feedbackIds);
      for (const item of proposal.items) {
        clean(item);
        // Evidence must be something a person really wrote here.
        if (!item.feedbackIds.length || item.feedbackIds.some((id) => !given.has(id))) throw refuse("no_evidence", "근거가 없는 제안입니다.", 400);
        if (item.replaces && !seen.criteria.some((c) => c.id === item.replaces)) throw notFound("바꿀 기준");
      }
      if (proposal.groups.some((g) => g.feedbackIds.some((id) => !given.has(id)))) throw notFound("피드백");
      if (proposal.feedbackIds.some((id) => !known.has(id))) throw notFound("피드백");
      await insert(tx, "criteria_records", { id: newId(), kind: "proposal", creatorId: await ensureCreator(tx, who), body: proposal, createdAt: now() });
    });
    return this.manage(who);
  }

  /** A person's answer to every item, given once. Accepted items become the next version of the common criteria. */
  async decide(who: Visitor, proposalId: string, decisions: Decision[], author: string): Promise<ManageState> {
    await this.db.transaction(async (tx) => {
      await ensureCreator(tx, who);
      const current = await lockCommon(tx, this.starter);
      const [row] = await find<Record_<NewProposal>>(tx, "criteria_records", { id: proposalId, kind: "proposal" });
      if (!row) throw notFound("제안");
      if (row.decisions) throw refuse("already_decided", "이미 결정한 제안입니다.");
      if (decisions.length !== row.body.items.length) throw refuse("undecided", "모든 제안에 채택이나 거절을 골라 주세요.", 400);
      let criteria = current.criteria;
      const accepted: string[] = [];
      decisions.forEach((decision, i) => {
        if (!decision.accepted) return;
        const { replaces } = row.body.items[i] as ProposalItem;
        const old = criteria.find((c) => c.id === replaces);
        if (replaces && !old) throw refuse("rubric_changed", `"${decision.label}"(으)로 바꾸려던 기준이 이미 바뀌었습니다. 이 제안은 거절해 주세요.`);
        const next: Criterion = { ...old, ...clean(decision), id: newId() };
        criteria = old ? criteria.map((c) => (c === old ? next : c)) : [...criteria, next];
        accepted.push(next.label);
      });
      await update(tx, "criteria_records", { id: proposalId }, { decisions });
      if (accepted.length) await addVersion(tx, current, criteria, { note: `AI 제안 채택: ${accepted.join(", ")}`, author, proposalId });
    });
    return this.manage(who);
  }

  /** Criteria a project kept for itself before 2026-12-31. Only read, for the export. */
  async projectHistory(who: Visitor, projectId: string) {
    return read(this.db, async (tx) => {
      await viewProject(tx, who, projectId);
      return { versions: await find(tx, "rubrics", { projectId }, "order by number"), proposals: await find(tx, "proposals", { projectId }, "order by created_at") };
    });
  }
}
