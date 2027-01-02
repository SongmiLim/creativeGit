import { grade } from "../../server/loop";
import { useJudging } from "../store/judging";
import type { Attempt } from "../types";

/** While an image is checked: each judge's score as soon as it is in. */
export function JudgeProgress({ attempt }: { attempt: Attempt }) {
  const reports = useJudging(attempt.id);
  const { judges = [], pixels } = attempt.config?.workflow.evaluator ?? {};
  if (!judges.length) return null;
  const compares = pixels && reports.some((r) => r.name === pixels.name); // only some requests can be compared
  return (
    <ul className="judges" aria-label="채점자별 점수">
      {[...(compares ? [pixels] : []), ...judges].map(({ name }) => {
        const report = reports.find((r) => r.name === name);
        return (
          <li key={name}>
            <span>{name === pixels?.name ? "코드" : "채점자 AI"} · {name}</span>
            <b>{!report ? "채점 중…" : report.error ? "답하지 못함" : report.percent === null ? "판단할 수 없음" : `${report.percent}점`}</b>
            {report && !report.error && <small>{report.worst ?? "부족한 점을 찾지 못했습니다."}</small>}
          </li>
        );
      })}
    </ul>
  );
}

/** One line for an image that was sent back: its score, and what each judge gave. */
export function SentBack({ attempt }: { attempt: Attempt }) {
  const { evaluation, config } = attempt;
  const loop = config?.workflow.loop;
  if (!evaluation || !loop) return null;
  const judges = (evaluation.judges ?? []).filter((j) => !j.error);
  return (
    <p>
      {attempt.number}번은 {grade(evaluation, loop)?.percent}점이라 되돌렸습니다.
      {judges.length > 1 && <small> ({judges.map((j) => `${j.name} ${grade({ ...evaluation, rows: j.rows }, loop)?.percent ?? "-"}`).join(" · ")})</small>}
    </p>
  );
}
