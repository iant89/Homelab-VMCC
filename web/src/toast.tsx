import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';

type Kind = 'info' | 'success' | 'error' | 'progress';
interface Toast { id: number; kind: Kind; title: string; detail?: string }
interface ToastApi {
  /** Show or update a toast; returns its id. Progress toasts stay until updated. */
  show(kind: Kind, title: string, detail?: string, replaceId?: number): number;
  dismiss(id: number): void;
}
const Ctx = createContext<ToastApi>(null as never);
export const useToast = () => useContext(Ctx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    window.clearTimeout(timers.current.get(id));
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);

  const show = useCallback((kind: Kind, title: string, detail?: string, replaceId?: number) => {
    const id = replaceId ?? ++seq.current;
    window.clearTimeout(timers.current.get(id));
    setToasts((t) => (t.some((x) => x.id === id) ? t.map((x) => (x.id === id ? { id, kind, title, detail } : x)) : [...t, { id, kind, title, detail }]));
    if (kind !== 'progress') timers.current.set(id, window.setTimeout(() => dismiss(id), kind === 'error' ? 9000 : 5000));
    return id;
  }, [dismiss]);

  return (
    <Ctx.Provider value={{ show, dismiss }}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`}>
            {t.kind === 'progress' && <span className="spinner" aria-hidden />}
            <div className="toast-body">
              <strong>{t.title}</strong>
              {t.detail && <div className="toast-detail">{t.detail}</div>}
            </div>
            <button className="icon-btn" aria-label="Dismiss" onClick={() => dismiss(t.id)}>×</button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
