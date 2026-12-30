import { useEffect, useState } from "react";
import { api } from "../api";
import { useSubmit } from "../components/dialogs";
import { Resizer } from "../components/Resizer";
import { Thumb } from "../components/ui";
import { FEEDBACK_LABEL } from "../merge/ReviewPanel";
import type { AppStatus, Criterion, Decision, FeedbackEntry, Proposal, RubricState, Verdict } from "../types";
import { ENOUGH_FEEDBACK, formatDate, newFeedback } from "../util";

type Props = { projectId: string; status: AppStatus | null; onBack: () => void; onOpenSession: (id: string) => void; say: (text: string) => void; onError: (error: unknown) => void };
type Draft = Pick<Criterion, "label" | "definition" | "requirement"> & { id?: string };

const REQUIREMENT = { hard: "꼭 지킬 것", soft: "가능하면" };
const kind = (f: FeedbackEntry) => FEEDBACK_LABEL[f.type].split(":")[0];

/** Criteria in use, the feedback people left, and what the AI proposes to change. A person decides. */
export function RubricView({ projectId, status, onBack, onOpenSession, say, onError }: Props) {
  const [state, setState] = useState<RubricState | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [editingCommon, setEditingCommon] = useState(false);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let current = true;
    api.rubric(projectId).then((value) => current && setState(value), (problem: Error) => current && setError(problem.message));
    return () => {
      current = false;
    };
  }, [projectId]);
  if (!state) return <main className="empty">{error ? <div role="alert"><b>{error}</b><p><button onClick={onBack}>← 버전 그래프</button></p></div> : "불러오는 중…"}</main>;

  const { mine, versions, proposals, feedback, checks, canEditCommon } = state;
  const rubric = versions.at(-1)!;
  const common = state.common.at(-1)!;
  const open = proposals.filter((p) => !p.decisions && p.items.length > 0);
  const decided = proposals.filter((p) => p.decisions);
  const accepted = decided.flatMap((p) => p.decisions!).filter((d) => d.accepted).length;
  const total = decided.flatMap((p) => p.decisions!).length;
  const live = Boolean(status?.live);
  const fresh = newFeedback(state).length;
  const sorted = proposals.findLast((p) => p.groups.length > 0); // the latest sorting of the feedback
  const grouped = new Set(sorted?.groups.flatMap((g) => g.feedbackIds));
  const loose = feedback.filter((f) => !grouped.has(f.id));
  const label = (id: string | null) => versions.flatMap((v) => v.criteria).find((c) => c.id === id)?.label;
  const adopted = (ids: string[]) => sorted?.items.findIndex((item, i) => sorted.decisions?.[i]?.accepted && item.feedbackIds.some((id) => ids.includes(id))) ?? -1;
  const entries = (list: FeedbackEntry[]) => <FeedbackList list={list} onOpenSession={onOpenSession} />;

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
            <CriteriaTable criteria={rubric.criteria} checks={checks} />
          )}
          <h2>바뀐 기록</h2>
          <ol className="history">
            {versions.toReversed().map((v) => (
              <li key={v.number}><b>v{v.number}</b> {v.note}<span className="hint">{v.createdAt && ` · ${formatDate(v.createdAt)}`}{v.author && ` · ${v.author}`}</span></li>
            ))}
          </ol>
          <details className="record common">
            <summary>공통 기준 {common.criteria.length}개 (v{common.number}) · 새 프로젝트가 시작할 때 쓰는 기준</summary>
            {editingCommon ? (
              <EditForm
                criteria={common.criteria}
                onCancel={() => setEditingCommon(false)}
                onSave={async (drafts, note) => {
                  setState(await api.saveCommon(projectId, common.number, drafts, note));
                  setEditingCommon(false);
                  say(`공통 기준 v${common.number + 1}을 저장했습니다. 새 프로젝트부터 씁니다.`);
                }}
              />
            ) : (
              <>
                <p className="hint">바뀌어도 이미 있는 프로젝트의 기준은 그대로입니다.</p>
                <ul>{common.criteria.map((c) => <li key={c.id}><b>{c.label}</b> <span className="hint">{c.definition}</span></li>)}</ul>
                {canEditCommon && <button className="small" onClick={() => setEditingCommon(true)}>✎ 공통 기준 고치기</button>}
              </>
            )}
          </details>
        </section>

        <Resizer panel="criteria" side="left" label="기준 칸 너비" />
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
          {mine && fresh >= ENOUGH_FEEDBACK && !open.length && <p className="note ready">새 피드백이 {fresh}개 쌓였습니다. 기준을 제안받기 좋은 때입니다.</p>}
          {total > 0 && <p className="note">지금까지 AI 제안 {total}개 중 {accepted}개를 채택하고 {total - accepted}개를 거절했습니다.</p>}
          {open.map((p) => (
            <ProposalForm
              key={p.id} proposal={p} readOnly={!mine} canEditCommon={canEditCommon} feedback={feedback} criteria={versions.find((v) => v.number === p.basedOn)!.criteria}
              onDecide={async (decisions) => {
                const next = await api.decideProposal(projectId, p.id, decisions);
                setState(next);
                const now = next.versions.at(-1)!.number;
                const shared = next.common.at(-1)!.number > common.number ? " 공통 기준에도 추가해 새 프로젝트부터 씁니다." : "";
                say(now > rubric.number ? `채택한 기준으로 평가 기준 v${now}을 만들었습니다.${shared}` : "제안을 모두 거절했습니다. 기준은 그대로입니다.");
              }}
            />
          ))}
          {sorted && (
            <div className="groups" role="group" aria-label="문제별 묶음">
              <div className="row"><h2>문제별 묶음</h2><span className={`tag ${sorted.isMock ? "warn" : ""}`}>{sorted.isMock ? "예시 묶음" : "AI가 묶음"}</span></div>
              {sorted.groups.toSorted((a, b) => b.feedbackIds.length - a.feedbackIds.length).map((g) => {
                const added = adopted(g.feedbackIds);
                const covered = label(g.coveredBy);
                return (
                  <details key={g.problem + g.feedbackIds[0]}>
                    <summary>
                      <b>{g.problem}</b><span className="count">{g.feedbackIds.length}건</span><span className="spacer" />
                      {added >= 0 ? <span className="tag green">기준 추가됨: {sorted.decisions![added]!.label}</span>
                        : covered ? <span className="tag">기준 있음: {covered}</span> : <span className="tag warn">기준 없음</span>}
                    </summary>
                    {entries(feedback.filter((f) => g.feedbackIds.includes(f.id)))}
                  </details>
                );
              })}
            </div>
          )}
          {loose.length > 0 && sorted && <h2>아직 묶지 않은 피드백 {loose.length}개</h2>}
          {entries(loose.toReversed())}
          {decided.length > 0 && (
            <details className="record">
              <summary>지난 제안 {decided.length}번</summary>
              {decided.toReversed().map((p) => (
                <div key={p.id} className="note">
                  <p className="hint">{formatDate(p.createdAt)} · 피드백 {p.feedbackIds.length}개 · {p.isMock ? "예시 제안" : p.model?.split("/").pop()}</p>
                  {p.items.map((_, i) => {
                    const d = p.decisions![i]!;
                    return <p key={i}><b>{d.accepted ? (d.common ? "채택 (공통에도)" : "채택") : "거절"}</b> {d.label}{d.reason && ` — ${d.reason}`}</p>;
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

/** Most often failed first, so the page answers "what goes wrong?" at a glance. */
function CriteriaTable({ criteria, checks }: { criteria: Criterion[]; checks: RubricState["checks"] }) {
  const count = (c: Criterion): Record<Verdict, number> => checks[c.id] ?? { pass: 0, needs_revision: 0, uncertain: 0 };
  return (
    <table className="criteria-table">
      <thead><tr><th>기준</th><th>중요도</th><th>통과율</th></tr></thead>
      <tbody>
        {criteria.toSorted((a, b) => count(b).needs_revision - count(a).needs_revision).map((c) => {
          const { pass, needs_revision: failed, uncertain } = count(c);
          const judged = pass + failed;
          return (
            <tr key={c.id}>
              <td><b>{c.label}</b><p className="hint">{c.definition}</p></td>
              <td><span className={`tag ${c.requirement === "hard" ? "warn" : ""}`}>{REQUIREMENT[c.requirement]}</span></td>
              <td title={`통과 ${pass}, 고쳐야 함 ${failed}, 모르겠음 ${uncertain}`}>
                {judged ? <><b>{Math.round((pass / judged) * 100)}%</b><meter min={0} max={judged} value={pass} /><p className="hint">{judged}번 중 {pass}번</p></> : <span className="hint">아직 없음</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** What people wrote, word for word, with who, when and about which result. */
function FeedbackList({ list, onOpenSession }: { list: FeedbackEntry[]; onOpenSession: (id: string) => void }) {
  return (
    <ul className="feedback-list">
      {list.map((f) => (
        <li key={f.id}>
          {f.assetId && <button className="image-button" aria-label={`${f.attemptNumber}번 결과 보기`} onClick={() => onOpenSession(f.sessionId)}><Thumb assetId={f.assetId} alt="" /></button>}
          <div>
            <p className="hint"><b>{f.author ?? "이름 없음"}</b> · {formatDate(f.createdAt)} · {kind(f)}</p>
            <p className="said">{f.text}</p>
            <p className="hint">{f.attemptNumber}번 결과 · 요청: {f.request}{f.failed.length > 0 && ` · 고쳐야 함: ${f.failed.join(", ")}`}</p>
          </div>
        </li>
      ))}
    </ul>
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

function ProposalForm({ proposal, feedback, criteria, readOnly, canEditCommon, onDecide }: {
  canEditCommon: boolean; proposal: Proposal; feedback: FeedbackEntry[]; criteria: Criterion[]; readOnly: boolean; onDecide: (decisions: Decision[]) => Promise<void>;
}) {
  const [rows, setRows] = useState(proposal.items.map(({ label, definition, requirement }) => ({ label, definition, requirement, accepted: null as boolean | null, common: false, reason: "" })));
  const { error, busy, submit } = useSubmit(async () => {
    await onDecide(rows.map((r) => ({ ...r, accepted: r.accepted!, common: r.accepted! && r.common })));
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
            {item.common && <p><span className="tag">공통 추천</span> <span className="hint">{proposal.isMock ? "화면 확인용 예시 표시입니다" : "AI가 보기에 어떤 이미지에나 맞는 기준입니다"}</span></p>}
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
                {row.accepted && canEditCommon && (
                  <label className="row"><input type="checkbox" checked={row.common} onChange={(e) => set(i, { common: e.target.checked })} />공통 기준에도 추가 (새 프로젝트부터)</label>
                )}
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
