import type { Project } from '../types';
import { mergeProjects, same } from './merge';

/** Zuletzt mit der Datenbank abgeglichener Stand. */
export interface SyncBase {
  version: number;
  project: Project;
}

export type SyncStatus = 'loading' | 'saving' | 'synced' | 'offline' | 'error';

/** Fehler, bei dem Wiederholen nichts bringt (falsches Passwort, Projekt gelöscht, …). */
export class FatalSyncError extends Error {}

export interface SyncDeps {
  load: () => Promise<SyncBase>;
  /** Speichert nur, wenn online noch `version` liegt. Ergebnis: neue Version oder null (inzwischen geändert). */
  save: (project: Project, version: number) => Promise<number | null>;
  /** Sagt den anderen Bearbeitern Bescheid, dass es einen neuen Stand gibt. */
  notify: () => void;
  getProject: () => Project;
  /** Abgeglichenen Stand übernehmen; `project` fehlt, wenn der lokale Stand bleibt. */
  commit: (base: SyncBase, project?: Project) => void;
  onStatus: (status: SyncStatus, error?: unknown) => void;
  debounceMs?: number;
  retryMs?: number;
}

/**
 * Gleicht das lokale Projekt mit der Online-Kopie ab. Gespeichert wird nur auf den Stand, den man kennt.
 * Hat inzwischen jemand anderes gespeichert, wird dessen Stand geladen, zusammengeführt und dann gespeichert –
 * so überschreibt auch ein Rechner, der stundenlang geschlafen hat, nichts Neueres.
 */
export function createCloudSync(deps: SyncDeps, initial: SyncBase | null) {
  const { debounceMs = 350, retryMs = 5000 } = deps;
  let base = initial;
  let needPull = true;
  let running = false;
  let fatal = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Gesetzt nach close(): Abgleich läuft auf dieser Kopie zu Ende, ohne die Oberfläche anzufassen. */
  let detached: Project | null = null;
  let closed = false;

  const current = () => detached ?? deps.getProject();
  const status = (s: SyncStatus, e?: unknown) => {
    if (!closed) deps.onStatus(s, e);
  };
  const commit = (next: SyncBase, project?: Project) => {
    base = next;
    if (detached) detached = project ?? detached;
    else if (!closed) deps.commit(next, project);
  };

  // Nach einem Neuladen sind die Objekte neu, der Inhalt aber gleich.
  if (base && same(base.project, current())) base = { ...base, project: current() };
  const dirty = () => base !== null && current() !== base.project;

  async function run() {
    if (running || fatal) return;
    running = true;
    clearTimeout(timer);
    try {
      while (!closed || detached) {
        if (needPull) {
          needPull = false;
          if (!base) status('loading');
          const remote = await deps.load();
          if (closed && !detached) return;
          if (!base) commit(remote, remote.project);
          else if (remote.version !== base.version) {
            const local = current();
            const merged = dirty() ? mergeProjects(base.project, local, remote.project) : remote.project;
            commit(remote, same(merged, remote.project) ? remote.project : merged);
          }
        } else if (dirty()) {
          status('saving');
          const project = current();
          const version = await deps.save(project, base!.version);
          if (version === null) needPull = true;
          else {
            commit({ version, project });
            deps.notify();
          }
        } else break;
      }
      status('synced');
    } catch (e) {
      needPull = true;
      if (e instanceof FatalSyncError) fatal = true;
      else if (!closed) timer = setTimeout(() => void run(), retryMs);
      status(fatal ? 'error' : 'offline', e);
    } finally {
      running = false;
    }
  }

  return {
    start: run,
    /** Nach jeder lokalen Änderung aufrufen. */
    changed() {
      if (closed || fatal || !dirty()) return;
      status('saving');
      if (running) return;
      clearTimeout(timer);
      timer = setTimeout(() => void run(), debounceMs);
    },
    /** Online könnte es Neues geben (Nachricht, Netz wieder da, Rechner aufgewacht). */
    wake() {
      if (closed) return;
      needPull = true;
      void run();
    },
    /** Beendet den Abgleich. Mit `flush` wird Offenes noch gespeichert. */
    async close(flush: boolean) {
      if (closed) return;
      clearTimeout(timer);
      if (flush && dirty() && !fatal) detached = deps.getProject();
      closed = true;
      // Läuft gerade ein Durchgang, arbeitet er auf der Kopie weiter bis alles gespeichert ist.
      if (detached && !running) {
        needPull = false;
        await run();
      }
    },
  };
}

export type CloudSync = ReturnType<typeof createCloudSync>;
