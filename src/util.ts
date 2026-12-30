import { MAX_MB } from "./store/assets";
import type { RepoState, RubricState } from "./types";

export const SESSION_LABEL = { draft: "작성 중", running: "만드는 중", review: "확인할 차례", error: "오류", approved: "완료", cancelled: "그만둠" };
export const short = (id: string) => id.slice(0, 7);
export const formatDate = (iso: string) => new Date(iso).toLocaleString();
export const branchesAt = (repo: RepoState, commitId: string) =>
  repo.branches.filter((branch) => branch.commitId === commitId).map((branch) => branch.name);

/** Where to open a context menu. The keyboard menu key reports no useful pointer position. */
export function menuPoint(event: { button: number; clientX: number; clientY: number; currentTarget: Element }) {
  if (event.button === 2) return { x: event.clientX, y: event.clientY };
  const box = event.currentTarget.getBoundingClientRect();
  return { x: box.left + 20, y: box.top + Math.min(40, box.height) };
}

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];

/** Quick check on selection. Saving decodes the file and has the final say. */
export function fileProblem(file: File): string | null {
  if (!IMAGE_TYPES.includes(file.type)) return "PNG, JPG, WebP 이미지를 골라 주세요.";
  if (file.size > MAX_MB * 1024 * 1024) return `이미지는 ${MAX_MB}MB까지 올릴 수 있습니다.`;
  return null;
}

export function unusedName(repo: RepoState, name: string): string {
  const taken = new Set([...repo.branches, ...repo.archived].map((branch) => branch.name.toLowerCase()));
  let candidate = name;
  for (let i = 2; taken.has(candidate); i++) candidate = `${name}-${i}`;
  return candidate;
}

export const ENOUGH_FEEDBACK = 5; // when to suggest asking for proposals
/** Feedback no successful request for proposals has covered yet. */
export const newFeedback = ({ feedback, proposals }: RubricState) => {
  const seen = new Set(proposals.filter((p) => !p.error).flatMap((p) => p.feedbackIds));
  return feedback.filter((f) => !seen.has(f.id));
};
