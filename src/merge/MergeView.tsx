import { useCallback, useEffect, useRef, useState } from "react";
import type { Base } from "../../server/config";
import { DEMO_PAIR } from "../../server/demoPair";
import { api, type GenerateRequest } from "../api";
import { ConfirmDialog } from "../components/dialogs";
import { Resizer } from "../components/Resizer";
import { AssetImage, Lightbox, Thumb } from "../components/ui";
import { grade } from "../../server/loop";
import type { AppStatus, Attempt, Auto, Mode, CriteriaState, Note, RepoState, Session, UsedCriterion } from "../types";
import { fileProblem, formatDate, IMAGE_TYPES, SESSION_LABEL, short } from "../util";
import { ApproveDialog } from "./ApproveDialog";
import { aiCheck, asked, switchedOn, switches } from "../store/criteria";
import { Checklist } from "./Checklist";
import { CriteriaPicker, KeepQuestion } from "./CriteriaPicker";
import { JudgeProgress, SentBack } from "./JudgeProgress";
import { ReviewPanel } from "./ReviewPanel";
import { useDraft } from "./useDraft";

type Props = {
  sessionId: string;
  repo: RepoState;
  status: AppStatus | null;
  onBack: (selectCommit?: string) => void;
  onManageRubric: () => void;
  say: (text: string) => void;
  onError: (error: unknown) => void;
};

export function MergeView(props: Props) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    api.session(props.sessionId).then(
      (value) => current && setSession(value),
      (problem: Error) => current && setError(problem.message),
    );
    return () => {
      current = false;
    };
  }, [props.sessionId]);
  if (!session) {
    return (
      <main className="empty">
        {error ? <div role="alert"><b>{error}</b><p><button onClick={() => props.onBack()}>← 버전 그래프</button></p></div> : "불러오는 중…"}
      </main>
    );
  }
  return <Workspace {...props} session={session} setSession={setSession} />;
}

const MODE_LABEL = { initial: "만들기", regenerate: "다시 만들기", revise: "피드백 반영", import: "가져옴" };
const ATTEMPT_LABEL = { running: "만드는 중", succeeded: "완료", failed: "실패", cancelled: "취소됨" };
const STATUS_TAG = { draft: "", running: "warn", review: "warn", error: "red", approved: "green", cancelled: "" };

/** The two ways to merge. Base "B" is no longer offered, but attempts made from it can still be repeated. */
const WAYS = [
  { mix: false, label: "그대로 합치기", hint: "원본의 모양과 색을 지키며 한 장에 담습니다. 예: 방에 의자 넣기" },
  { mix: true, label: "어우러지게 섞기", hint: "빛과 색이 서로 어울리게 바뀔 수 있습니다. 예: 방에 밤 조명 입히기" },
];
const BASE_TEXT: Record<Base, string> = { A: WAYS[0]!.label, B: `${WAYS[0]!.label} (B에서 시작)`, mix: WAYS[1]!.label };
const EXAMPLES: Record<Base, string[]> = {
  A: ["B에 있는 물건을 넣어 줘", "배경만 B로 바꿔 줘"],
  B: ["A에 있는 물건을 넣어 줘", "배경만 A로 바꿔 줘"],
  mix: ["B의 조명 분위기로 바꿔 줘", "B의 색과 재질을 입혀 줘", "A의 형태와 B의 색을 섞어 줘"],
};
const autoOf = (a: Attempt) => a.parameters?.auto as Auto | undefined;
const labelOf = (a: Attempt) => (autoOf(a) ? "AI가 다시" : MODE_LABEL[a.mode]);
const gradeOf = (a: Attempt) => (a.evaluation && a.config?.workflow.loop ? grade(a.evaluation, a.config.workflow.loop) : null);
const baseOf = (a: Attempt | undefined) => (a?.parameters?.base as Base | undefined) ?? "A";

function Workspace({ session, setSession, repo, status, onBack, onManageRubric, say, onError }: Props & { session: Session; setSession: (s: Session) => void }) {
  const [viewId, setViewId] = useState(session.selectedAttemptId);
  const [compare, setCompare] = useState<"none" | "A" | "B">("none");
  const [criteria, setCriteria] = useState<CriteriaState | null>(null);
  useEffect(() => void api.criteria().then(setCriteria, (error) => {
    onError(error);
    setCriteria({ common: [], personal: [], isOwner: false }); // the error is shown; making images still works, without criteria
  }), [onError]);
  const [chosen, setChosen] = useState(switches.load);
  const choose = (next: typeof chosen) => {
    switches.save(next);
    setChosen(next);
  };
  const keep = async (text: string, feedbackId?: string) => {
    try {
      setCriteria(await api.addPersonal(text, feedbackId));
      if (feedbackId) asked.add(feedbackId);
      say("내 기준에 추가했습니다. 다음에 만들 때부터 함께 보냅니다.");
    } catch (error) {
      onError(error);
    }
  };
  const [checks, setChecks] = useState(aiCheck.load);
  const loop = status?.live?.loop;
  const [, refreshAsked] = useState(0);
  const [base, setBase] = useState<Base>(() => baseOf(session.attempts.findLast((a) => a.mode !== "import")));
  const [pending, setPending] = useState(false);
  const [modal, setModal] = useState<"approve" | "discard" | null>(null);
  const [zoomed, setZoomed] = useState<{ assetId: string; title: string } | null>(null);
  // AI whenever the server has it, otherwise the demo images. Null until the server has said which.
  // A failed AI call never switches to demo images by itself: they ignore the request.
  const engine: Mode | null = !status ? null : status.live ? "live" : "mock";
  const isDemoPair = session.base.assetId === DEMO_PAIR[0] && session.incoming.assetId === DEMO_PAIR[1];
  const fileInput = useRef<HTMLInputElement>(null);

  const canEdit = repo.project.mine;
  const readOnly = !canEdit || session.status === "approved" || session.status === "cancelled";
  const setup = !readOnly && session.attempts.length === 0; // nothing to review yet: only the request, in the middle
  const running = session.status === "running";
  const busy = pending || running;
  const ready = engine !== null && criteria !== null;
  const view = session.attempts.find((a) => a.id === viewId) ?? null;
  // The images of one loop. Until it ends they are not shown: the AI looks first.
  const firstOf = (a: Attempt) => autoOf(a)?.first ?? a.id;
  const rounds = view ? session.attempts.filter((a) => firstOf(a) === firstOf(view)) : [];
  const active = session.attempts.find((a) => a.status === "running");
  const isWaiting = (a: Attempt) => Boolean(active && a.id !== active.id && firstOf(a) === firstOf(active));
  const result = view && gradeOf(view);
  const accepted = session.status === "approved" ? session.selectedAttemptId : null;

  const intent = useDraft(session.userIntent, (userIntent) => api.updateSession(session.id, { userIntent }), onError);

  useEffect(() => {
    if (!running) return;
    let timer = 0;
    let stopped = false;
    let selected = session.selectedAttemptId;
    const poll = async () => {
      try {
        const next = await api.session(session.id);
        if (!stopped) {
          setSession(next);
          if (next.selectedAttemptId !== selected) setViewId((selected = next.selectedAttemptId)); // the AI asked for another try, or chose the best one
        }
      } catch {
        // Storage may be busy. Keep asking.
      }
      if (!stopped) timer = window.setTimeout(poll, 1000);
    };
    timer = window.setTimeout(poll, 400);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // Only the selection at the start matters; later ones are followed inside.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, session.id, setSession]);

  /** Runs one action at a time, then shows the stored session. */
  const act = async (action: () => Promise<Session>, followSelection = false) => {
    if (pending) return;
    setPending(true);
    try {
      const next = await action();
      setSession(next);
      if (followSelection) {
        setViewId(next.selectedAttemptId);
        setCompare("none");
      }
    } catch (error) {
      onError(error);
      // Another tab may have changed this session.
      await api.session(session.id).then(setSession, () => {});
    } finally {
      setPending(false);
    }
  };

  const select = (id: string) => {
    setViewId(id);
    if (!readOnly) act(() => api.updateSession(session.id, { selectedAttemptId: id }));
  };
  const start = (request: Omit<GenerateRequest, "engine" | "aiCheck">, use = engine) =>
    act(async () => {
      if (!use) throw new Error("AI를 쓸 수 있는지 확인하는 중입니다. 잠시 후 다시 시도해 주세요.");
      if (request.mode !== "regenerate") await intent.flush();
      return api.generate(session.id, { ...request, base, criteria: criteria ? switchedOn(criteria, chosen, base) : [], engine: use, aiCheck: checks });
    }, true);
  const repeat = (source: Attempt) => start({ mode: "regenerate", sourceAttemptId: source.id });
  // Repeating uses the recorded request, base and criteria, so changed ones have to start over from A and B.
  const criteriaChanged = (a: Attempt) => {
    const used = a.parameters?.criteria as UsedCriterion[] | undefined; // missing on attempts from before criteria were sent
    return Boolean(used && criteria) && used!.map((c) => c.id).sort().join() !== switchedOn(criteria!, chosen, baseOf(a)).sort().join();
  };
  const requestChanged = (a: Attempt) => intent.value.trim() !== "" && (intent.value.trim() !== a.userIntent.trim() || base !== baseOf(a) || criteriaChanged(a));
  const earlierFeedback = session.attempts.flatMap((a) => a.feedback).filter((f) => f.type !== "judgment" && f.type !== "check").length;
  const importFile = (file: File | undefined) => {
    if (!file) return;
    const problem = fileProblem(file);
    if (problem) return onError(new Error(problem));
    act(async () => {
      await intent.flush();
      return api.importCandidate(session, file);
    }, true);
  };
  // Asked once per feedback, under the result that was made from it.
  const newest = view?.mode === "revise" && view.status === "succeeded" ? session.attempts.flatMap((a) => a.feedback).find((f) => f.id === view.usedFeedbackIds.at(-1)) : undefined;
  const question = !readOnly && newest && criteria && !asked.has(newest.id) && !criteria.personal.some((p) => p.feedbackId === newest.id) ? newest : null;
  const numberOf = useCallback((id: string) => session.attempts.find((a) => a.id === id)?.number, [session.attempts]);
  const compared = compare === "A" ? session.base : compare === "B" ? session.incoming : null;

  const source = (role: "A" | "B", commit: Session["base"]) => (
    <div className="source">
      <div className="row">
        <span className={`tag ${role === "A" ? "green" : "violet"}`}>{role}</span>
        <b className="ellipsis" data-tip={`${commit.message} (${short(commit.id)})`}>{commit.message}</b>
      </div>
      <button className="image-button" aria-label={`${role} 크게 보기`} onClick={() => setZoomed({ assetId: commit.assetId, title: `${role} · ${commit.message}` })}>
        <Thumb assetId={commit.assetId} alt={`${role}: ${commit.message}`} className="preview" />
      </button>
    </div>
  );

  return (
    <main className={`merge ${setup ? "setup" : ""}`}>
      <div className="merge-head">
        <button className="ghost" onClick={() => onBack(session.mergedCommitId ?? undefined)}>← 버전 그래프</button>
        <h1>이미지 합치기</h1>
        <span className={`tag ${STATUS_TAG[session.status]}`}>{SESSION_LABEL[session.status]}</span>
        <span className="spacer" />
        <span className="hint">{readOnly ? "지난 기록 (보기만 가능)" : "자동으로 저장됩니다"}</span>
                {!readOnly && <button className="small ghost" disabled={busy} data-tip="버전을 만들지 않고 끝냅니다. 기록은 남습니다" onClick={() => setModal("discard")}>그만두기</button>}
      </div>

      <section className="panel" aria-label="합칠 이미지와 요청문">
        <div className="sources">
          {source("A", session.base)}
          {source("B", session.incoming)}
        </div>
        {!readOnly && (
          <div role="group" aria-label="합치는 방법" className="ways">
            {WAYS.map(({ mix, label, hint }) => (
              <button key={label} aria-pressed={(base === "mix") === mix} disabled={busy} onClick={() => (base === "mix") !== mix && setBase(mix ? "mix" : "A")}>
                <b>{label}</b><span>{hint}</span>
              </button>
            ))}
          </div>
        )}
        <label>
          {setup ? "어떻게 합칠까요? (요청문)" : "요청문"}
          <textarea
            rows={setup ? 2 : 4}
            value={intent.value}
            maxLength={4000}
            disabled={readOnly}
            placeholder="무엇을 지키고 무엇을 바꿀지 적어 주세요."
            onChange={(event) => intent.change(event.target.value)}
          />
        </label>
        {!readOnly && (
          <>
            {setup && !intent.value.trim() && (
              <div className="examples" role="group" aria-label="요청문 예시">
                <span className="hint">예시로 시작하기</span>
                {EXAMPLES[base].map((text) => <button key={text} className="small" onClick={() => intent.change(text)}>{text}</button>)}
              </div>
            )}
            {criteria && (
              <CriteriaPicker state={criteria} chosen={chosen} base={base} disabled={busy} onChoose={choose} onAdd={keep}
                onRemove={(id) => api.removePersonal(id).then(setCriteria, onError)} />
            )}
            {loop && (
              <label className="check" data-tip={`${loop.passPercent}점이 될 때까지, 부족한 점을 알려 주며 최대 ${loop.maxRetries}번 다시 만듭니다. 중간에 멈출 수 있습니다`}>
                <input type="checkbox" checked={checks} disabled={busy} onChange={(e) => { aiCheck.save(e.target.checked); setChecks(e.target.checked); }} />
                AI가 먼저 확인하고, {loop.passPercent}점이 될 때까지 다시 만들기
              </label>
            )}
            <button className={setup ? "primary make" : ""} data-tip={setup ? undefined : "지금까지의 피드백은 빼고, 요청문과 켜 둔 기준만으로 만듭니다"} disabled={busy || !ready || !intent.value.trim()} onClick={() => start({ mode: "initial" })}>✧ {setup ? "만들기" : "피드백 없이 새로 만들기"}</button>
            {engine === "mock" ? (
              <p className="note warn" lang="ko">
                <b>데모 모드</b><br />
                {isDemoPair
                  ? "지금은 이 사이트에서 AI를 쓸 수 없어 미리 준비한 이미지를 보여 줍니다. 요청문은 결과에 반영되지 않습니다."
                  : "지금은 이 사이트에서 AI를 쓸 수 없고, 이 이미지 쌍에는 준비된 데모 이미지도 없습니다. 다른 이미지 가져오기로 다른 도구의 결과를 넣을 수 있습니다."}
              </p>
            ) : (
              <p className="hint" lang="ko">
                {engine
                  ? "요청문과 축소한 이미지가 Cloudflare Workers AI로 전송되고, 요청문과 결과는 이 사이트에 공개됩니다. 개인적인 내용은 쓰지 마세요."
                  : "AI를 쓸 수 있는지 확인하는 중입니다…"}
              </p>
            )}
            <button className={setup ? "small ghost" : ""} disabled={busy} data-tip="다른 도구로 만든 결과를 여기서 비교하고 고를 수 있습니다" onClick={() => fileInput.current?.click()}>＋ 다른 이미지 가져오기</button>
            <input
              ref={fileInput}
              type="file"
              hidden
              accept={IMAGE_TYPES.join(",")}
              onChange={(event) => {
                importFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </>
        )}
      </section>

      {!setup && <>
      <Resizer panel="source" side="left" label="요청 칸 너비" />
      <section className="candidate" aria-label="결과">
        <div className="row">
          <h2>{view ? `${view.number}번 결과` : "결과"}</h2>
          {view?.status === "succeeded" && result && <span className={`tag ${result.passed ? "green" : "warn"}`}>AI 점수 {result.percent}</span>}
          {view && view.id === accepted && <span className="tag green">결정됨</span>}
          {view?.isMock && <span className="tag warn">예시 이미지</span>}
          {view?.mode === "import" && <span className="tag">가져옴</span>}
          <span className="spacer" />
          {view?.assetId && (
            <div className="segmented" role="group" aria-label="비교">
              {(["none", "A", "B"] as const).map((option) => (
                <button key={option} className="small" aria-pressed={compare === option} onClick={() => setCompare(option)}>
                  {option === "none" ? "결과" : `${option}와 비교`}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="frame">
          {!view && (
            <div className="empty">
              <div><b>아직 결과가 없습니다</b><p>A에서 지킬 것과 B에서 가져올 것을 적고 만들기를 누르세요.</p></div>
            </div>
          )}
          {view?.status === "running" && (
            <div className="empty" role="status">
              <div>
                <span className="spinner" />
                <b>{view.assetId ? "AI가 결과를 확인하는 중…" : autoOf(view) ? "부족한 점을 고쳐 다시 만드는 중…" : `${view.number}번 결과를 만드는 중…`}</b>
                {view.assetId && <JudgeProgress attempt={view} />}
                {rounds.filter(isWaiting).map((a) => <SentBack key={a.id} attempt={a} />)}
                {canEdit && <p>이 탭을 닫지 마세요. 그동안 버전 그래프를 봐도 됩니다.</p>}
                {canEdit && <button disabled={pending} onClick={() => act(() => api.cancelAttempt(session.id, view.id), rounds.some(isWaiting))}>{rounds.some(isWaiting) ? "그만하고 가장 나은 결과 보기" : "취소"}</button>}
              </div>
            </div>
          )}
          {view && (view.status === "failed" || view.status === "cancelled") && (
            <div className="empty" role={view.status === "failed" ? "alert" : undefined}>
              <div>
                <b>{view.status === "failed" ? "만들지 못했습니다" : "취소했습니다"}</b>
                <p>{view.error ?? "중간에 멈춘 시도입니다."}</p>
                {!readOnly && <button disabled={busy || !ready} onClick={() => repeat(view)}>↻ 다시 시도</button>}
                {!readOnly && view.status === "failed" && engine === "live" && isDemoPair && (
                  <div className="demo-offer" lang="ko">
                    <button disabled={busy} onClick={() => start({ mode: "regenerate", sourceAttemptId: view.id }, "mock")}>데모 이미지로 체험하기</button>
                    <p className="hint">AI 없이 미리 준비한 이미지를 보여 줍니다. 요청문은 반영되지 않습니다.</p>
                  </div>
                )}
              </div>
            </div>
          )}
          {view?.status === "succeeded" && view.assetId && (
            <>
              {compared && (
                <figure>
                  <AssetImage assetId={compared.assetId} alt={`원본 ${compare}`} />
                  <figcaption>{compare} · {compared.message}</figcaption>
                </figure>
              )}
              <figure>
                <AssetImage assetId={view.assetId} alt={`${view.number}번 결과`} />
                {compared && <figcaption>{view.number}번 결과</figcaption>}
              </figure>
            </>
          )}
        </div>
        {view?.status === "succeeded" && !isWaiting(view) && rounds.length > 1 && (
          <p className="note" lang="ko">
            AI가 {rounds.filter((a) => a.status === "succeeded").length}장을 확인했습니다({rounds.map((a) => `${a.number}번 ${gradeOf(a) ? `${gradeOf(a)!.percent}점` : ATTEMPT_LABEL[a.status]}`).join(", ")}).{" "}
            {rounds.some((a) => gradeOf(a)?.passed) ? "" : "기준을 넘은 결과가 없어 점수가 가장 높은 것을 먼저 보여 줍니다. "}모두 아래에서 볼 수 있습니다.
          </p>
        )}
        {question && (
          <KeepQuestion key={question.id} text={question.text} onKeep={(text) => keep(text, question.id)} onSkip={() => {
            asked.add(question.id);
            refreshAsked((n) => n + 1);
          }} />
        )}
        {session.attempts.length > 0 && (
          <div className="attempts" role="group" aria-label="시도 목록">
            {session.attempts.map((a) => (
              <button key={a.id} className="attempt" aria-pressed={a.id === viewId} disabled={pending || isWaiting(a)} onClick={() => select(a.id)}>
                {isWaiting(a) ? <span className="attempt-status">되돌림</span> : a.assetId && a.status === "succeeded" ? <Thumb assetId={a.assetId} alt="" /> : <span className="attempt-status">{ATTEMPT_LABEL[a.status]}</span>}
                <b>{a.number} · {labelOf(a)}{!isWaiting(a) && gradeOf(a) ? ` · ${gradeOf(a)!.percent}점` : ""}</b>
              </button>
            ))}
          </div>
        )}
        {view && <AttemptRecord attempt={view} numberOf={numberOf} session={session} />}
      </section>

      <Resizer panel="review" side="right" label="검토 칸 너비" />
      <section className="panel" aria-label="검토">
        <h2>검토</h2>
        {view?.status === "succeeded" ? (
          <ReviewPanel
            key={view.id}
            attempt={view}
            checklist={criteria && (
              <Checklist attempt={view} criteria={criteria} readOnly={readOnly} busy={busy} onManage={onManageRubric}
                onCheck={(criterionId, verdict) => act(() => api.check(session.id, view.id, criterionId, verdict))} />
            )}
            readOnly={readOnly}
            busy={busy}
            canGenerate={ready}
            onError={onError}
            saveNote={(note) => api.saveNote(session.id, view.id, note)}
            onJudge={(criterionId, judgment) => act(() => api.judge(session.id, view.id, criterionId, judgment))}
            requestChanged={requestChanged(view)}
            earlierFeedback={earlierFeedback}
            onRegenerate={(feedback, feedbackType, continueFrom) =>
              feedback ? start({ mode: "revise", sourceAttemptId: view.id, feedback, feedbackType, continueFrom })
                : requestChanged(view) ? start(earlierFeedback ? { mode: "revise", sourceAttemptId: view.id } : { mode: "initial" })
                  : repeat(view)}
            onApprove={() => setModal("approve")}
          />
        ) : (
          <p className="hint">결과가 나오면 여기서 결정하거나 고칠 점을 적을 수 있습니다.</p>
        )}
      </section>
      </>}

      {zoomed && <Lightbox {...zoomed} onClose={() => setZoomed(null)} />}
      {modal === "approve" && view && (
        <ApproveDialog
          session={session}
          attempt={view}
          repo={repo}
          onClose={() => setModal(null)}
          onApprove={async (message, newBranch) => {
            await intent.flush();
            const done = await api.approve(session.id, view.id, message, newBranch);
            say(`${newBranch ?? session.startBranch}에 합친 버전을 저장했습니다.`);
            onBack(done.mergedCommitId!);
          }}
        />
      )}
      {modal === "discard" && (
        <ConfirmDialog
          title="합치기를 그만둘까요?"
          text="버전은 만들어지지 않습니다. 시도한 기록은 남습니다."
          label="그만두기"
          onClose={() => setModal(null)}
          onConfirm={async () => {
            await intent.flush();
            await api.abandon(session.id);
            onBack();
          }}
        />
      )}
    </main>
  );
}

function AttemptRecord({ attempt: a, numberOf, session }: { attempt: Attempt; numberOf: (id: string) => number | undefined; session: Session }) {
  const used = session.attempts.flatMap((x) => x.feedback).filter((f) => a.usedFeedbackIds.includes(f.id));
  const criteria = (a.parameters?.criteria ?? []) as UsedCriterion[];
  const notes = (a.parameters?.notes ?? []) as Note[];
  return (
    <details className="record">
      <summary>자세한 기록</summary>
      <dl>
        <dt>요청문</dt>
        <dd>{a.userIntent || "—"}</dd>
        {a.mode !== "import" && <><dt>방법</dt><dd>{a.parentAttemptId ? `${numberOf(a.parentAttemptId)}번 결과에서 이어서` : BASE_TEXT[baseOf(a)]}</dd></>}
        {a.repeatedAttemptId && <><dt>반복</dt><dd>{numberOf(a.repeatedAttemptId)}번과 같은 조건</dd></>}
        {criteria.length > 0 && <><dt>기준 {criteria.length}개</dt><dd>{criteria.map((c) => c.label).join(", ")}</dd></>}
        {notes.length > 0 && <><dt>AI가 고치라고 한 점</dt><dd>{notes.map((n) => n.text).join("\n")}</dd></>}
        {used.length > 0 && <><dt>피드백</dt><dd>{used.map((f) => f.text).join("\n")}</dd></>}
        {a.actualPrompt && <><dt>보낸 지시문</dt><dd className="pre">{a.actualPrompt}</dd></>}
        {a.plan != null && <><dt>계획</dt><dd className="pre mono">{JSON.stringify(a.plan, null, 2)}</dd></>}
        {a.config && (
          <><dt>설정 버전</dt><dd>workflow {a.config.workflow.version} · prompt {a.config.promptVersion} · rubric {a.config.rubric?.version ?? "none"}</dd></>
        )}
        {a.model && <><dt>모델</dt><dd>{a.model}</dd></>}
        {a.seed != null && <><dt>시드</dt><dd>{a.seed}</dd></>}
        {a.durationMs != null && <><dt>걸린 시간</dt><dd>{(a.durationMs / 1000).toFixed(1)}초</dd></>}
        {a.model && <><dt>비용</dt><dd>{a.cost == null ? "알 수 없음" : `$${a.cost.toFixed(4)}`}</dd></>}
        <dt>만든 날</dt>
        <dd>{formatDate(a.createdAt)}</dd>
      </dl>
    </details>
  );
}
