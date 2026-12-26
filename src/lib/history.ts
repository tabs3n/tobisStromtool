import { create } from 'zustand';
import type { Project } from '../types';
import { mergeProjects } from './merge';

interface Step {
  before: Project;
  after: Project;
  at: number;
  /** Bearbeitete Stelle; null = eigenständige Aktion wie Löschen oder Verteilen. */
  place: string | null;
}

/** Schnell aufeinanderfolgende Änderungen an derselben Stelle (Tippen) zählen als ein Schritt. */
const COALESCE_MS = 600;
const LIMIT = 100;

interface HistoryState {
  past: Step[];
  future: Step[];
}

/** Verlauf nur für diese Sitzung; bewusst nicht im localStorage. */
export const useHistory = create<HistoryState>()(() => ({ past: [], future: [] }));

export const clearHistory = () => useHistory.setState({ past: [], future: [] });

export function record(before: Project, after: Project, place: string | null) {
  const now = Date.now();
  useHistory.setState(({ past }) => {
    const last = past[past.length - 1];
    if (last && place !== null && last.place === place && last.after === before && now - last.at < COALESCE_MS)
      return { past: [...past.slice(0, -1), { before: last.before, after, at: now, place }], future: [] };
    return { past: [...past, { before, after, at: now, place }].slice(-LIMIT), future: [] };
  });
}

/**
 * Macht den letzten eigenen Schritt rückgängig. Haben andere Bearbeiter seither etwas geändert, wird nur
 * der eigene Schritt herausgerechnet, deren Änderungen bleiben stehen.
 */
export function takeUndo(current: Project): Project | null {
  const { past, future } = useHistory.getState();
  const step = past[past.length - 1];
  if (!step) return null;
  const next = current === step.after ? step.before : mergeProjects(step.after, step.before, current);
  useHistory.setState({
    past: past.slice(0, -1),
    future: [...future, { before: next, after: current, at: 0, place: null }],
  });
  return next;
}

export function takeRedo(current: Project): Project | null {
  const { past, future } = useHistory.getState();
  const step = future[future.length - 1];
  if (!step) return null;
  const next = current === step.before ? step.after : mergeProjects(step.before, step.after, current);
  useHistory.setState({
    past: [...past, { before: current, after: next, at: 0, place: null }],
    future: future.slice(0, -1),
  });
  return next;
}
