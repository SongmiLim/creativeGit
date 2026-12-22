import { MAX_MB } from "./store/assets";
import type { RepoState } from "./types";

export const short = (id: string) => id.slice(0, 7);
export const formatDate = (iso: string) => new Date(iso).toLocaleString();
export const branchesAt = (repo: RepoState, commitId: string) =>
  repo.branches.filter((branch) => branch.commitId === commitId).map((branch) => branch.name);

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];

/** Quick check on selection. Saving decodes the file and has the final say. */
export function fileProblem(file: File): string | null {
  if (!IMAGE_TYPES.includes(file.type)) return "Choose a PNG, JPG or WebP image.";
  if (file.size > MAX_MB * 1024 * 1024) return `Images can be up to ${MAX_MB} MB.`;
  return null;
}

export function unusedName(repo: RepoState, name: string): string {
  const taken = new Set(repo.branches.map((branch) => branch.name.toLowerCase()));
  let candidate = name;
  for (let i = 2; taken.has(candidate); i++) candidate = `${name}-${i}`;
  return candidate;
}
