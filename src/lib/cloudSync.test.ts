import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../types';
import { createCloudSync, FatalSyncError, type SyncBase, type SyncStatus } from './cloudSync';
import { createEmptyProject } from './defaults';

/** Datenbank mit derselben Versionsregel wie save_project() in schema.sql. */
function server(project: Project) {
  const db = { version: 1, project, deleted: false, online: true };
  const listeners = new Set<() => void>();
  const check = () => {
    if (!db.online) throw new Error('Failed to fetch');
    if (db.deleted) throw new FatalSyncError('gelöscht');
  };
  return {
    db,
    listeners,
    load: async (): Promise<SyncBase> => {
      check();
      return structuredClone({ version: db.version, project: db.project });
    },
    save: async (p: Project, version: number) => {
      check();
      if (version !== db.version) return null;
      db.project = structuredClone(p);
      return ++db.version;
    },
  };
}
type Server = ReturnType<typeof server>;

function client(s: Server, project = createEmptyProject(), initial: SyncBase | null = null) {
  const c = { project, base: initial, status: '' as SyncStatus | '', live: true };
  const wake = () => c.live && sync.wake();
  const sync = createCloudSync(
    {
      load: s.load,
      save: s.save,
      notify: () => s.listeners.forEach((l) => l !== wake && l()),
      getProject: () => c.project,
      commit: (base, p) => {
        c.base = base;
        if (p) c.project = p;
      },
      onStatus: (st) => (c.status = st),
    },
    initial,
  );
  s.listeners.add(wake);
  const edit = (patch: Partial<Project>) => {
    c.project = { ...c.project, ...patch };
    sync.changed();
  };
  return { c, sync, edit };
}

const settle = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);
let s: Server;
beforeEach(() => {
  vi.useFakeTimers();
  s = server({ ...createEmptyProject(), name: 'Online' });
});
afterEach(() => vi.useRealTimers());

describe('Online-Abgleich', () => {
  it('lädt, speichert und informiert die anderen', async () => {
    const [a, b] = [client(s), client(s)];
    void a.sync.start();
    void b.sync.start();
    await settle();
    expect(a.c.project.name).toBe('Online');
    a.edit({ name: 'Neu' });
    await settle();
    expect(s.db.project.name).toBe('Neu');
    expect(b.c.project.name).toBe('Neu');
    expect([a.c.status, b.c.status]).toEqual(['synced', 'synced']);
  });

  it('ein Rechner mit altem Stand überschreibt nichts Neueres', async () => {
    const [a, sleeper] = [client(s), client(s)];
    void a.sync.start();
    void sleeper.sync.start();
    await settle();
    sleeper.c.live = false; // schläft: bekommt keine Nachrichten
    a.edit({ venue: 'Köln' });
    await settle();
    sleeper.edit({ date: '1.2.' });
    await settle();
    expect(s.db.project).toMatchObject({ venue: 'Köln', date: '1.2.' });
    expect(a.c.project).toMatchObject({ venue: 'Köln', date: '1.2.' });
  });

  it('gleichzeitige Eingaben gehen nicht verloren', async () => {
    const [a, b] = [client(s), client(s)];
    void a.sync.start();
    void b.sync.start();
    await settle();
    a.edit({ venue: 'Köln' });
    b.edit({ date: '1.2.' });
    await settle(3000);
    for (const p of [s.db.project, a.c.project, b.c.project]) expect(p).toMatchObject({ venue: 'Köln', date: '1.2.' });
  });

  it('holt Änderungen ohne Netz nach', async () => {
    const a = client(s);
    void a.sync.start();
    await settle();
    s.db.online = false;
    a.edit({ venue: 'Köln' });
    await settle();
    expect(a.c.status).toBe('offline');
    s.db.online = true;
    await settle(6000);
    expect(a.c.status).toBe('synced');
    expect(s.db.project.venue).toBe('Köln');
  });

  it('Offline-Änderungen überstehen ein Neuladen der Seite', async () => {
    const a = client(s);
    void a.sync.start();
    await settle();
    const restored = JSON.parse(JSON.stringify({ base: a.c.base, project: { ...a.c.project, venue: 'Köln' } }));
    s.db.project.date = '1.2.';
    s.db.version++;
    const b = client(s, restored.project, restored.base);
    void b.sync.start();
    await settle();
    expect(s.db.project).toMatchObject({ venue: 'Köln', date: '1.2.' });
  });

  it('speichert Offenes beim Wechsel, ohne das neue Projekt anzufassen', async () => {
    const a = client(s);
    void a.sync.start();
    await settle();
    a.edit({ venue: 'Köln' });
    void a.sync.close(true);
    a.c.project = { ...createEmptyProject(), name: 'Anderes Projekt' };
    a.sync.changed();
    await settle(3000);
    expect(s.db.project).toMatchObject({ name: 'Online', venue: 'Köln' });
    expect(a.c.project.name).toBe('Anderes Projekt');
  });

  it('meldet ein gelöschtes Projekt statt „Online ✓“', async () => {
    const a = client(s);
    void a.sync.start();
    await settle();
    s.db.deleted = true;
    a.edit({ venue: 'Köln' });
    await settle(20000);
    expect(a.c.status).toBe('error');
    expect(a.c.project.venue).toBe('Köln');
  });
});
