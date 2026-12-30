import { createContext, useContext, useEffect, useRef, type ImgHTMLAttributes, type ReactNode } from "react";

/** Address of the open project's images. */
export const ImageBase = createContext("");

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

/** An image of the open project. */
export function AssetImage({ assetId, thumb = false, ...rest }: { assetId: string; thumb?: boolean } & ImgHTMLAttributes<HTMLImageElement>) {
  return <img {...rest} src={`${useContext(ImageBase)}/${assetId}${thumb ? "-thumb" : ""}`} />;
}

export function Thumb({ assetId, alt, className }: { assetId: string; alt: string; className?: string }) {
  return <AssetImage assetId={assetId} thumb className={className} alt={alt} draggable={false} />;
}

export function Lightbox({ assetId, title, onClose }: { assetId: string; title: string; onClose: () => void }) {
  return (
    <Dialog title={title} onClose={onClose}>
      <AssetImage className="lightbox" assetId={assetId} alt={title} />
      <div className="dialog-footer">
        <button onClick={onClose}>Close</button>
      </div>
    </Dialog>
  );
}

/** The Git word for an action, small beside its everyday Korean name. */
export const GitTerm = ({ children }: { children: ReactNode }) => <span className="git-term" lang="en">{children}</span>;
