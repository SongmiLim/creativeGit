// POST /api/store: every read and change of the stored projects. Body: { "call": name, "args": {...} }.
// The caller's key travels in a header and is only ever compared or hashed, never stored or logged.
import { createHash, timingSafeEqual } from "node:crypto";
import { type Criterion, readRubric } from "../config.js";
import { badRequest, ServerError } from "../errors.js";
import { route } from "../handlers.js";
import { MemoryLimiter } from "../limits.js";
import type { Decision, FeedbackGroup, Judgment, ProposalItem, Verdict } from "../types.js";
import { type AssetInfo, Assets } from "./assets.js";
import { Copies, type LocalProject } from "./copies.js";
import type { Database } from "./db.js";
import type { ImageStore } from "./images.js";
import { Merges, type Outcome } from "./merges.js";
import { Repository, type Visitor } from "./repository.js";
import { type CriterionDraft, type NewProposal, Rubrics } from "./rubrics.js";

const MAX_BODY = 200_000;
const MAX_MOVE_BODY = 4_000_000; // a whole project's records; Vercel stops at 4.5 MB
const KEY = /^[A-Za-z0-9_-]{43}$/;

const sha256 = (text: string) => createHash("sha256").update(text).digest();

/** Reads the arguments of one call. Anything of the wrong type is refused before it reaches the store. */
class Args {
  constructor(private values: Record<string, unknown>) {}
  private read<T>(name: string, valid: (value: any) => boolean): T {
    const value = this.values[name];
    if (!valid(value)) throw badRequest(`"${name}" is not valid.`);
    return value as T;
  }
  text = (name: string, max = 5000) => this.read<string>(name, (v) => typeof v === "string" && v.length <= max && !v.includes("\0"));
  id = (name: string) => this.read<string>(name, isId);
  hash = (name: string) => this.read<string>(name, isHash);
  flag = (name: string) => this.read<boolean>(name, (v) => typeof v === "boolean");
  size = (name: string) => this.read<number>(name, (v) => Number.isInteger(v) && v > 0 && v < 2 ** 31);
  one = <T extends string>(name: string, options: readonly T[]) => this.read<T>(name, (v) => options.includes(v));
  object = <T>(name: string) => this.read<T>(name, isObject);
  any = (name: string) => this.values[name]; // for listOf, which does the checking
  has = (name: string) => this.values[name] !== undefined && this.values[name] !== null;
  maybe = <T>(name: string, read: (name: string) => T): T | undefined => (this.has(name) ? read(name) : undefined);
}
const isId = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);
const isHash = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Keeps the known fields of a reported result, each with the right type. */
function outcome(raw: Record<string, unknown>): Outcome {
  const a = new Args(raw);
  const number = (name: string) => {
    const value = raw[name];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) throw badRequest(`"${name}" is not valid.`);
    return value;
  };
  const isJudge = (j: any) => isObject(j) && isText(j.name) && isText(j.model) && listed(j.rows, isRow) && (j.error === undefined || isText(j.error));
  const evaluation = a.maybe("evaluation", (n) => a.object<any>(n));
  const isRow = (r: any) => isObject(r) && isText(r.criterionId) && isText(r.evidence) && (r.suggestedChange === undefined || isText(r.suggestedChange)) && (r.score === undefined || [0, 1, 2].includes(r.score as number));
  const isQuestion = (q: any) => isObject(q) && isText(q.id) && isText(q.label) && isText(q.definition) && (q.requirement === "hard" || q.requirement === "soft");
  const listed = (v: unknown, valid: (x: any) => boolean) => Array.isArray(v) && v.length <= 100 && v.every(valid);
  if (evaluation && (!listed(evaluation.rows, isRow) || (evaluation.criteria !== undefined && !listed(evaluation.criteria, isQuestion)) || typeof evaluation.evaluatorModel !== "string"
    || (evaluation.judges !== undefined && !(listed(evaluation.judges, isJudge) && evaluation.judges.length <= 5)))) throw badRequest('"evaluation" is not valid.');
  const config = a.maybe("config", (n) => a.object<any>(n));
  if (config && (!isObject(config.workflow) || (config.rubric && !Array.isArray(config.rubric.criteria)))) throw badRequest('"config" is not valid.');
  return {
    assetId: a.maybe("assetId", a.hash), isMock: a.maybe("isMock", a.flag), model: a.maybe("model", (n) => a.text(n, 200)),
    parameters: a.maybe("parameters", (n) => a.object(n)), seed: a.maybe("seed", (n) => Math.floor(number(n))), actualPrompt: a.maybe("actualPrompt", (n) => a.text(n, 50_000)),
    plan: a.maybe("plan", (n) => a.object(n)), cost: a.maybe("cost", number), config, evaluation,
    error: a.maybe("error", (n) => a.text(n, 2000)), durationMs: a.maybe("durationMs", (n) => Math.min(Math.round(number(n)), 2 ** 31 - 1)),
  };
}

const isText = (v: unknown) => typeof v === "string" && v.length <= 2000 && !v.includes("\0");
const isDraft = (v: any) => isObject(v) && isText(v.label) && isText(v.definition) && (v.prompt === undefined || isText(v.prompt)) && (v.requirement === "hard" || v.requirement === "soft");
/** A list whose entries all pass. The entries are rebuilt, so unknown fields are never stored. */
function listOf<T>(value: unknown, max: number, valid: (v: any) => boolean, build: (v: any) => T): T[] {
  if (!Array.isArray(value) || value.length > max || !value.every(valid)) throw badRequest("The list is not valid.");
  return value.map(build);
}
const ids = (value: unknown) => listOf(value, 500, isId, (v) => v as string);
const wording = ({ label, definition, requirement, prompt = "" }: any) => ({ label, definition, requirement, prompt });
const drafts = (value: unknown) => listOf(value, 50, (v) => isDraft(v) && (v.id === undefined || isText(v.id)), (v): CriterionDraft => ({ id: v.id, ...wording(v), startsOff: v.startsOff === true }));

function proposal(raw: Record<string, unknown>): NewProposal {
  const a = new Args(raw);
  return {
    basedOn: a.size("basedOn"), feedbackIds: ids(raw.feedbackIds),
    items: listOf(raw.items, 10, (v) => isDraft(v) && isText(v.reason) && (v.replaces === null || isText(v.replaces)), (v): ProposalItem => ({
      ...wording(v), reason: v.reason, replaces: v.replaces, feedbackIds: ids(v.feedbackIds),
    })),
    groups: listOf(raw.groups, 30, (v) => isObject(v) && isText(v.problem) && (v.coveredBy === null || isText(v.coveredBy)), (v): FeedbackGroup => ({ problem: v.problem as string, feedbackIds: ids(v.feedbackIds), coveredBy: v.coveredBy as string | null })),
    isMock: a.flag("isMock"), model: a.maybe("model", (n) => a.text(n, 200)) ?? null, config: a.maybe("config", (n) => a.object<any>(n)) ?? null,
    actualPrompt: a.maybe("actualPrompt", (n) => a.text(n, 100_000)) ?? null, error: a.maybe("error", (n) => a.text(n, 2000)) ?? null,
    durationMs: a.maybe("durationMs", a.size) ?? null,
  };
}

/** Checks the shape of a moved project. Lengths, statuses and references are checked by the database. */
function localProject(raw: any): LocalProject {
  const list = (v: unknown, max: number) => Array.isArray(v) && v.length <= max && v.every(isObject);
  const ok =
    isObject(raw.head) && list(raw.branches, 500) && list(raw.commits, 1000) && list(raw.sessions, 200) &&
    raw.branches.every((b: any) => typeof b.name === "string") &&
    raw.commits.every((c: any) => isId(c.id) && isHash(c.assetId) && Array.isArray(c.parents) && c.parents.length <= 2 && c.parents.every(isId)) &&
    raw.sessions.every((s: any) => isId(s.id) && list(s.attempts, 100) && s.attempts.every((a: any) =>
      isId(a.id) && Array.isArray(a.feedback) && Array.isArray(a.usedFeedbackIds) && Array.isArray(a.inputAssetIds)));
  if (!ok) throw badRequest("The project is not valid.");
  return raw as LocalProject;
}

type Options = { db: Database; images: ImageStore; ownerKey?: string; dailyProjects?: number; starter?: Criterion[] };

export function createStore({ db, images, ownerKey, dailyProjects = 30, starter = readRubric(process.cwd(), "default-v2").criteria }: Options) {
  const repo = new Repository(db, images.publicBase);
  const merges = new Merges(db, starter);
  const rubrics = new Rubrics(db, starter, readRubric(process.cwd(), "default-v1").criteria);
  const assets = new Assets(db, images);
  const copies = new Copies(db, images, repo, assets);
  const created = new MemoryLimiter(dailyProjects * 20, dailyProjects);
  const added = new MemoryLimiter(1000, 60); // changes to criteria, personal and common
  const limitCriteria = (who: Visitor, request: Request): undefined => {
    if (!who.isOwner && added.take(request.headers.get("x-real-ip") ?? "local")) throw new ServerError(429, "daily_limit", "오늘 기준을 바꿀 수 있는 횟수를 모두 썼습니다. 내일 다시 시도해 주세요.");
  };
  const owner = ownerKey && KEY.test(ownerKey) ? sha256(ownerKey) : null;

  const visitor = (request: Request): Visitor => {
    const key = request.headers.get("x-creative-git-key");
    if (!key || !KEY.test(key)) return { keyHash: null, isOwner: false };
    const hash = sha256(key);
    return { keyHash: hash.toString("hex"), isOwner: owner !== null && timingSafeEqual(hash, owner) };
  };

  type Call = (who: Visitor, a: Args, request: Request) => Promise<unknown>;
  const calls: Record<string, Call> = {
    projects: (who) => repo.projects(who),
    project: (who, a) => repo.state(who, a.id("projectId"), a.maybe("everything", a.flag)),
    checkout: (who, a) => repo.checkout(who, a.id("projectId"), a.has("branch") ? { branch: a.text("branch", 40) } : { commitId: a.id("commitId") }),
    createBranch: (who, a) => repo.createBranch(who, a.id("projectId"), a.text("name"), a.id("commitId"), a.flag("checkout")),
    archiveBranch: (who, a) => repo.archiveBranch(who, a.id("projectId"), a.text("name")),
    restoreBranch: (who, a) => repo.restoreBranch(who, a.id("projectId"), a.text("name")),
    commitImage: (who, a) => repo.commitImage(who, a.id("projectId"), a.hash("assetId"), {
      message: a.text("message"), author: a.text("author"), branch: a.text("branch"), createBranch: a.flag("createBranch"),
      expectedTip: a.maybe("expectedTip", a.id) ?? null,
    }),
    renameProject: (who, a) => repo.renameProject(who, a.id("projectId"), a.text("name")),
    setHidden: (who, a) => repo.setHidden(who, a.id("projectId"), a.flag("hidden")),
    deleteProject: async (who, a) => (await assets.deleteProject(who, a.id("projectId")), {}),

    createProject: (who, a) => repo.createProject(who, a.text("name")),
    fork: async (who, a) => repo.state(who, await copies.fork(who, a.id("projectId"))),
    moveStart: async (who, a) => (await copies.moveStart(who, { id: a.id("projectId"), name: a.text("name") }), {}),
    moveFinish: async (who, a) => (await copies.moveFinish(who, a.id("projectId"), a.text("author"), localProject(a.object("project"))), {}),

    beginAsset: async (who, a) => {
      const info: AssetInfo = {
        id: a.hash("id"), mime: a.one("mime", ["image/png", "image/jpeg", "image/webp"]),
        width: a.size("width"), height: a.size("height"), bytes: a.size("bytes"), thumbBytes: a.size("thumbBytes"),
      };
      return { upload: await assets.begin(who, a.id("projectId"), info) };
    },
    finishAsset: async (who, a) => (await assets.finish(who, a.id("projectId"), a.hash("id")), {}),

    startSession: (who, a) => merges.start(who, a.id("projectId"), a.id("incomingCommitId")),
    session: (who, a) => merges.detail(who, a.id("sessionId")),
    updateSession: (who, a) => merges.update(who, a.id("sessionId"), { userIntent: a.maybe("userIntent", a.text), selectedAttemptId: a.maybe("selectedAttemptId", a.id) }),
    abandon: (who, a) => merges.abandon(who, a.id("sessionId")),
    begin: (who, a) => merges.begin(who, a.id("sessionId"), {
      attemptId: a.id("attemptId"), mode: a.one("mode", ["initial", "regenerate", "revise"]), sourceAttemptId: a.maybe("sourceAttemptId", a.id),
      base: a.maybe("base", (n) => a.one(n, ["A", "B", "mix"])), continueFrom: a.maybe("continueFrom", a.flag),
      criteria: a.has("criteria") ? listOf(a.any("criteria"), 100, (v) => typeof v === "string" && v.length <= 60, (v) => v as string) : undefined,
      feedback: a.maybe("feedback", a.text), feedbackType: a.maybe("feedbackType", (n) => a.one(n, ["correction", "preference", "new_requirement"])), author: a.maybe("author", a.text),
    }),
    record: (who, a) => merges.record(who, a.id("sessionId"), a.id("attemptId"), outcome(a.object("outcome")), a.maybe("finalStatus", (n) => a.one(n, ["succeeded", "failed"]))),
    advance: (who, a) => {
      const { evaluation, error, durationMs } = outcome(a.object("outcome"));
      return merges.advance(who, a.id("sessionId"), a.id("attemptId"), { evaluation, error, durationMs }, a.id("nextAttemptId"));
    },
    recover: async (who, a) => (await merges.recover(who, a.id("sessionId"), a.id("attemptId")), {}),
    cancelAttempt: (who, a) => merges.cancelAttempt(who, a.id("sessionId"), a.id("attemptId")),
    importCandidate: (who, a) => merges.importCandidate(who, a.id("sessionId"), a.hash("assetId")),
    saveNote: (who, a) => merges.saveNote(who, a.id("sessionId"), a.id("attemptId"), a.text("note")),
    judge: (who, a) => merges.judge(who, a.id("sessionId"), a.id("attemptId"), a.text("criterionId", 200), a.maybe("judgment", (n) => a.one<Judgment>(n, ["agree", "disagree", "unsure"])) ?? null),
    check: (who, a) => merges.check(who, a.id("sessionId"), a.id("attemptId"), a.text("criterionId", 200), a.maybe("verdict", (n) => a.one<Verdict>(n, ["pass", "needs_revision", "uncertain"])) ?? null),

    criteria: (who) => rubrics.criteria(who),
    addPersonal: (who, a, request) => {
      limitCriteria(who, request);
      return rubrics.addPersonal(who, a.text("text"), a.text("author"), a.maybe("feedbackId", a.id) ?? null);
    },
    removePersonal: (who, a) => rubrics.removePersonal(who, a.id("id")),
    manage: (who) => rubrics.manage(who),
    saveCommon: (who, a, request) => limitCriteria(who, request) ?? rubrics.save(who, a.size("basedOn"), drafts(a.any("criteria")), a.text("note", 500), a.text("author")),
    addProposal: (who, a, request) => limitCriteria(who, request) ?? rubrics.addProposal(who, proposal(a.object("proposal"))),
    projectHistory: (who, a) => rubrics.projectHistory(who, a.id("projectId")),
    decideProposal: (who, a, request) => limitCriteria(who, request) ?? rubrics.decide(who, a.id("proposalId"), listOf(a.any("decisions"), 10, (v) => isDraft(v) && isText(v.reason) && typeof v.accepted === "boolean", (v): Decision => ({ accepted: v.accepted, ...wording(v), reason: v.reason })), a.text("author")),

    approve: (who, a) => merges.approve(who, a.id("sessionId"), a.id("attemptId"), a.text("message"), a.text("author"), a.maybe("newBranch", a.text) ?? null),
  };
  const CREATES = new Set(["createProject", "fork", "moveStart"]);

  const handle = route(async (request) => {
    const text = await request.text();
    let body: any;
    try {
      body = JSON.parse(text);
    } catch {
      throw badRequest("The request is not valid.");
    }
    if (!isObject(body) || typeof body.call !== "string" || !Object.hasOwn(calls, body.call) || !isObject(body.args)) throw badRequest("The request is not valid.");
    if (text.length > (body.call === "moveFinish" ? MAX_MOVE_BODY : MAX_BODY)) throw new ServerError(413, "too_large", "The request is too large.");
    const who = visitor(request);
    if (CREATES.has(body.call) && !who.isOwner && created.take(request.headers.get("x-real-ip") ?? "local")) {
      throw new ServerError(429, "daily_limit", "오늘 만들 수 있는 프로젝트 수를 모두 썼습니다. 한국 시간 오전 9시에 초기화됩니다.");
    }
    return calls[body.call]!(who, new Args(body.args), request);
  });
  return { handle, repo, merges, rubrics, assets, copies };
}

/** Until the database is configured, the rest of the site still answers. */
export const storeUnavailable = route(async () => {
  throw new ServerError(503, "store_unavailable", "저장소가 아직 연결되지 않았습니다. 사이트 관리자가 설정을 확인해야 합니다.");
});
