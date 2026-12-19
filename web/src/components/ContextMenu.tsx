import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export type MenuEntry =
  | 'separator'
  | { id: string; label: string; icon?: ReactNode; disabled?: boolean; /** shown as tooltip, explains why disabled */ reason?: string; onSelect(): void };

interface OpenState { ownerId: string; trigger: HTMLElement; items: MenuEntry[] }

/** Module-level singleton: guarantees only one context menu is open at a time. */
let current: OpenState | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

export function closeMenu(restoreFocus = false) {
  const prev = current;
  current = null;
  emit();
  if (restoreFocus) prev?.trigger.focus();
}
/** Toggle the menu for `ownerId`; opening a second menu replaces the first. */
export function toggleMenu(ownerId: string, trigger: HTMLElement, items: MenuEntry[]) {
  if (current?.ownerId === ownerId) return closeMenu();
  current = { ownerId, trigger, items };
  emit();
}
export const useMenuOpenFor = (ownerId: string) => useSyncExternalStore(subscribe, () => current?.ownerId === ownerId);

const isSheet = () => window.matchMedia('(max-width: 640px)').matches;

/** Render once near the app root. */
export function MenuHost() {
  const state = useSyncExternalStore(subscribe, () => current);
  if (!state) return null;
  return createPortal(<Menu key={state.ownerId} state={state} />, document.body);
}

function Menu({ state }: { state: OpenState }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; flipped: boolean } | null>(null);
  const sheet = isSheet();
  const { items, trigger } = state;

  // Position near the trigger, flip above / clamp to the viewport edges.
  useLayoutEffect(() => {
    if (sheet) return setPos({ top: 0, left: 0, flipped: false });
    const menu = ref.current!;
    const a = trigger.getBoundingClientRect();
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const pad = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let top = a.bottom + 4;
    let flipped = false;
    if (top + h > vh - pad && a.top - 4 - h >= pad) { top = a.top - 4 - h; flipped = true; }
    top = Math.max(pad, Math.min(top, vh - h - pad));
    const left = Math.max(pad, Math.min(a.right - w, vw - w - pad));
    setPos({ top, left, flipped });
  }, [sheet, trigger, items]);

  // Focus first enabled item once positioned.
  useEffect(() => {
    if (pos) ref.current?.querySelector<HTMLElement>('[role=menuitem]:not([aria-disabled=true])')?.focus({ preventScroll: true });
  }, [pos !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dismissal: outside press, Escape (handled on menu keydown + global), scroll/resize.
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || trigger.contains(t)) return; // trigger click toggles itself
      closeMenu();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); } };
    const onScroll = (e: Event) => { if (!ref.current?.contains(e.target as Node)) closeMenu(); };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    const onResize = () => closeMenu();
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [trigger]);

  const focusables = () => [...ref.current!.querySelectorAll<HTMLElement>('[role=menuitem]:not([aria-disabled=true])')];
  const onKeyDown = (e: React.KeyboardEvent) => {
    const els = focusables();
    const i = els.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => { e.preventDefault(); els[(n + els.length) % els.length]?.focus(); };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'Tab') closeMenu();
    else if (e.key.length === 1 && /\S/.test(e.key)) {
      const next = [...els.slice(i + 1), ...els.slice(0, i + 1)].find((el) => el.textContent?.trim().toLowerCase().startsWith(e.key.toLowerCase()));
      next?.focus();
    }
  };

  const menu = (
    <div
      ref={ref}
      role="menu"
      aria-orientation="vertical"
      className={`ctx-menu${sheet ? ' ctx-sheet' : ''}`}
      style={sheet ? undefined : { top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? 'visible' : 'hidden' }}
      onKeyDown={onKeyDown}
      onClick={(e) => e.stopPropagation()}
    >
      {items.map((it, i) =>
        it === 'separator' ? (
          <div key={`s${i}`} role="separator" className="ctx-sep" />
        ) : (
          <button
            key={it.id}
            role="menuitem"
            tabIndex={-1}
            aria-disabled={it.disabled || undefined}
            title={it.disabled ? it.reason : undefined}
            className="ctx-item"
            onClick={(e) => {
              e.stopPropagation();
              if (it.disabled) return;
              closeMenu();
              it.onSelect();
            }}
          >
            <span className="ctx-icon" aria-hidden>{it.icon}</span>
            {it.label}
          </button>
        ),
      )}
    </div>
  );
  return sheet ? <div className="ctx-backdrop" onPointerDown={() => closeMenu()}>{menu}</div> : menu;
}

/** The three-dot trigger button. */
export function MenuButton({ ownerId, label, getItems }: { ownerId: string; label: string; getItems: () => MenuEntry[] }) {
  const open = useMenuOpenFor(ownerId);
  return (
    <button
      className={`icon-btn kebab${open ? ' active' : ''}`}
      aria-label={label}
      aria-haspopup="menu"
      aria-expanded={open}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation(); // never triggers row selection / navigation
        toggleMenu(ownerId, e.currentTarget, getItems());
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) toggleMenu(ownerId, e.currentTarget, getItems()); }
      }}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden><circle cx="12" cy="5" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="12" cy="19" r="2" /></svg>
    </button>
  );
}
