import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ManagedService, VmConnectionState } from '../../../shared/types';
import { statusOf } from '../util';

export function StatusBadge({ service, busy }: { service: ManagedService; busy?: boolean }) {
  const st = statusOf(service);
  return (
    <span className={`badge badge-${busy ? 'transition' : st.kind}`}>
      {busy ? <span className="spinner sm" aria-hidden /> : <span className="dot" aria-hidden />}
      {busy ? 'Working…' : st.label}
    </span>
  );
}

export function VmDot({ state, withLabel }: { state: VmConnectionState; withLabel?: boolean }) {
  const label = state === 'online' ? 'Connected' : state === 'offline' ? 'Unreachable' : 'Unknown';
  return (
    <span className={`vmstate vmstate-${state}`} title={`VM ${label.toLowerCase()}`}>
      <span className="dot" aria-hidden />
      {withLabel ? label : <span className="sr-only">{label}</span>}
    </span>
  );
}

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose(): void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
      if (e.key === 'Tab' && ref.current) {
        const f = [...ref.current.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => !(x as HTMLButtonElement).disabled);
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [onClose]);
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
        <header className="modal-head"><h2>{title}</h2><button className="icon-btn" aria-label="Close" onClick={onClose}>×</button></header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>,
    document.body,
  );
}

export const Spinner = ({ label }: { label?: string }) => (
  <div className="loading"><span className="spinner" aria-hidden />{label && <span>{label}</span>}</div>
);

export const ErrorBox = ({ children }: { children: ReactNode }) => <div className="errorbox" role="alert">{children}</div>;

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}
