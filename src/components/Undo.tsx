import { useEffect } from 'react';
import { useHistory } from '../lib/history';
import { useStore } from '../store';

export function UndoButtons() {
  const canUndo = useHistory((h) => h.past.length > 0);
  const canRedo = useHistory((h) => h.future.length > 0);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  return (
    <>
      <button className="btn icon" disabled={!canUndo} title="Rückgängig (Strg+Z)" aria-label="Rückgängig" onClick={undo}>
        ↶
      </button>
      <button className="btn icon" disabled={!canRedo} title="Wiederholen (Strg+Y)" aria-label="Wiederholen" onClick={redo}>
        ↷
      </button>
    </>
  );
}

/** Strg/Cmd+Z, Strg+Y und Strg/Cmd+Umschalt+Z für das ganze Projekt. */
export function useUndoKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      // Suchfeld, Passwort usw. gehören nicht zum Projekt und behalten das Rückgängig des Browsers.
      if (e.target instanceof Element && e.target.closest('[data-local-input]')) return;
      if (useStore.getState().cloudStatus === 'loading') return;
      e.preventDefault();
      // Zahlenfelder zeigen beim Tippen ihren eigenen Text; erst nach dem Verlassen den Projektwert.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      if (key === 'y' || e.shiftKey) useStore.getState().redo();
      else useStore.getState().undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

export function Notice() {
  const notice = useStore((s) => s.notice);
  const setNotice = useStore((s) => s.setNotice);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 9000);
    return () => clearTimeout(t);
  }, [notice, setNotice]);
  if (!notice) return null;
  return (
    <div className="notice" role="status">
      {notice}
      <button className="btn icon" title="Schließen" aria-label="Schließen" onClick={() => setNotice(null)}>
        ✕
      </button>
    </div>
  );
}
