import { useEffect, useState, type FormEvent } from "react";
import type { RepoState } from "../types";
import { fileProblem, IMAGE_TYPES, unusedName } from "../util";
import { Dialog } from "./ui";

/** Runs a submit once at a time and shows its error inside the dialog. */
export function useSubmit(action: () => Promise<void>) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (problem) {
      setError((problem as Error).message);
      setBusy(false);
    }
  };
  return { error, busy, submit };
}

export function Footer({ busy, error, label, onClose, disabled }: { busy: boolean; error: string; label: string; onClose: () => void; disabled?: boolean }) {
  return (
    <>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="dialog-footer">
        <button type="button" onClick={onClose}>Cancel</button>
        <button className="primary" disabled={busy || disabled}>{busy ? "Working…" : label}</button>
      </div>
    </>
  );
}

export function BranchDialog({ repo, commitId, onCreate, onClose }: {
  repo: RepoState;
  commitId: string;
  onCreate: (name: string, checkout: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(unusedName(repo, "exploration"));
  const [checkout, setCheckout] = useState(true);
  const { error, busy, submit } = useSubmit(() => onCreate(name, checkout));
  const commit = repo.commits.find((c) => c.id === commitId);
  return (
    <Dialog title="Create branch" onClose={onClose}>
      <form onSubmit={submit}>
        <p>Starts at “{commit?.message}”.</p>
        <label>Branch name<input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={checkout} onChange={(e) => setCheckout(e.target.checked)} /> Check out the new branch</label>
        <Footer busy={busy} error={error} label="Create branch" onClose={onClose} />
      </form>
    </Dialog>
  );
}

export type CommitTarget = { message: string; branch: string; expectedTip: string | null; createBranch: boolean };

export function ImportDialog({ repo, onCommit, onClose }: {
  repo: RepoState;
  onCommit: (file: File, target: CommitTarget) => Promise<void>;
  onClose: () => void;
}) {
  const { branch: headBranch, commitId: headCommit } = repo.head;
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [message, setMessage] = useState("");
  const [destination, setDestination] = useState<"head" | "new" | "existing" | "root">(headBranch ? "head" : "new");
  const [newName, setNewName] = useState(unusedName(repo, "exploration"));
  const [existing, setExisting] = useState("");

  useEffect(() => {
    if (!file) return;
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  const { error, busy, submit } = useSubmit(async () => {
    const problem = file ? fileProblem(file) : "Choose an image.";
    if (problem) throw new Error(problem);
    if (destination === "root") {
      await onCommit(file!, { message, branch: newName, expectedTip: null, createBranch: true });
    } else if (headBranch) {
      await onCommit(file!, { message, branch: headBranch, expectedTip: headCommit, createBranch: false });
    } else if (destination === "new") {
      await onCommit(file!, { message, branch: newName, expectedTip: headCommit, createBranch: true });
    } else {
      const target = repo.branches.find((b) => b.name === existing);
      if (!target) throw new Error("Choose a branch.");
      await onCommit(file!, { message, branch: target.name, expectedTip: target.commitId, createBranch: false });
    }
  });

  return (
    <Dialog title="Commit image" onClose={onClose}>
      <form onSubmit={submit}>
        {!headBranch && <p>HEAD is detached, so choose where to save this image.</p>}
        {!headCommit && <p>Adds the first commit to <b>{headBranch}</b>.</p>}
        <label>
          Image (PNG, JPG or WebP)
          <input
            type="file"
            accept={IMAGE_TYPES.join(",")}
            onChange={(event) => {
              const chosen = event.target.files?.[0] ?? null;
              setFile(chosen);
              if (chosen && !message) setMessage(chosen.name.replace(/\.[^.]+$/, ""));
            }}
          />
        </label>
        {file && url && <img className="dialog-preview" src={url} alt="Selected file" />}
        <label>Commit message<input value={message} maxLength={200} onChange={(e) => setMessage(e.target.value)} /></label>
        {headCommit && (
          <fieldset>
            <legend>Save to</legend>
            {headBranch ? (
              <label className="check"><input type="radio" name="destination" checked={destination === "head"} onChange={() => setDestination("head")} /> Continue from the current version ({headBranch})</label>
            ) : (
              <>
                <label className="check"><input type="radio" name="destination" checked={destination === "new"} onChange={() => setDestination("new")} /> New branch from this commit</label>
                <label className="check"><input type="radio" name="destination" checked={destination === "existing"} onChange={() => setDestination("existing")} /> Latest commit of an existing branch</label>
              </>
            )}
            {destination === "existing" && (
              <select aria-label="Existing branch" value={existing} onChange={(e) => setExisting(e.target.value)}>
                <option value="">Choose a branch</option>
                {repo.branches.map((b) => <option key={b.name}>{b.name}</option>)}
              </select>
            )}
            <label className="check"><input type="radio" name="destination" checked={destination === "root"} onChange={() => setDestination("root")} /> Start something new, not based on any image here</label>
            {(destination === "new" || destination === "root") && <input aria-label="New branch name" value={newName} maxLength={40} onChange={(e) => setNewName(e.target.value)} />}
          </fieldset>
        )}
        <Footer busy={busy} error={error} label="Commit image" onClose={onClose} disabled={!file} />
      </form>
    </Dialog>
  );
}

export function ProjectDialog({ onCreate, onClose }: { onCreate: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState("");
  const { error, busy, submit } = useSubmit(() => onCreate(name));
  return (
    <Dialog title="New project" onClose={onClose}>
      <form onSubmit={submit}>
        <label>Project name<input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
        <Footer busy={busy} error={error} label="Create project" onClose={onClose} />
      </form>
    </Dialog>
  );
}

export function ConfirmDialog({ title, text, label, onConfirm, onClose }: { title: string; text: string; label: string; onConfirm: () => Promise<void>; onClose: () => void }) {
  const { error, busy, submit } = useSubmit(onConfirm);
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={submit}>
        <p>{text}</p>
        <Footer busy={busy} error={error} label={label} onClose={onClose} />
      </form>
    </Dialog>
  );
}
