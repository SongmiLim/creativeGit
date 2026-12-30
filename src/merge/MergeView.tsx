import { useCallback, useEffect, useRef, useState } from "react";
import { DEMO_PAIR } from "../../server/demoPair";
import { api, exportSession, type GenerateRequest } from "../api";
import { ConfirmDialog } from "../components/dialogs";
import { AssetImage, Lightbox, Thumb } from "../components/ui";
import type { AppStatus, Attempt, Mode, RepoState, Session } from "../types";
import { fileProblem, formatDate, IMAGE_TYPES, short } from "../util";
import { ApproveDialog } from "./ApproveDialog";
import { ReviewPanel } from "./ReviewPanel";
import { useDraft } from "./useDraft";

type Props = {
  sessionId: string;
  repo: RepoState;
  status: AppStatus | null;
  onBack: (selectCommit?: string) => void;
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
        {error ? <div role="alert"><b>{error}</b><p><button onClick={() => props.onBack()}>← Repository</button></p></div> : "Loading…"}
      </main>
    );
  }
  return <Workspace {...props} session={session} setSession={setSession} />;
}

const MODE_LABEL = { initial: "generate", regenerate: "regenerate", revise: "feedback", import: "import" };
const STATUS_TAG = { draft: "", running: "warn", review: "warn", error: "red", approved: "green", cancelled: "" };

function Workspace({ session, setSession, repo, status, onBack, say, onError }: Props & { session: Session; setSession: (s: Session) => void }) {
  const [viewId, setViewId] = useState(session.selectedAttemptId);
  const [compare, setCompare] = useState<"none" | "A" | "B">("none");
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
  const running = session.status === "running";
  const busy = pending || running;
  const view = session.attempts.find((a) => a.id === viewId) ?? null;
  const accepted = session.status === "approved" ? session.selectedAttemptId : null;

  const intent = useDraft(session.userIntent, (userIntent) => api.updateSession(session.id, { userIntent }), onError);

  useEffect(() => {
    if (!running) return;
    let timer = 0;
    let stopped = false;
    const poll = async () => {
      try {
        const next = await api.session(session.id);
        if (!stopped) setSession(next);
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
  const start = (request: Omit<GenerateRequest, "engine">, use = engine) =>
    act(async () => {
      if (!use) throw new Error("Still checking whether AI is available. Try again in a moment.");
      if (request.mode !== "regenerate") await intent.flush();
      return api.generate(session.id, { ...request, engine: use });
    }, true);
  const repeat = (source: Attempt) => start({ mode: "regenerate", sourceAttemptId: source.id });
  // Repeating uses the recorded request, so an edited one has to start over from A and B.
  const requestChanged = (a: Attempt) => intent.value.trim() !== "" && intent.value.trim() !== a.userIntent.trim();
  const importFile = (file: File | undefined) => {
    if (!file) return;
    const problem = fileProblem(file);
    if (problem) return onError(new Error(problem));
    act(async () => {
      await intent.flush();
      return api.importCandidate(session, file);
    }, true);
  };
  const numberOf = useCallback((id: string) => session.attempts.find((a) => a.id === id)?.number, [session.attempts]);
  const compared = compare === "A" ? session.base : compare === "B" ? session.incoming : null;

  const source = (role: "A" | "B", commit: Session["base"]) => (
    <div className="source">
      <div className="row">
        <span className={`tag ${role === "A" ? "green" : "violet"}`}>{role}</span>
        <b className="ellipsis">{commit.message}</b>
        <span className="spacer" />
        <span className="mono muted">{short(commit.id)}</span>
      </div>
      <button className="image-button" aria-label={`View ${role} full size`} onClick={() => setZoomed({ assetId: commit.assetId, title: `${role} · ${commit.message}` })}>
        <Thumb assetId={commit.assetId} alt={`${role}: ${commit.message}`} className="preview" />
      </button>
    </div>
  );

  return (
    <main className="merge">
      <div className="merge-head">
        <button className="ghost" onClick={() => onBack(session.mergedCommitId ?? undefined)}>← Repository</button>
        <h1>Creative Merge</h1>
        <span className={`tag ${STATUS_TAG[session.status]}`}>{session.status}</span>
        <span className="spacer" />
        <span className="hint">{!canEdit ? "View only" : readOnly ? "Read-only history" : "Saved automatically"}</span>
        <button className="small ghost" onClick={() => exportSession(session.id, "md")}>↓ Markdown</button>
        <button className="small ghost" onClick={() => exportSession(session.id, "json")}>↓ JSON</button>
        {!readOnly && <button className="small ghost" disabled={busy} onClick={() => setModal("discard")}>Discard</button>}
      </div>

      <section className="panel" aria-label="Sources and request">
        {source("A", session.base)}
        {source("B", session.incoming)}
        <label>
          Merge request
          <textarea
            rows={4}
            value={intent.value}
            maxLength={4000}
            disabled={readOnly}
            placeholder="예: A의 실루엣과 비례는 유지하고 B의 색상과 재질을 적용해 줘."
            onChange={(event) => intent.change(event.target.value)}
          />
        </label>
        {!readOnly && (
          <>
            {engine === "mock" ? (
              <p className="note warn" lang="ko">
                <b>데모 모드</b><br />
                {isDemoPair
                  ? "지금은 이 사이트에서 AI를 쓸 수 없어 미리 준비한 이미지를 보여 줍니다. 요청문은 결과에 반영되지 않습니다."
                  : "지금은 이 사이트에서 AI를 쓸 수 없고, 이 이미지 쌍에는 준비된 데모 이미지도 없습니다. Import candidate image로 다른 도구의 결과를 넣을 수 있습니다."}
              </p>
            ) : (
              <p className="hint" lang="ko">
                {engine
                  ? "요청문과 축소한 이미지가 Cloudflare Workers AI로 전송되고, 요청문과 결과는 이 사이트에 공개됩니다. 개인적인 내용은 쓰지 마세요."
                  : "AI를 쓸 수 있는지 확인하는 중입니다…"}
              </p>
            )}
            <button className="primary" disabled={busy || !engine || !intent.value.trim()} onClick={() => start({ mode: "initial" })}>✧ Generate{session.attempts.length > 0 && " from A + B"}</button>
            <button disabled={busy} onClick={() => fileInput.current?.click()}>＋ Import candidate image</button>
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

      <section className="candidate" aria-label="Candidate">
        <div className="row">
          <h2>{view ? `Attempt ${view.number}` : "Candidate"}</h2>
          {view && view.id === accepted && <span className="tag green">Approved</span>}
          {view?.isMock && <span className="tag warn">Mock image</span>}
          {view?.mode === "import" && <span className="tag">Imported</span>}
          <span className="spacer" />
          {view?.assetId && (
            <div className="segmented" role="group" aria-label="Compare">
              {(["none", "A", "B"] as const).map((option) => (
                <button key={option} className="small" aria-pressed={compare === option} onClick={() => setCompare(option)}>
                  {option === "none" ? "Result" : `vs ${option}`}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="frame">
          {!view && (
            <div className="empty">
              <div><b>No candidate yet</b><p>Describe what to keep from A and what to bring from B, then generate.</p></div>
            </div>
          )}
          {view?.status === "running" && (
            <div className="empty" role="status">
              <div>
                <span className="spinner" />
                <b>Generating attempt {view.number}…</b>
                {canEdit && <p>Keep this tab open. You can go back to the repository meanwhile.</p>}
                {canEdit && <button disabled={pending} onClick={() => act(() => api.cancelAttempt(session.id, view.id))}>Cancel</button>}
              </div>
            </div>
          )}
          {view && (view.status === "failed" || view.status === "cancelled") && (
            <div className="empty" role={view.status === "failed" ? "alert" : undefined}>
              <div>
                <b>{view.status === "failed" ? "Generation failed" : "Cancelled"}</b>
                <p>{view.error ?? "This attempt was stopped."}</p>
                {!readOnly && <button disabled={busy || !engine} onClick={() => repeat(view)}>↻ Try again</button>}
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
                  <AssetImage assetId={compared.assetId} alt={`Source ${compare}`} />
                  <figcaption>{compare} · {compared.message}</figcaption>
                </figure>
              )}
              <figure>
                <AssetImage assetId={view.assetId} alt={`Attempt ${view.number}`} />
                {compared && <figcaption>Attempt {view.number}</figcaption>}
              </figure>
            </>
          )}
        </div>
        {session.attempts.length > 0 && (
          <div className="attempts" role="group" aria-label="Attempts">
            {session.attempts.map((a) => (
              <button key={a.id} className="attempt" aria-pressed={a.id === viewId} disabled={pending} onClick={() => select(a.id)}>
                {a.assetId && a.status === "succeeded" ? <Thumb assetId={a.assetId} alt="" /> : <span className="attempt-status">{a.status}</span>}
                <b>{a.number} · {MODE_LABEL[a.mode]}</b>
              </button>
            ))}
          </div>
        )}
        {view && <AttemptRecord attempt={view} numberOf={numberOf} session={session} />}
      </section>

      <section className="panel" aria-label="Review">
        <h2>Review</h2>
        {view?.status === "succeeded" ? (
          <ReviewPanel
            key={view.id}
            attempt={view}
            readOnly={readOnly}
            busy={busy}
            canGenerate={engine !== null}
            onError={onError}
            saveNote={(note) => api.saveNote(session.id, view.id, note)}
            onJudge={(criterionId, judgment) => act(() => api.judge(session.id, view.id, criterionId, judgment))}
            requestChanged={requestChanged(view)}
            onRegenerate={(feedback, feedbackType) =>
              feedback ? start({ mode: "revise", sourceAttemptId: view.id, feedback, feedbackType })
                : requestChanged(view) ? start({ mode: "initial" })
                  : repeat(view)}
            onApprove={() => setModal("approve")}
          />
        ) : (
          <p className="hint">Evaluation and feedback appear here when a candidate is ready.</p>
        )}
      </section>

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
            say(`Merge commit created on ${newBranch ?? session.startBranch}`);
            onBack(done.mergedCommitId!);
          }}
        />
      )}
      {modal === "discard" && (
        <ConfirmDialog
          title="Discard this merge?"
          text="The session closes without a commit. Its attempts stay in the project log."
          label="Discard merge"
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
  return (
    <details className="record">
      <summary>Attempt record</summary>
      <dl>
        <dt>Request</dt>
        <dd>{a.userIntent || "—"}</dd>
        {a.parentAttemptId && <><dt>Started from</dt><dd>Attempt {numberOf(a.parentAttemptId)}</dd></>}
        {a.repeatedAttemptId && <><dt>Repeats</dt><dd>Attempt {numberOf(a.repeatedAttemptId)}</dd></>}
        {used.length > 0 && <><dt>Feedback</dt><dd>{used.map((f) => f.text).join("\n")}</dd></>}
        {a.actualPrompt && <><dt>Prompt sent</dt><dd className="pre">{a.actualPrompt}</dd></>}
        {a.plan != null && <><dt>Plan</dt><dd className="pre mono">{JSON.stringify(a.plan, null, 2)}</dd></>}
        {a.config && (
          <><dt>Versions</dt><dd>workflow {a.config.workflow.version} · prompt {a.config.promptVersion} · rubric {a.config.rubric?.version ?? "none"}</dd></>
        )}
        {a.model && <><dt>Model</dt><dd>{a.model}</dd></>}
        {a.seed != null && <><dt>Seed</dt><dd>{a.seed}</dd></>}
        {a.durationMs != null && <><dt>Time</dt><dd>{(a.durationMs / 1000).toFixed(1)} s</dd></>}
        {a.model && <><dt>Cost</dt><dd>{a.cost == null ? "Unknown" : `$${a.cost.toFixed(4)}`}</dd></>}
        <dt>Created</dt>
        <dd>{formatDate(a.createdAt)}</dd>
      </dl>
    </details>
  );
}
