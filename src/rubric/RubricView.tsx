import { useEffect, useState } from "react";
import { api } from "../api";
import { useSubmit } from "../components/dialogs";
import { Icon } from "../components/Icon";
import { Resizer } from "../components/Resizer";
import { FEEDBACK_LABEL } from "../merge/ReviewPanel";
import type { AppStatus, Criterion, Decision, FeedbackEntry, ManageState, Proposal, RubricVersion, Verdict } from "../types";
import { ENOUGH_FEEDBACK, formatDate, newFeedback } from "../util";

type Props = { status: AppStatus | null; onBack: () => void; onOpenSession: (projectId: string, sessionId: string) => void; say: (text: string) => void; onError: (error: unknown) => void };
type Draft = Pick<Criterion, "label" | "definition" | "requirement" | "prompt" | "startsOff"> & { id?: string };

const REQUIREMENT = { hard: "꼭 지킬 것", soft: "가능하면" };
const kind = (f: FeedbackEntry) => FEEDBACK_LABEL[f.type].split(":")[0];

/** The common criteria, open to everyone: what everyone wrote, and what the AI proposes to change. */
export function RubricView({ status, onBack, onOpenSession, say, onError }: Props) {
  const [state, setState] = useState<ManageState | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let current = true;
    api.manage().then((value) => current && setState(value), (problem: Error) => current && setError(problem.message));
    return () => {
      current = false;
    };
  }, []);
  if (!state) return <main className="empty">{error ? <div role="alert"><b>{error}</b><p><button onClick={onBack}>← 버전 그래프</button></p></div> : "불러오는 중…"}</main>;

  const { versions, proposals, feedback, checks } = state;
  const rubric = versions.at(-1)!;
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
  const people = (ids: string[]) => new Set(feedback.filter((f) => ids.includes(f.id)).map((f) => f.person)).size;
  const entries = (list: FeedbackEntry[]) => <FeedbackList list={list} onOpenSession={onOpenSession} />;

  const ask = async () => {
    setAsking(true);
    try {
      const next = await api.propose(live ? "live" : "mock", state);
      setState(next);
      const found = next.proposals.at(-1)!.items.length;
      say(found ? `기준 ${found}개를 제안받았습니다. 채택할지 골라 주세요.` : "새로 추가할 기준을 찾지 못했습니다. 지금 기준으로 충분해 보입니다.");
    } catch (problem) {
      onError(problem);
    } finally {
      setAsking(false);
    }
  };

  const restore = async (v: RubricVersion) => {
    try {
      setState(await api.saveCommon(rubric.number, v.criteria, `v${v.number}으로 되돌림`));
      say(`공통 기준을 v${v.number}의 내용으로 되돌렸습니다.`);
    } catch (problem) {
      onError(problem);
    }
  };

  return (
    <main className="rubric">
      <div className="merge-head">
        <button className="ghost" onClick={onBack}>← 버전 그래프</button>
        <h1>공통 기준 관리</h1>
        <span className="tag green">v{rubric.number}</span>
        <span className="spacer" />
        <span className="hint">모두가 이미지를 만들 때 쓰는 기준입니다. 고치면 모두에게 적용됩니다</span>
      </div>
      <div className="rubric-body">
        <section aria-label="지금 기준">
          <div className="row">
            <h2>지금 기준 {rubric.criteria.length}개</h2>
            <span className="spacer" />
            {!editing && <button className="small" onClick={() => setEditing(true)}><Icon name="edit" />직접 고치기</button>}
          </div>
          {editing ? (
            <EditForm
              criteria={rubric.criteria}
              onCancel={() => setEditing(false)}
              onSave={async (drafts, note) => {
                setState(await api.saveCommon(rubric.number, drafts, note));
                setEditing(false);
                say(`공통 기준 v${rubric.number + 1}을 저장했습니다. 다음에 만드는 이미지부터 모두에게 적용됩니다.`);
              }}
            />
          ) : (
            <CriteriaTable criteria={rubric.criteria} checks={checks} />
          )}
          <h2>바뀐 기록</h2>
          <ol className="history">
            {versions.toReversed().map((v) => (
              <li key={v.number}><b>v{v.number}</b> {v.note}<span className="hint">{v.createdAt && ` · ${formatDate(v.createdAt)}`}{v.author && ` · ${v.author}`}</span>{v !== rubric && !editing && <button className="small ghost" onClick={() => restore(v)}>v{v.number}으로 되돌리기</button>}</li>
            ))}
          </ol>
        </section>

        <Resizer panel="criteria" side="left" label="기준 칸 너비" />
        <section aria-label="피드백과 제안">
          <div className="row">
            <h2>쌓인 피드백 {feedback.length}개</h2><span className="hint">{people(feedback.map((f) => f.id))}명</span>
            <span className="spacer" />
            <button className="primary" disabled={asking || !status || !feedback.length || open.length > 0} onClick={ask}>{asking ? "피드백을 읽는 중…" : "✧ AI에게 기준 제안받기"}</button>
          </div>
          <p className="hint">
            {!feedback.length ? "누군가 결과에 피드백을 적고 다시 만들거나 내 기준을 추가하면 여기에 모입니다."
              : open.length ? "아래 제안을 먼저 결정해 주세요."
                : live ? "AI가 비슷한 피드백을 묶어 기준을 제안합니다. 채택은 직접 합니다. 피드백과 요청문이 Cloudflare Workers AI로 전송됩니다."
                  : "데모 모드라서 예시 제안이 나옵니다. AI가 피드백을 읽지 않습니다."}
          </p>
          {fresh >= ENOUGH_FEEDBACK && !open.length && <p className="note ready">새 피드백이 {fresh}개 쌓였습니다. 기준을 제안받기 좋은 때입니다.</p>}
          {total > 0 && <p className="note">지금까지 AI 제안 {total}개 중 {accepted}개를 채택하고 {total - accepted}개를 거절했습니다.</p>}
          {open.map((p) => (
            <ProposalForm
              key={p.id} proposal={p} feedback={feedback} criteria={versions.find((v) => v.number === p.basedOn)!.criteria}
              onDecide={async (decisions) => {
                const next = await api.decideProposal(p.id, decisions);
                setState(next);
                const now = next.versions.at(-1)!.number;
                say(now > rubric.number ? `공통 기준 v${now}을 만들었습니다. 다음에 만드는 이미지부터 모두에게 적용됩니다.` : "제안을 모두 거절했습니다. 기준은 그대로입니다.");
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
                      <b>{g.problem}</b><span className="count">{people(g.feedbackIds)}명 · {g.feedbackIds.length}번</span><span className="spacer" />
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

/** Most often failed first, so the page answers "what goes wrong?" at a glance. */
function CriteriaTable({ criteria, checks }: { criteria: Criterion[]; checks: ManageState["checks"] }) {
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
              <td><b>{c.label}</b>{(c.onlyWithBase || c.onlyInMix) && <span className="hint"> · {c.onlyInMix ? "어우러지게 섞기" : "그대로 합치기"}</span>}{c.startsOff && <span className="hint"> · 처음엔 꺼짐</span>}<p className="hint">{c.definition}</p></td>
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
function FeedbackList({ list, onOpenSession }: { list: FeedbackEntry[]; onOpenSession: (projectId: string, sessionId: string) => void }) {
  return (
    <ul className="feedback-list">
      {list.map((f) => (
        <li key={f.id}>
          <div>
            <p className="hint"><b>{f.author ?? "이름 없음"}</b> · {formatDate(f.createdAt)} · {kind(f)} {f.kept && <span className="tag green" data-tip="본인이 앞으로도 반영해 달라고 고른 피드백입니다">앞으로도 반영</span>}</p>
            <p className="said">{f.text}</p>
            {f.source ? <p className="hint">{f.source.projectName} · 요청: {f.request}{f.failed.length > 0 && ` · 고쳐야 함: ${f.failed.join(", ")}`}</p> : <p className="hint">내 기준에 직접 적음</p>}
            {f.source && <button className="small ghost" onClick={() => onOpenSession(f.source!.projectId, f.source!.sessionId)}>{f.source.attemptNumber}번 결과 보기 →</button>}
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
      <input aria-label={`${name} 지시`} data-tip="이미지를 만들 때 AI에게 보내는 문장입니다" value={value.prompt ?? ""} maxLength={300} disabled={disabled} placeholder="AI에게 보낼 문장 (영어 추천, 비우면 질문을 보냄)" onChange={(e) => onChange({ ...value, prompt: e.target.value })} />
    </>
  );
}

function EditForm({ criteria, onSave, onCancel }: { criteria: Criterion[]; onSave: (drafts: Draft[], note: string) => Promise<void>; onCancel: () => void }) {
  const [rows, setRows] = useState<(Draft & { key: string })[]>(criteria.map((c) => ({ ...c, key: c.id })));
  const [note, setNote] = useState("");
  const { error, busy, submit } = useSubmit(() => onSave(rows.map(({ id, label, definition, requirement, prompt, startsOff }) => ({ id, label, definition, requirement, prompt, startsOff })), note));
  return (
    <form className="criteria" onSubmit={submit}>
      {rows.map((row, i) => (
        <fieldset key={row.key}>
          <legend>기준 {i + 1}</legend>
          <Fields name={`기준 ${i + 1}`} value={row} onChange={(next) => setRows(rows.map((r) => (r === row ? { ...next, key: row.key } : r)))} />
          <div className="row">
            <label className="check"><input type="checkbox" checked={!row.startsOff} onChange={(e) => setRows(rows.map((r) => (r === row ? { ...r, startsOff: !e.target.checked } : r)))} />처음부터 켜기</label>
            <span className="spacer" />
            <button type="button" className="small ghost" onClick={() => setRows(rows.filter((r) => r !== row))}>✕ 빼기</button>
          </div>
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

function ProposalForm({ proposal, feedback, criteria, onDecide }: {
  proposal: Proposal; feedback: FeedbackEntry[]; criteria: Criterion[]; onDecide: (decisions: Decision[]) => Promise<void>;
}) {
  const [rows, setRows] = useState(proposal.items.map(({ label, definition, requirement, prompt }) => ({ label, definition, requirement, prompt, accepted: null as boolean | null, reason: "" })));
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
            <Fields name={`제안 ${i + 1}`} value={row} disabled={row.accepted === false} onChange={({ label, definition, requirement, prompt = "" }) => set(i, { label, definition, requirement, prompt })} />
            {old && <p className="hint">지금: {old.definition}</p>}
            <p>{item.reason}</p>
            <div className="hint">
              근거 {item.feedbackIds.length}개
              <ul>{item.feedbackIds.map((id) => <li key={id}>“{feedback.find((f) => f.id === id)?.text}”</li>)}</ul>
            </div>
            <div className="segmented" role="group" aria-label={`제안 ${i + 1} 결정`}>
              <button type="button" className="small" aria-pressed={row.accepted === true} onClick={() => set(i, { accepted: true })}>채택</button>
              <button type="button" className="small" aria-pressed={row.accepted === false} onClick={() => set(i, { accepted: false })}>거절</button>
            </div>
            {row.accepted !== null && <input aria-label={`제안 ${i + 1} 이유`} value={row.reason} maxLength={300} placeholder={row.accepted ? "채택한 이유 (선택)" : "거절한 이유 (선택)"} onChange={(e) => set(i, { reason: e.target.value })} />}
          </fieldset>
        );
      })}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy || rows.some((r) => r.accepted === null)}>{busy ? "저장하는 중…" : "결정 저장하기"}</button>
    </form>
  );
}
