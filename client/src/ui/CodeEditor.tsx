import { useEffect, useRef } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { cpp } from '@codemirror/lang-cpp';
import { setDiagnostics, type Diagnostic } from '@codemirror/lint';
import type { EditorView } from '@codemirror/view';

export interface Problem { line: number; col?: number; message: string; severity: 'error' | 'warning' }

const extensions = [cpp()];

export function CodeEditor({ value, onChange, problems }: { value: string; onChange(v: string): void; problems: Problem[] }) {
  const viewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc;
    const diags: Diagnostic[] = problems
      .filter((p) => p.line >= 1 && p.line <= doc.lines)
      .map((p) => {
        const line = doc.line(p.line);
        const from = Math.min(line.to, line.from + Math.max(0, (p.col ?? 1) - 1));
        return { from: p.col ? from : line.from, to: line.to > from ? line.to : from, severity: p.severity, message: p.message };
      });
    view.dispatch(setDiagnostics(view.state, diags));
  }, [problems, value]);

  return (
    <CodeMirror
      className="editor"
      value={value}
      height="100%"
      theme="dark"
      extensions={extensions}
      onChange={onChange}
      onCreateEditor={(view) => { viewRef.current = view; }}
      basicSetup={{ tabSize: 2 }}
    />
  );
}
