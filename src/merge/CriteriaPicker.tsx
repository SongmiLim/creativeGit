import { useState } from "react";
import type { Base } from "../../server/config";
import { isOn, switchedOn, type Switches, usable } from "../store/criteria";
import type { CriteriaState } from "../types";

type Props = {
  state: CriteriaState; chosen: Switches; base: Base; disabled: boolean;
  onChoose: (next: Switches) => void; onAdd: (text: string) => Promise<void>; onRemove: (id: string) => void;
};

/** One line until it is opened. Everything in it is about the next generation. */
export function CriteriaPicker({ state, chosen, base, disabled, onChoose, onAdd, onRemove }: Props) {
  const [text, setText] = useState("");
  const common = usable(state, base);
  const groups = [...new Set(common.map((c) => c.group ?? "그 밖에"))];
  const chip = (c: { id: string; startsOff?: boolean }, label: string, tip: string) => {
    const on = isOn(c, chosen);
    return <button type="button" className="chip" aria-pressed={on} disabled={disabled} data-tip={tip} onClick={() => onChoose({ ...chosen, [c.id]: !on })}>{on ? "✓ " : ""}{label}</button>;
  };
  const add = async () => {
    if (!text.trim()) return;
    await onAdd(text);
    setText("");
  };
  return (
    <details className="picker">
      <summary data-tip="켜 둔 기준은 만들 때마다 요청문과 함께 AI에게 보냅니다">적용할 기준 <span className="count">{switchedOn(state, chosen, base).length}개</span></summary>
      <div className="picker-body">
        <p className="hint">켜 둔 기준은 요청문과 함께 AI에게 보냅니다. 많이 켠다고 결과가 더 좋아지지는 않습니다.</p>
        <div role="group" aria-label="내 기준" className="chips">
          <b>내 기준</b>
          {state.personal.map((p) => (
            <span key={p.id} className="chip-pair">
              {chip(p, p.text, isOn(p, chosen) ? "누르면 끕니다" : "누르면 켭니다")}
              <button type="button" className="chip" aria-label={`${p.text} 지우기`} data-tip="내 기준에서 지우기" disabled={disabled} onClick={() => onRemove(p.id)}>✕</button>
            </span>
          ))}
        </div>
        {/* Not a form: this sits beside other fields, and Enter must only add the criterion. */}
        <div className="row">
          <input aria-label="새 내 기준" value={text} maxLength={200} disabled={disabled} placeholder="예: 그림자는 연하게" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) add(); }} />
          <button type="button" className="small add" disabled={disabled || !text.trim()} onClick={add}>＋ 추가</button>
        </div>
        {groups.map((group) => (
          <div key={group} role="group" aria-label={`공통 기준: ${group}`} className="chips">
            <b>{group}</b>
            {common.filter((c) => (c.group ?? "그 밖에") === group).map((c) => <span key={c.id}>{chip(c, c.label, c.definition)}</span>)}
          </div>
        ))}
        {Object.keys(chosen).length > 0 && <button type="button" className="small ghost" disabled={disabled} onClick={() => onChoose({})}>처음 설정으로</button>}
      </div>
    </details>
  );
}

/** Shown once under a result made from feedback. Nothing waits for the answer. */
export function KeepQuestion({ text, onKeep, onSkip }: { text: string; onKeep: (text: string) => Promise<void>; onSkip: () => void }) {
  const [value, setValue] = useState(text.replace(/\s+/g, " ").slice(0, 200));
  const [busy, setBusy] = useState(false);
  return (
    <div className="keep" role="group" aria-label="앞으로도 반영할까요?">
      <b>이 피드백, 앞으로도 반영할까요?</b>
      <input aria-label="앞으로 반영할 내용" value={value} maxLength={200} onChange={(e) => setValue(e.target.value)} />
      <button className="small" disabled={busy || !value.trim()} data-tip="다음부터 요청문에 적지 않아도 함께 보냅니다. 사이트 관리자도 볼 수 있습니다" onClick={() => { setBusy(true); onKeep(value).finally(() => setBusy(false)); }}>＋ 내 기준에 추가</button>
      <button className="small ghost" onClick={onSkip}>이번만</button>
    </div>
  );
}
