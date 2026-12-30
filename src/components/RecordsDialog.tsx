import { useEffect, useState } from "react";
import { api, type ExportFormat, exportCriteria, exportFeedback, exportProject, exportSession } from "../api";
import { ENOUGH_FEEDBACK, newFeedback } from "../util";
import { Dialog } from "./ui";

const FORMATS: [ExportFormat, string][] = [["csv", "엑셀"], ["json", "JSON"], ["md", "Markdown"]];

/** Downloads for everyone and, for the site owner, the way to the common criteria. */
export function RecordsDialog({ projectId, sessionId, onManage, onClose }: {
  projectId: string | null;
  sessionId: string | null;
  onManage: (() => void) | null; // only for the site owner
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fresh, setFresh] = useState(0);
  const isOwner = onManage !== null;
  useEffect(() => {
    let current = true;
    if (isOwner) api.manage().then((state) => current && setFresh(newFeedback(state).length), () => {}); // only a hint
    return () => {
      current = false;
    };
  }, [isOwner]);

  const records: { name: string; about: string; save: (format: ExportFormat) => Promise<void> }[] = [
    ...(sessionId ? [{ name: "이 합치기 기록", about: "요청문, 결과마다의 조건과 피드백", save: (f: ExportFormat) => exportSession(sessionId, f) }] : []),
    ...(projectId ? [{ name: "이 프로젝트 기록", about: "이 프로젝트의 모든 합치기 (이미지는 빠짐)", save: (f: ExportFormat) => exportProject(projectId, f) }] : []),
    { name: "모두의 피드백", about: isOwner ? "모든 프로젝트의 피드백과 사람들의 내 기준" : "공개된 모든 프로젝트에 남긴 피드백", save: exportFeedback },
    { name: "공통 기준", about: "이미지를 만들 때 함께 보내는 기준", save: exportCriteria },
  ];
  const save = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    await work().catch((problem: Error) => setError(problem.message));
    setBusy(false);
  };
  return (
    <Dialog title="기록과 기준" onClose={onClose}>
      <div className="records">
        {onManage && (
          <button className="primary" onClick={onManage}>
            ☑ 공통 기준 관리하기{fresh >= ENOUGH_FEEDBACK && <span className="tag">새 피드백 {fresh}</span>}
          </button>
        )}
        <h3>내려받기</h3>
        {records.map(({ name, about, save: work }) => (
          <div key={name} className="record-row" role="group" aria-label={name}>
            <div><b>{name}</b><p className="hint">{about}</p></div>
            <div className="segmented">
              {FORMATS.map(([format, label]) => <button key={format} className="small" disabled={busy} onClick={() => save(() => work(format))}>{label}</button>)}
            </div>
          </div>
        ))}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dialog-footer"><button onClick={onClose}>닫기</button></div>
      </div>
    </Dialog>
  );
}
