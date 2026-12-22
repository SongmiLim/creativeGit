import { useEffect, useRef, type ReactNode } from "react";
import { assetUrl } from "../api";

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => event.target === ref.current && onClose()}
    >
      <div className="dialog-body">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

export function Thumb({ assetId, alt, className }: { assetId: string; alt: string; className?: string }) {
  return <img className={className} src={assetUrl(assetId, true)} alt={alt} draggable={false} />;
}

export function Lightbox({ assetId, title, onClose }: { assetId: string; title: string; onClose: () => void }) {
  return (
    <Dialog title={title} onClose={onClose}>
      <img className="lightbox" src={assetUrl(assetId)} alt={title} />
      <div className="dialog-footer">
        <button onClick={onClose}>Close</button>
      </div>
    </Dialog>
  );
}
