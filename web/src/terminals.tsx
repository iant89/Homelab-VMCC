import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useData } from './store';

interface Tab { id: number; vmId: string; title: string; status: 'connecting' | 'open' | 'closed' | 'error'; message?: string }
interface TermApi {
  tabs: Tab[];
  activeId: number | null;
  open(vmId: string): void;
  close(id: number): void;
  select(id: number): void;
  setStatus(id: number, status: Tab['status'], message?: string): void;
}
const Ctx = createContext<TermApi>(null as never);
export const useTerminals = () => useContext(Ctx);

/** Terminal tabs live above the router, so sessions survive page navigation. */
export function TerminalsProvider({ children }: { children: ReactNode }) {
  const { vms } = useData();
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActive] = useState<number | null>(null);
  const seq = useRef(0);
  const vmsRef = useRef(vms);
  vmsRef.current = vms;

  const open = useCallback((vmId: string) => {
    const id = ++seq.current;
    setTabs((t) => {
      const n = t.filter((x) => x.vmId === vmId).length + 1;
      const name = vmsRef.current.find((v) => v.id === vmId)?.name ?? vmId;
      return [...t, { id, vmId, title: n > 1 ? `${name} (${n})` : name, status: 'connecting' }];
    });
    setActive(id);
  }, []);
  const close = useCallback((id: number) => {
    setTabs((t) => {
      const next = t.filter((x) => x.id !== id);
      setActive((a) => (a === id ? next[next.length - 1]?.id ?? null : a));
      return next;
    });
  }, []);
  const setStatus = useCallback((id: number, status: Tab['status'], message?: string) => setTabs((t) => t.map((x) => (x.id === id ? { ...x, status, message } : x))), []);

  return <Ctx.Provider value={{ tabs, activeId, open, close, select: setActive, setStatus }}>{children}</Ctx.Provider>;
}

/** Always mounted; hidden unless the /terminals route is active so xterm state is preserved. */
export function TerminalWorkspace() {
  const { tabs, activeId, close, select, open } = useTerminals();
  const { vms } = useData();
  const visible = useLocation().pathname.startsWith('/terminals');
  const [picker, setPicker] = useState('');
  return (
    <section className="terminal-workspace" hidden={!visible} aria-label="Terminals">
      <div className="page-head">
        <div><h1>Terminals</h1><p className="muted">Interactive SSH sessions using each VM's configured authentication.</p></div>
        <div className="row">
          <select value={picker} onChange={(e) => setPicker(e.target.value)} aria-label="VM to connect to">
            <option value="">Select a VM…</option>
            {vms.map((v) => <option key={v.id} value={v.id} disabled={v.status.state === 'offline'}>{v.name}{v.status.state === 'offline' ? ' (unreachable)' : ''}</option>)}
          </select>
          <button className="btn primary" disabled={!picker} onClick={() => { open(picker); }}>New terminal</button>
        </div>
      </div>
      {tabs.length === 0 ? (
        <div className="empty">No open terminals. Choose a VM above, or use “Open Terminal” from any service menu.</div>
      ) : (
        <>
          <div className="tabs" role="tablist">
            {tabs.map((t) => (
              <div key={t.id} className={`tab${t.id === activeId ? ' active' : ''}`} role="presentation">
                <button role="tab" aria-selected={t.id === activeId} onClick={() => select(t.id)}>
                  <span className={`dot term-${t.status}`} aria-hidden /> {t.title}
                </button>
                <button className="tab-close" aria-label={`Close ${t.title}`} onClick={() => close(t.id)}>×</button>
              </div>
            ))}
          </div>
          <div className="term-stack">
            {tabs.map((t) => <TerminalView key={t.id} tab={t} active={t.id === activeId && visible} />)}
          </div>
        </>
      )}
    </section>
  );
}

function TerminalView({ tab, active }: { tab: Tab; active: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const fitRef = useRef<FitAddon>();
  const { setStatus } = useTerminals();

  useEffect(() => {
    const term = new Terminal({ cursorBlink: true, fontSize: 14, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', theme: { background: '#0b0f14' }, scrollback: 5000 });
    const fit = new FitAddon();
    fitRef.current = fit;
    term.loadAddon(fit);
    term.open(host.current!);
    try { fit.fit(); } catch { /* hidden */ }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws/terminal?vmId=${encodeURIComponent(tab.vmId)}&cols=${term.cols}&rows=${term.rows}`);
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === 'data') term.write(m.data);
      else if (m.type === 'ready') setStatus(tab.id, 'open');
      else if (m.type === 'error') { setStatus(tab.id, 'error', m.message); term.writeln(`\r\n\x1b[31m${m.message}\x1b[0m`); }
      else if (m.type === 'exit') term.writeln('\r\n\x1b[33m[session closed]\x1b[0m');
    };
    ws.onclose = () => setStatus(tab.id, 'closed');
    ws.onerror = () => setStatus(tab.id, 'error', 'WebSocket error');
    const d1 = term.onData((data) => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'input', data })));
    const d2 = term.onResize(({ cols, rows }) => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'resize', cols, rows })));
    const ro = new ResizeObserver(() => { if (host.current && host.current.offsetParent) try { fit.fit(); } catch { /* ignore */ } });
    ro.observe(host.current!);
    (host.current as HTMLDivElement & { _term?: Terminal })._term = term;
    return () => { ro.disconnect(); d1.dispose(); d2.dispose(); ws.close(); term.dispose(); };
  }, [tab.id, tab.vmId, setStatus]);

  useEffect(() => {
    if (active) {
      requestAnimationFrame(() => { try { fitRef.current?.fit(); } catch { /* ignore */ } (host.current as HTMLDivElement & { _term?: Terminal })._term?.focus(); });
    }
  }, [active]);

  return (
    <div className="term-pane" hidden={!active}>
      {tab.message && <div className="term-msg">{tab.message}</div>}
      <div className="term-host" ref={host} />
    </div>
  );
}
