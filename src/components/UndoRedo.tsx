import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useRef, useState } from 'react';
import { nextRedo, nextUndo, redo, undo } from '../history';

/** Undo and Redo buttons, plus Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z and Ctrl+Y. */
export function UndoRedo() {
  // null = nothing to do (useLiveQuery gives undefined while loading).
  const toUndo = useLiveQuery(async () => (await nextUndo()) ?? null);
  const toRedo = useLiveQuery(async () => (await nextRedo()) ?? null);
  const [message, setMessage] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const run = useCallback(async (direction: 'undo' | 'redo') => {
    let text: string;
    try {
      const result = await (direction === 'undo' ? undo() : redo());
      if (!result) return;
      text = result.ok ? `${direction === 'undo' ? 'Undid' : 'Redid'}: ${result.label}` : result.message;
    } catch (e) {
      text = `Couldn't ${direction}: ${(e as Error).message}`;
    }
    setMessage(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(''), 5000);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      // In a text box, these keys undo typing, as usual.
      if ((e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable="true"]')) return;
      // Don't change things behind an open pop-up.
      if (document.querySelector('[role="dialog"]')) return;
      const key = e.key.toLowerCase();
      const direction = key === 'z' ? (e.shiftKey ? 'redo' : 'undo') : key === 'y' ? 'redo' : null;
      if (!direction) return;
      e.preventDefault();
      run(direction);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [run]);

  return (
    <div className="undo-redo">
      <span className="muted msg" role="status">
        {message}
      </span>
      <button className="btn small" disabled={!toUndo} onClick={() => run('undo')} title={toUndo ? `Undo: ${toUndo.label}` : 'Nothing to undo'}>
        ↶ Undo
      </button>
      <button className="btn small" disabled={!toRedo} onClick={() => run('redo')} title={toRedo ? `Redo: ${toRedo.label}` : 'Nothing to redo'}>
        ↷ Redo
      </button>
    </div>
  );
}
