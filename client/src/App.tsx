import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { compile, type CompileError } from './lang/compiler';
import { Engine } from './sim/engine';
import { Runtime } from './sim/runtime';
import { CATALOG, Part, PartType, Wire } from './sim/catalog';
import { unlockAudio, updateBuzzers, setMuted as setAudioMuted } from './sim/audio';
import { radio } from './net/radio';
import { EXAMPLES, blankProject, type Project } from './examples';
import { Workbench, type Selection, type WorkbenchHandle } from './ui/Workbench';
import { Palette, Inspector, SerialMonitor, RadioPanel, Reference, WIRE_COLORS } from './ui/Panels';
import { CodeEditor, type Problem } from './ui/CodeEditor';

type SavedProject = Project & { id?: string };
const LOCAL_KEY = 'circuitforge.project';

function loadLocal(): SavedProject {
  try {
    const p = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? 'null');
    if (p && Array.isArray(p.parts) && Array.isArray(p.wires) && typeof p.code === 'string') return p;
  } catch { /* fall through */ }
  return blankProject();
}

let idCounter = Date.now();
const newId = (prefix: string) => `${prefix}${(idCounter++).toString(36)}`;

export default function App() {
  const engine = useMemo(() => new Engine(), []);
  const [project, setProjectState] = useState<SavedProject>(loadLocal);
  const projectRef = useRef(project);
  const undo = useRef<SavedProject[]>([]);
  const redo = useRef<SavedProject[]>([]);
  const committed = useRef(project);

  const [selection, setSelection] = useState<Selection>(null);
  const [running, setRunning] = useState(false);
  const runtimeRef = useRef<Runtime | null>(null);
  const [serial, setSerial] = useState('');
  const serialBuf = useRef('');
  const [compileErrors, setCompileErrors] = useState<CompileError[]>([]);
  const [runtimeError, setRuntimeError] = useState<{ msg: string; line: number } | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [tab, setTab] = useState<'serial' | 'radio' | 'reference' | 'problems'>('serial');
  const [muted, setMuted] = useState(false);
  const [wireColor, setWireColor] = useState(WIRE_COLORS[0]);
  const [, setFrame] = useState(0);
  const [fitSignal, setFitSignal] = useState(0);
  const [modal, setModal] = useState<null | 'examples' | 'open' | 'help'>(null);
  const [wireMenu, setWireMenu] = useState(false);
  const [runStarted, setRunStarted] = useState(0);
  const [now, setNow] = useState(Date.now());
  const benchRef = useRef<WorkbenchHandle>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [room, setRoom] = useState(() => localStorage.getItem('circuitforge.room') ?? 'lab-1');
  const [boardName, setBoardName] = useState(() => localStorage.getItem('circuitforge.name') ?? `board-${Math.floor(Math.random() * 900 + 100)}`);

  const radioStatus = useSyncExternalStore(useCallback((fn) => radio.subscribe(fn), []), () => radio.status);
  const radioLog = useSyncExternalStore(useCallback((fn) => radio.subscribe(fn), []), () => radio.log);

  // Keep the engine's view of the circuit in step with React state.
  if (engine.parts !== project.parts || engine.wires !== project.wires) engine.setCircuit(project.parts, project.wires);

  // ---------------------------------------------------------------- state updates + undo
  const update = useCallback((fn: (p: SavedProject) => SavedProject, commit = true) => {
    const next = fn(projectRef.current);
    if (next === projectRef.current) return;
    projectRef.current = next;
    setProjectState(next);
    if (commit) {
      undo.current = [...undo.current.slice(-99), committed.current];
      redo.current = [];
      committed.current = next;
    }
  }, []);

  const commit = useCallback(() => {
    if (committed.current === projectRef.current) return;
    undo.current = [...undo.current.slice(-99), committed.current];
    redo.current = [];
    committed.current = projectRef.current;
  }, []);

  const replaceProject = useCallback((p: SavedProject, keepHistory = false) => {
    if (!keepHistory) { undo.current = []; redo.current = []; }
    projectRef.current = p;
    committed.current = p;
    setProjectState(p);
    setSelection(null);
    setFitSignal((n) => n + 1);
  }, []);

  const doUndo = useCallback(() => {
    const prev = undo.current.pop();
    if (!prev) return;
    redo.current.push(projectRef.current);
    projectRef.current = committed.current = { ...prev, code: projectRef.current.code };
    setProjectState(projectRef.current);
  }, []);

  const doRedo = useCallback(() => {
    const next = redo.current.pop();
    if (!next) return;
    undo.current.push(projectRef.current);
    projectRef.current = committed.current = { ...next, code: projectRef.current.code };
    setProjectState(projectRef.current);
  }, []);

  // Autosave locally.
  useEffect(() => {
    const t = setTimeout(() => localStorage.setItem(LOCAL_KEY, JSON.stringify(project)), 400);
    return () => clearTimeout(t);
  }, [project]);
  useEffect(() => { localStorage.setItem('circuitforge.room', room); localStorage.setItem('circuitforge.name', boardName); }, [room, boardName]);

  const flash = (msg: string) => { setToast(msg); setTimeout(() => setToast((t) => (t === msg ? null : t)), 2500); };

  // ---------------------------------------------------------------- circuit editing
  const addPart = useCallback((type: PartType, x: number, y: number) => {
    const id = newId(type);
    update((p) => ({ ...p, parts: [...p.parts, { id, type, x, y, rot: 0, props: { ...CATALOG[type].defaults } }] }));
    setSelection({ kind: 'part', id });
  }, [update]);

  // Clicking a part in the palette drops it in the nearest empty spot to the middle
  // of the view, so it never lands on top of the board or another part.
  const addPartAtFreeSpot = (type: PartType) => {
    const def = CATALOG[type];
    const c = benchRef.current?.viewCenter() ?? { x: 200, y: 200 };
    const boxes = projectRef.current.parts.map((p) => {
      const d = CATALOG[p.type];
      const [w, h] = p.rot % 2 ? [d.h, d.w] : [d.w, d.h];
      const cx = p.x + d.w / 2, cy = p.y + d.h / 2;
      return { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 };
    });
    const free = (x: number, y: number) => {
      const m = 25; // leave room for pins and wires
      return !boxes.some((b) => x - m < b.x1 && x + def.w + m > b.x0 && y - m < b.y1 && y + def.h + m > b.y0);
    };
    let best = { x: c.x - def.w / 2, y: c.y - def.h / 2 };
    search: for (let r = 0; r <= 900; r += 30) {
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2 - Math.PI / 2; // try above the centre first
        const x = c.x - def.w / 2 + Math.cos(ang) * r, y = c.y - def.h / 2 + Math.sin(ang) * r;
        if (free(x, y)) { best = { x, y }; break search; }
        if (r === 0) break;
      }
    }
    addPart(type, Math.round(best.x / 10) * 10, Math.round(best.y / 10) * 10);
  };

  const movePart = useCallback((id: string, x: number, y: number) => {
    update((p) => ({ ...p, parts: p.parts.map((pt) => (pt.id === id && (pt.x !== x || pt.y !== y) ? { ...pt, x, y } : pt)) }), false);
  }, [update]);

  const patchProps = useCallback((id: string, patch: Record<string, any>, doCommit = true) => {
    // Pressing a button shouldn't create an undo step.
    const transient = 'pressed' in patch;
    update((p) => ({ ...p, parts: p.parts.map((pt) => (pt.id === id ? { ...pt, props: { ...pt.props, ...patch } } : pt)) }), doCommit && !transient);
  }, [update]);

  const addWire = useCallback((a: string, b: string) => {
    const exists = projectRef.current.wires.some((w) => (w.a === a && w.b === b) || (w.a === b && w.b === a));
    if (exists) return;
    update((p) => ({ ...p, wires: [...p.wires, { id: newId('w'), a, b, color: wireColor }] }));
  }, [update, wireColor]);

  const rotatePart = useCallback((id: string) => {
    update((p) => ({ ...p, parts: p.parts.map((pt) => (pt.id === id && pt.type !== 'board' ? { ...pt, rot: (pt.rot + 1) % 4 } : pt)) }));
  }, [update]);

  const deleteSelection = useCallback(() => {
    if (!selection) return;
    if (selection.kind === 'wire') update((p) => ({ ...p, wires: p.wires.filter((w) => w.id !== selection.id) }));
    else {
      const part = projectRef.current.parts.find((x) => x.id === selection.id);
      if (!part || part.type === 'board') return;
      const prefix = part.id + ':';
      update((p) => ({
        ...p,
        parts: p.parts.filter((x) => x.id !== part.id),
        wires: p.wires.filter((w) => !w.a.startsWith(prefix) && !w.b.startsWith(prefix)),
      }));
    }
    setSelection(null);
  }, [selection, update]);

  engine.onBurnt = (ids) => update((p) => ({ ...p, parts: p.parts.map((pt) => (ids.includes(pt.id) ? { ...pt, props: { ...pt.props, burnt: true } } : pt)) }), false);

  // ---------------------------------------------------------------- run / stop
  const stop = useCallback(() => {
    runtimeRef.current?.stop();
    runtimeRef.current = null;
    engine.board.reset();
    setRunning(false);
  }, [engine]);

  const run = useCallback(() => {
    unlockAudio();
    stop();
    const res = compile(projectRef.current.code);
    if (!res.ok) {
      setCompileErrors(res.errors);
      setTab('problems');
      flash(`Can't run yet: fix the error on line ${res.errors[0].line} first`);
      return;
    }
    setCompileErrors([]);
    setRuntimeError(null);
    engine.resetWorld();
    radio.clearValues();
    serialBuf.current = '';
    setSerial('');
    const rt = new Runtime({
      board: engine.board,
      pinVoltage: (pin) => engine.pinVoltage(pin),
      serialOut: (s) => { serialBuf.current += s; },
      radio,
    });
    runtimeRef.current = rt;
    setRunning(true);
    setRunStarted(Date.now());
    setToast(null);
    setTab((t) => (t === 'problems' ? 'serial' : t));
    void rt.run(res.js, res.entry, (msg, line) => {
      setRuntimeError({ msg, line });
      serialBuf.current += `\n[runtime error on line ${line}: ${msg}]\n`;
    }).then(() => {
      if (runtimeRef.current === rt) setRunning(false);
    });
  }, [engine, stop]);

  // Check the code as you type.
  useEffect(() => {
    const t = setTimeout(() => {
      const res = compile(project.code);
      setCompileErrors(res.ok ? [] : res.errors);
    }, 500);
    return () => clearTimeout(t);
  }, [project.code]);

  // ---------------------------------------------------------------- animation / output loop
  useEffect(() => {
    let last = performance.now();
    let lastResult: unknown = null;
    let raf = 0;
    const loop = (t: number) => {
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      const r = engine.result;
      const moved = engine.animate(dt);
      const buzz = new Map<string, number>();
      for (const [id, s] of r.parts) if (s.buzzing) buzz.set(id, s.buzzing);
      updateBuzzers(buzz);
      if (serialBuf.current) {
        const chunk = serialBuf.current;
        serialBuf.current = '';
        setSerial((s) => (s + chunk).slice(-40000));
      }
      setWarnings((prev) => (prev.length === r.warnings.length && prev.every((w, i) => w === r.warnings[i]) ? prev : r.warnings));
      if (moved || r !== lastResult) { lastResult = r; setFrame((f) => (f + 1) % 1e9); }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [engine]);

  useEffect(() => () => runtimeRef.current?.stop(), []);

  // ---------------------------------------------------------------- persistence (server)
  const save = useCallback(async () => {
    const p = projectRef.current;
    try {
      const res = await fetch(p.id ? `/api/projects/${p.id}` : '/api/projects', {
        method: p.id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: p.name, code: p.code, parts: p.parts, wires: p.wires }),
      });
      if (res.status === 404 && p.id) {
        update((x) => ({ ...x, id: undefined }), false);
        return save();
      }
      if (!res.ok) throw new Error((await res.json()).error ?? res.statusText);
      const saved = await res.json();
      update((x) => ({ ...x, id: saved.id }), false);
      flash('Saved to server');
    } catch (e) {
      flash(`Save failed: ${(e as Error).message}`);
    }
  }, [update]);

  const loadProject = (p: SavedProject) => {
    stop();
    replaceProject(p);
    setModal(null);
    setSerial('');
    setRuntimeError(null);
  };

  // ---------------------------------------------------------------- keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el.closest('input, textarea, select, .cm-editor, [contenteditable]');
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === 'Enter') { e.preventDefault(); run(); return; }
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); void save(); return; }
      if (typing) return;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); return; }
      if (e.key === 'Escape') { setSelection(null); setWireMenu(false); }
      if (e.key === '?') setModal('help');
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelection(); }
      if (e.key.toLowerCase() === 'r' && !mod && selection?.kind === 'part') rotatePart(selection.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [run, save, doUndo, doRedo, deleteSelection, rotatePart, selection]);

  // Arrow keys / WASD steer the first joystick and Space presses it, while the program runs.
  useEffect(() => {
    if (!running) return;
    const held = new Set<string>();
    const KEYS: Record<string, string> = { arrowleft: 'l', a: 'l', arrowright: 'r', d: 'r', arrowup: 'u', w: 'u', arrowdown: 'd', s: 'd', ' ': 'p' };
    const apply = () => {
      const stick = projectRef.current.parts.find((pt) => pt.type === 'joystick');
      if (!stick) return false;
      const jx = held.has('l') && !held.has('r') ? 0 : held.has('r') && !held.has('l') ? 1 : 0.5;
      const jy = held.has('u') && !held.has('d') ? 0 : held.has('d') && !held.has('u') ? 1 : 0.5;
      const pressed = held.has('p');
      const pr = stick.props;
      if (pr.jx !== jx || pr.jy !== jy || !!pr.pressed !== pressed) patchProps(stick.id, { jx, jy, pressed }, false);
      return true;
    };
    const handler = (down: boolean) => (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, .cm-editor, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = KEYS[e.key.toLowerCase()];
      if (!k) return;
      if (down) held.add(k); else held.delete(k);
      if (apply()) e.preventDefault();
    };
    const onDown = handler(true), onUp = handler(false);
    const onBlur = () => { held.clear(); apply(); };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => { window.removeEventListener('keydown', onDown); window.removeEventListener('keyup', onUp); window.removeEventListener('blur', onBlur); };
  }, [running, patchProps]);

  // Tick the elapsed-time display while running.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  // ---------------------------------------------------------------- render
  const problems: Problem[] = [
    ...compileErrors.map((e) => ({ line: e.line, col: e.col, message: e.message, severity: 'error' as const })),
    ...(runtimeError ? [{ line: runtimeError.line, message: `Runtime error: ${runtimeError.msg}`, severity: 'error' as const }] : []),
  ];
  const selPart = selection?.kind === 'part' ? project.parts.find((p) => p.id === selection.id) : undefined;
  const selWire = selection?.kind === 'wire' ? project.wires.find((w) => w.id === selection.id) : undefined;
  const problemCount = problems.length + warnings.length;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="logo">⚡</span> CircuitForge</div>
        <input className="project-name" value={project.name} onChange={(e) => update((p) => ({ ...p, name: e.target.value }), false)} aria-label="Project name" />
        <div className="toolbar">
          <button onClick={() => { if (confirm('Start a new empty project? Unsaved changes to this one will be lost.')) loadProject(blankProject()); }}>New</button>
          <button onClick={() => setModal('examples')}>Examples</button>
          <button onClick={() => setModal('open')}>Open</button>
          <button onClick={() => void save()} title="Ctrl/Cmd+S">Save</button>
          <span className="sep" />
          <button onClick={doUndo} title="Undo (Ctrl/Cmd+Z)">↶</button>
          <button onClick={doRedo} title="Redo (Shift+Ctrl/Cmd+Z)">↷</button>
          <span className="sep" />
          <div className="wire-picker">
            <button onClick={() => setWireMenu((m) => !m)} title="Colour for new wires">
              <span className="swatch-dot" style={{ background: wireColor }} /> Wire colour ▾
            </button>
            {wireMenu && (
              <div className="wire-menu">
                {WIRE_COLORS.map((c) => (
                  <button key={c} className={`swatch ${c === wireColor ? 'on' : ''}`} style={{ background: c }} onClick={() => { setWireColor(c); setWireMenu(false); }} />
                ))}
              </div>
            )}
          </div>
          <button onClick={() => setModal('help')} title="How to use CircuitForge (?)">? Help</button>
          <span className="sep" />
          <button onClick={() => { setMuted(!muted); setAudioMuted(!muted); }} title="Sound">{muted ? '🔇' : '🔊'}</button>
          <span className={`net-pill ${radioStatus.room ? 'on' : ''}`} onClick={() => setTab('radio')} title="Radio link">
            📡 {radioStatus.room ? `${radioStatus.room} (${radioStatus.peers.length})` : 'offline'}
          </span>
          <span
            className={`run-status ${running ? 'running' : compileErrors.length ? 'error' : ''}`}
            onClick={() => compileErrors.length && setTab('problems')}
          >
            {running
              ? `● Running ${formatElapsed(now - runStarted)}`
              : compileErrors.length
                ? `✖ Code has ${compileErrors.length === 1 ? 'an error' : 'errors'}`
                : 'Stopped'}
          </span>
          {running ? (
            <button className="stop" onClick={stop}>■ Stop</button>
          ) : (
            <button className="run" onClick={run} title="Compile and run your code (Ctrl/Cmd+Enter)">▶ Run</button>
          )}
        </div>
      </header>

      <div className="main">
        <Palette onAdd={addPartAtFreeSpot} />
        <div className="center">
          <Workbench
            parts={project.parts}
            wires={project.wires}
            engine={engine}
            selection={selection}
            running={running}
            radioOnline={radio.connected()}
            wireColor={wireColor}
            fitSignal={fitSignal}
            onSelect={setSelection}
            onAddPart={addPart}
            onMovePart={movePart}
            onPatchProps={patchProps}
            onAddWire={addWire}
            onCommit={commit}
            onOpenExamples={() => setModal('examples')}
            ref={benchRef}
          />
          {(selPart || selWire) && (
            <Inspector
              part={selPart}
              wire={selWire}
              parts={project.parts}
              engine={engine}
              onPatchProps={patchProps}
              onRotate={rotatePart}
              onDelete={deleteSelection}
              onWireColor={(id, color) => update((p) => ({ ...p, wires: p.wires.map((w) => (w.id === id ? { ...w, color } : w)) }))}
              onClose={() => setSelection(null)}
            />
          )}
          {warnings.length > 0 && (
            <div className="warnings" onClick={() => setTab('problems')}>
              {warnings.slice(0, 3).map((w) => <div key={w}>⚠️ {w}</div>)}
            </div>
          )}
        </div>
        <div className="right">
          <div className="editor-head">
            <span>main.c</span>
            <span className={compileErrors.length ? 'err small' : 'ok small'}>
              {compileErrors.length ? `✖ line ${compileErrors[0].line}: ${compileErrors[0].message}` : '✓ compiles'}
            </span>
          </div>
          <CodeEditor value={project.code} onChange={(code) => update((p) => ({ ...p, code }), false)} problems={problems} />
          <div className="console">
            <div className="tabs">
              <button className={tab === 'serial' ? 'on' : ''} onClick={() => setTab('serial')}>Serial monitor</button>
              <button className={tab === 'radio' ? 'on' : ''} onClick={() => setTab('radio')}>Radio</button>
              <button className={tab === 'problems' ? 'on' : ''} onClick={() => setTab('problems')}>Problems{problemCount ? ` (${problemCount})` : ''}</button>
              <button className={tab === 'reference' ? 'on' : ''} onClick={() => setTab('reference')}>Reference</button>
            </div>
            <div className="tab-body">
              {tab === 'serial' && (
                <SerialMonitor text={serial} running={running} onClear={() => setSerial('')} onSend={(s) => runtimeRef.current?.serialInput(s)} />
              )}
              {tab === 'radio' && (
                <RadioPanel
                  status={radioStatus}
                  log={radioLog}
                  room={room}
                  name={boardName}
                  onRoom={setRoom}
                  onName={setBoardName}
                  onJoin={() => radio.join(room, boardName)}
                  onLeave={() => radio.leave()}
                />
              )}
              {tab === 'problems' && (
                <div className="problems">
                  {problemCount === 0 && <div className="muted">No problems. 🎉</div>}
                  {problems.map((p, i) => <div key={i} className="err">✖ Line {p.line}: {p.message}</div>)}
                  {warnings.map((w) => <div key={w} className="warn">⚠️ {w}</div>)}
                </div>
              )}
              {tab === 'reference' && <Reference />}
            </div>
          </div>
        </div>
      </div>

      {modal === 'examples' && (
        <Modal title="Examples" onClose={() => setModal(null)}>
          <div className="example-grid">
            {EXAMPLES.map((ex) => (
              <button key={ex.name} className="example" onClick={() => loadProject(structuredClone({ name: ex.name, code: ex.code, parts: ex.parts, wires: ex.wires }))}>
                <b>{ex.name}</b>
                <span className="muted small">{ex.description}</span>
              </button>
            ))}
          </div>
        </Modal>
      )}
      {modal === 'help' && <HelpDialog onClose={() => setModal(null)} />}
      {modal === 'open' && <OpenDialog onClose={() => setModal(null)} onOpen={loadProject} currentId={project.id} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose(): void; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-bg" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal">
        <div className="modal-head"><h3>{title}</h3><button onClick={onClose}>✕</button></div>
        {children}
      </div>
    </div>
  );
}

function OpenDialog({ onClose, onOpen, currentId }: { onClose(): void; onOpen(p: SavedProject): void; currentId?: string }) {
  const [list, setList] = useState<{ id: string; name: string; updatedAt: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => fetch('/api/projects').then((r) => r.json()).then(setList).catch(() => setError('Could not reach the server.'));
  useEffect(() => { void refresh(); }, []);
  const open = async (id: string) => {
    const res = await fetch(`/api/projects/${id}`);
    if (!res.ok) { setError('Could not load project'); return; }
    const p = await res.json();
    onOpen({ id: p.id, name: p.name, code: p.code, parts: p.parts as Part[], wires: p.wires as Wire[] });
  };
  const remove = async (id: string, name: string) => {
    if (!confirm(`Delete "${name}" from the server?`)) return;
    await fetch(`/api/projects/${id}`, { method: 'DELETE' });
    void refresh();
  };
  return (
    <Modal title="Open a saved project" onClose={onClose}>
      {error && <div className="err">{error}</div>}
      {!list && !error && <div className="muted">Loading…</div>}
      {list?.length === 0 && <div className="muted">No saved projects yet. Use Save to store one on the server.</div>}
      <div className="open-list">
        {list?.map((p) => (
          <div key={p.id} className={`open-row ${p.id === currentId ? 'current' : ''}`}>
            <button className="link" onClick={() => void open(p.id)}><b>{p.name}</b></button>
            <span className="muted small">{new Date(p.updatedAt).toLocaleString()}</span>
            <button className="danger small" onClick={() => void remove(p.id, p.name)}>Delete</button>
          </div>
        ))}
      </div>
    </Modal>
  );
}

function formatElapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function HelpDialog({ onClose }: { onClose(): void }) {
  const rows: [string, string][] = [
    ['Add a part', 'Click it in the Parts list, or drag it onto the bench'],
    ['Wire two pins', 'Drag from one pin to another (or click one pin, then the other)'],
    ['See what a pin is', 'Hover it: you get its name and live voltage'],
    ['Select', 'Click a part or wire; its settings appear at the top right'],
    ['Move / rotate / delete', 'Drag a part · press R · press Delete (or use the buttons in its panel)'],
    ['Press a button', 'Hold the mouse on its red cap'],
    ['Flip a switch', 'Click it'],
    ['Turn a knob', 'Drag the potentiometer knob up or down'],
    ['Change light / temperature', 'Select the sensor and use its slider'],
    ['Pan / zoom', 'Drag empty space · scroll or pinch (⤢ fits everything)'],
    ['Run your code', '▶ Run, or Ctrl/Cmd+Enter. Errors show in the editor and the Problems tab'],
    ['Undo / redo', 'Ctrl/Cmd+Z · Shift+Ctrl/Cmd+Z'],
    ['Save to the server', 'Save, or Ctrl/Cmd+S. Your work is also kept in this browser automatically'],
    ['Link two computers', 'Radio tab: join the same room on both, then use radioSend / radioRead'],
  ];
  return (
    <Modal title="How to use CircuitForge" onClose={onClose}>
      <table className="help-table">
        <tbody>
          {rows.map(([what, how]) => <tr key={what}><th>{what}</th><td>{how}</td></tr>)}
        </tbody>
      </table>
      <p className="muted small">New to circuits? Open <b>Examples</b> and start with <b>Blink</b>. The <b>Reference</b> tab below the editor lists every function you can call from C.</p>
    </Modal>
  );
}
