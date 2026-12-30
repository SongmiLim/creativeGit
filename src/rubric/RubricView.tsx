import { useEffect, useState } from "react";
import { api } from "../api";
import { useSubmit } from "../components/dialogs";
import { Thumb } from "../components/ui";
import { FEEDBACK_LABEL } from "../merge/ReviewPanel";
import type { AppStatus, Criterion, Decision, FeedbackEntry, Proposal, RubricState } from "../types";
import { formatDate } from "../util";

type Props = { projectId: string; status: AppStatus | null; onBack: () => void; onOpenSession: (id: string) => void; say: (text: string) => void; onError: (error: unknown) => void };
type Draft = Pick<Criterion, "label" | "definition" | "requirement"> & { id?: string };

const REQUIREMENT = { hard: "꼭 지킬 것", soft: "가능하면" };
const kind = (f: FeedbackEntry) => FEEDBACK_LABEL[f.type].split(":")[0];

/** Criteria in use, the feedback people left, and what the AI proposes to change. A person decides. */
export function RubricView({ projectId, status, onBack, onOpenSession, say, onError }: Props) {
  const [state, setState] = useState<RubricState | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let current = true;
    api.rubric(projectId).then((value) => current && setState(value), (problem: Error) => current && setError(problem.message));
    return () => {
      current = false;
    };
  }, [projectId]);
  if (!state) return <main className="empty">{error ? <div role="alert"><b>{error}</b><p><button onClick={onBack}>← 버전 그래프</button></p></div> : "불러오는 중…"}</main>;

  const { mine, versions, proposals, feedback, checks } = state;
  const rubric = versions.at(-1)!;
  const open = proposals.filter((p) => !p.decisions && p.items.length > 0);
  const decided = proposals.filter((p) => p.decisions);
  const accepted = decided.flatMap((p) => p.decisions!).filter((d) => d.accepted).length;
  const total = decided.flatMap((p) => p.decisions!).length;
  const live = Boolean(status?.live);

  const ask = async () => {
    setAsking(true);
    try {
      const next = await api.propose(projectId, live ? "live" : "mock", state);
      setState(next);
      const found = next.proposals.at(-1)!.items.length;
      say(found ? `기준 ${found}개를 제안받았습니다. 채택할지 골라 주세요.` : "새로 추가할 기준을 찾지 못했습니다. 지금 기준으로 충분해 보입니다.");
    } catch (problem) {
      onError(problem);
    } finally {
      setAsking(false);
    }
  };

  return (
    <main className="rubric">
      <div className="merge-head">
        <button className="ghost" onClick={onBack}>← 버전 그래프</button>
        <h1>평가 기준</h1>
        <span className="tag green">v{rubric.number}</span>
        <span className="spacer" />
        <span className="hint">{mine ? "결과를 볼 때 쓰는 나만의 체크리스트입니다" : "보기만 할 수 있습니다"}</span>
      </div>
      <div className="rubric-body">
        <section aria-label="지금 기준">
          <div className="row">
            <h2>지금 기준 {rubric.criteria.length}개</h2>
            <span className="spacer" />
            {mine && !editing && <button className="small" onClick={() => setEditing(true)}>✎ 직접 고치기</button>}
          </div>
          {editing ? (
            <EditForm
              criteria={rubric.criteria}
              onCancel={() => setEditing(false)}
              onSave={async (drafts, note) => {
                setState(await api.saveRubric(projectId, rubric.number, drafts, note));
                setEditing(false);
                say(`평가 기준 v${rubric.number + 1}을 저장했습니다.`);
              }}
            />
          ) : (
            <ul className="criteria">
              {rubric.criteria.map((c) => {
                const count = checks[c.id];
                return (
                  <li key={c.id}>
                    <div className="row"><b>{c.label}</b><span className={`tag ${c.requirement === "hard" ? "warn" : ""}`}>{REQUIREMENT[c.requirement]}</span></div>
                    <p>{c.definition}</p>
                    {count && <p className="hint">확인한 결과: 통과 {count.pass} · 고쳐야 함 {count.needs_revision} · 모르겠음 {count.uncertain}</p>}
                  </li>
                );
              })}
            </ul>
          )}
          <h2>바뀐 기록</h2>
          <ol className="history">
            {versions.toReversed().map((v) => (
              <li key={v.number}><b>v{v.number}</b> {v.note}<span className="hint">{v.createdAt && ` · ${formatDate(v.createdAt)}`}{v.author && ` · ${v.author}`}</span></li>
            ))}
          </ol>
        </section>

        <section aria-label="피드백과 제안">
          <div className="row">
            <h2>쌓인 피드백 {feedback.length}개</h2>
            <span className="spacer" />
            {mine && <button className="primary" disabled={asking || !status || !feedback.length || open.length > 0} onClick={ask}>{asking ? "피드백을 읽는 중…" : "✧ 피드백에서 기준 제안받기"}</button>}
          </div>
          {mine && (
            <p className="hint">
              {!feedback.length ? "이미지를 합친 뒤 결과에 피드백을 적고 다시 만들면 여기에 모입니다."
                : open.length ? "아래 제안을 먼저 결정해 주세요."
                  : live ? "AI가 비슷한 피드백을 묶어 기준을 제안합니다. 채택은 직접 합니다. 피드백과 요청문이 Cloudflare Workers AI로 전송됩니다."
                    : "데모 모드라서 예시 제안이 나옵니다. AI가 피드백을 읽지 않습니다."}
            </p>
          )}
          {total > 0 && <p className="note">지금까지 AI 제안 {total}개 중 {accepted}개를 채택하고 {total - accepted}개를 거절했습니다.</p>}
          {open.map((p) => (
            <ProposalForm
              key={p.id} proposal={p} readOnly={!mine} feedback={feedback} criteria={versions.find((v) => v.number === p.basedOn)!.criteria}
              onDecide={async (decisions) => {
                const next = await api.decideProposal(projectId, p.id, decisions);
                setState(next);
                const now = next.versions.at(-1)!.number;
                say(now > rubric.number ? `채택한 기준으로 평가 기준 v${now}을 만들었습니다.` : "제안을 모두 거절했습니다. 기준은 그대로입니다.");
              }}
            />
          ))}
          <ul className="feedback-list">
            {feedback.toReversed().map((f) => (
              <li key={f.id}>
                {f.assetId && <Thumb assetId={f.assetId} alt="" />}
                <div>
                  <p>{f.text}</p>
                  <p className="hint">{kind(f)} · 요청: {f.request}{f.failed.length > 0 && ` · 고쳐야 함: ${f.failed.join(", ")}`}</p>
                  <button className="small ghost" onClick={() => onOpenSession(f.sessionId)}>{f.attemptNumber}번 결과 보기 →</button>
                </div>
              </li>
            ))}
          </ul>
          {decided.length > 0 && (
            <details className="record">
              <summary>지난 제안 {decided.length}번</summary>
              {decided.toReversed().map((p) => (
                <div key={p.id} className="note">
                  <p className="hint">{formatDate(p.createdAt)} · 피드백 {p.feedbackIds.length}개 · {p.isMock ? "예시 제안" : p.model?.split("/").pop()}</p>
                  {p.items.map((_, i) => {
                    const d = p.decisions![i]!;
                    return <p key={i}><b>{d.accepted ? "채택" : "거절"}</b> {d.label}{d.reason && ` — ${d.reason}`}</p>;
                  })}
                </div>
              ))}
            </details>
          )}
        </section>
      </div>
    </main>
  );
}

function Fields({ value, onChange, disabled, name }: { value: Draft; onChange: (next: Draft) => void; disabled?: boolean; name: string }) {
  return (
    <>
      <div className="row">
        <input aria-label={`${name} 이름`} value={value.label} maxLength={60} disabled={disabled} placeholder="기준 이름" onChange={(e) => onChange({ ...value, label: e.target.value })} />
        <select aria-label={`${name} 중요도`} value={value.requirement} disabled={disabled} onChange={(e) => onChange({ ...value, requirement: e.target.value as Draft["requirement"] })}>
          <option value="hard">{REQUIREMENT.hard}</option>
          <option value="soft">{REQUIREMENT.soft}</option>
        </select>
      </div>
      <input aria-label={`${name} 질문`} value={value.definition} maxLength={300} disabled={disabled} placeholder="예라고 답하면 통과인 질문 하나" onChange={(e) => onChange({ ...value, definition: e.target.value })} />
    </>
  );
}

function EditForm({ criteria, onSave, onCancel }: { criteria: Criterion[]; onSave: (drafts: Draft[], note: string) => Promise<void>; onCancel: () => void }) {
  const [rows, setRows] = useState<(Draft & { key: string })[]>(criteria.map((c) => ({ ...c, key: c.id })));
  const [note, setNote] = useState("");
  const { error, busy, submit } = useSubmit(() => onSave(rows.map(({ id, label, definition, requirement }) => ({ id, label, definition, requirement })), note));
  return (
    <form className="criteria" onSubmit={submit}>
      {rows.map((row, i) => (
        <fieldset key={row.key}>
          <legend>기준 {i + 1}</legend>
          <Fields name={`기준 ${i + 1}`} value={row} onChange={(next) => setRows(rows.map((r) => (r === row ? { ...next, key: row.key } : r)))} />
          <button type="button" className="small ghost" onClick={() => setRows(rows.filter((r) => r !== row))}>✕ 빼기</button>
        </fieldset>
      ))}
      <button type="button" onClick={() => setRows([...rows, { key: crypto.randomUUID(), label: "", definition: "", requirement: "soft" }])}>＋ 기준 추가하기</button>
      <label>바꾼 이유<input value={note} maxLength={200} placeholder="예: 그림자가 자주 어긋나서 추가" onChange={(e) => setNote(e.target.value)} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="dialog-footer">
        <button type="button" onClick={onCancel}>취소</button>
        <button className="primary" disabled={busy}>{busy ? "저장하는 중…" : "새 버전으로 저장하기"}</button>
      </div>
    </form>
  );
}

function ProposalForm({ proposal, feedback, criteria, readOnly, onDecide }: {
  proposal: Proposal; feedback: FeedbackEntry[]; criteria: Criterion[]; readOnly: boolean; onDecide: (decisions: Decision[]) => Promise<void>;
}) {
  const [rows, setRows] = useState(proposal.items.map(({ label, definition, requirement }) => ({ label, definition, requirement, accepted: null as boolean | null, reason: "" })));
  const { error, busy, submit } = useSubmit(async () => {
    await onDecide(rows.map((r) => ({ ...r, accepted: r.accepted! })));
  });
  const set = (i: number, next: Partial<(typeof rows)[number]>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...next } : r)));
  return (
    <form className="proposal" aria-label="AI 제안" onSubmit={submit}>
      <div className="row"><h2>제안 {proposal.items.length}개</h2>{proposal.isMock && <span className="tag warn">예시 제안</span>}</div>
      {proposal.items.map((item, i) => {
        const row = rows[i]!;
        const old = criteria.find((c) => c.id === item.replaces);
        return (
          <fieldset key={i}>
            <legend>{old ? `"${old.label}" 고치기` : "새 기준"}</legend>
            <Fields name={`제안 ${i + 1}`} value={row} disabled={readOnly || row.accepted === false} onChange={(next) => set(i, next)} />
            {old && <p className="hint">지금: {old.definition}</p>}
            <p>{item.reason}</p>
            <div className="hint">
              근거 {item.feedbackIds.length}개
              <ul>{item.feedbackIds.map((id) => <li key={id}>“{feedback.find((f) => f.id === id)?.text}”</li>)}</ul>
            </div>
            {!readOnly && (
              <>
                <div className="segmented" role="group" aria-label={`제안 ${i + 1} 결정`}>
                  <button type="button" className="small" aria-pressed={row.accepted === true} onClick={() => set(i, { accepted: true })}>채택</button>
                  <button type="button" className="small" aria-pressed={row.accepted === false} onClick={() => set(i, { accepted: false })}>거절</button>
                </div>
                {row.accepted !== null && <input aria-label={`제안 ${i + 1} 이유`} value={row.reason} maxLength={300} placeholder={row.accepted ? "채택한 이유 (선택)" : "거절한 이유 (선택)"} onChange={(e) => set(i, { reason: e.target.value })} />}
              </>
            )}
          </fieldset>
        );
      })}
      {error && <p className="error" role="alert">{error}</p>}
      {!readOnly && <button className="primary" disabled={busy || rows.some((r) => r.accepted === null)}>{busy ? "저장하는 중…" : "결정 저장하기"}</button>}
    </form>
  );
}
