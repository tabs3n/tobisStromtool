import { useEffect } from 'react';
import { useStore } from '../store';
import { stashProject } from './backup';
import {
  PASSWORD_MISSING,
  joinCloudChannel,
  loadCloudProject,
  saveCloudProject,
  type CloudChannel,
} from './cloud';
import { createCloudSync } from './cloudSync';

/** Projekt-ID aus dem URL-Hash (#p=<uuid>). */
export function readCloudId(): string | null {
  const m = /[#&]p=([0-9a-fA-F-]{36})/.exec(window.location.hash);
  return m ? m[1] : null;
}

export function setCloudHash(id: string | null) {
  history.replaceState(null, '', id ? `#p=${id}` : window.location.pathname + window.location.search);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Hält das lokale Projekt und die Online-Kopie (falls ein #p=-Link aktiv ist) synchron. */
export function useCloudSync() {
  const cloudId = useStore((s) => s.cloudId);
  const cloudNonce = useStore((s) => s.cloudNonce);
  const setCloud = useStore((s) => s.setCloud);

  useEffect(() => {
    const sync = () => setCloud(readCloudId());
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, [setCloud]);

  useEffect(() => {
    if (!cloudId) return;
    const store = useStore.getState;
    const initial = store().cloudBase?.id === cloudId ? store().cloudBase : null;
    // Ohne bekannten Online-Stand ersetzt das Laden das aktuelle Projekt.
    if (!initial) stashProject(store().project);

    let channel: CloudChannel | undefined;
    const sync = createCloudSync(
      {
        load: () => loadCloudProject(cloudId),
        save: (project, version) => saveCloudProject(cloudId, project, version),
        notify: () => channel?.notify(),
        getProject: () => store().project,
        commit: (base, project) => store().commitCloud({ id: cloudId, ...base }, project),
        onStatus: (status, e) => {
          store().setCloudStatus(status, e === undefined ? undefined : msg(e));
          // Passwort fehlt oder ist falsch → Projekt-Browser mit Passwortabfrage öffnen.
          if (e && (msg(e) === PASSWORD_MISSING || msg(e) === 'Falsches Passwort')) store().setBrowserOpen(true);
        },
      },
      initial,
    );
    void sync.start();
    try {
      channel = joinCloudChannel(cloudId, sync.wake);
    } catch {
      /* nicht konfiguriert – die Meldung kommt vom Laden */
    }

    const unsub = useStore.subscribe((state, prev) => {
      // Sofort beenden, solange der Store noch das alte Projekt hält.
      if (state.cloudId !== cloudId) void sync.close(true);
      else if (state.project !== prev.project) sync.changed();
    });
    const wake = () => document.visibilityState === 'visible' && sync.wake();
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);

    return () => {
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
      unsub();
      void sync.close(false);
      channel?.close();
    };
  }, [cloudId, cloudNonce]);
}
