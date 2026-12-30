import { useEffect, useState } from "react";
import { api, type ExportFormat, exportCriteria, exportFeedback, exportProject, exportSession } from "../api";
import { ENOUGH_FEEDBACK, newFeedback } from "../util";
import { Dialog } from "./ui";

const FORMATS: [ExportFormat, string][] = [["csv", "엑셀"], ["json", "JSON"], ["md", "Markdown"]];

/** The way to the common criteria, and downloads. For everyone. */
export function RecordsDialog({ projectId, sessionId, isOwner, onManage, onClose }: {
  projectId: string | null;
  sessionId: string | null;
  isOwner: boolean;
  onManage: () => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fresh, setFresh] = useState(0);
  useEffect(() => {
    let current = true;
    api.manage().then((state) => current && setFresh(newFeedback(state).length), () => {}); // only a hint
    return () => {
      current = false;
    };
  }, []);

  const records: { name: string; about: string; save: (format: ExportFormat) => Promise<void> }[] = [
    ...(sessionId ? [{ name: "이 합치기 기록", about: "요청문, 결과마다의 조건과 피드백", save: (f: ExportFormat) => exportSession(sessionId, f) }] : []),
    ...(projectId ? [{ name: "이 프로젝트 기록", about: "이 프로젝트의 모든 merge 기록 (이미지는 빠짐)", save: (f: ExportFormat) => exportProject(projectId, f) }] : []),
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
    <Dialog title="관리" onClose={onClose}>
      <div className="records">
        <div className="record-row" role="group" aria-label="기준 관리">
          <div><b>기준 관리</b><p className="hint">쌓인 피드백, AI의 기준 제안, 지금 쓰는 공통 기준</p></div>
          <button className="small primary" onClick={onManage}>
            열기{fresh >= ENOUGH_FEEDBACK && <span className="tag">새 피드백 {fresh}</span>}
          </button>
        </div>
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
