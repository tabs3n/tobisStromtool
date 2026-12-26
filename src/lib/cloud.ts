import { createClient, type RealtimeChannel } from '@supabase/supabase-js';
import type { Project } from '../types';
import { FatalSyncError, type SyncBase } from './cloudSync';
import { parseProjectFile } from './projectFile';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const cloudConfigured = Boolean(url && key);

const client = cloudConfigured ? createClient(url!, key!, { auth: { persistSession: false } }) : null;

function need() {
  if (!client) throw new Error('Online-Speicher nicht konfiguriert (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY fehlen).');
  return client;
}

/* ── Team-Passwort (nur im Browser gemerkt) ──────────────────────────── */

const PASS_KEY = 'stromtool-team-password';
export const PASSWORD_MISSING = 'Passwort fehlt';

export function getPassword(): string | null {
  try {
    return localStorage.getItem(PASS_KEY);
  } catch {
    return null;
  }
}

export function setPassword(pass: string | null) {
  try {
    if (pass) localStorage.setItem(PASS_KEY, pass);
    else localStorage.removeItem(PASS_KEY);
  } catch {
    /* Speicher gesperrt – Passwort gilt dann nur bis zum Neuladen nicht */
  }
}

function pass(): string {
  const p = getPassword();
  if (!p) throw new FatalSyncError(PASSWORD_MISSING);
  return p;
}

export async function checkPassword(candidate: string): Promise<boolean> {
  const { data, error } = await need().rpc('check_password', { p_pass: candidate });
  if (error) throw new Error(error.message);
  return data === true;
}

/* ── Projekte ────────────────────────────────────────────────────────── */

export interface ProjectSummary {
  id: string;
  name: string | null;
  venue: string | null;
  date: string | null;
  updated_at: string;
}

export async function listCloudProjects(): Promise<ProjectSummary[]> {
  const { data, error } = await need().rpc('list_projects', { p_pass: pass() });
  if (error) throw toError(error);
  return (data ?? []) as ProjectSummary[];
}

/** Aus Datenbank- und Netzfehlern wird „endgültig“ oder „später nochmal versuchen“. */
function toError(error: { message: string; code?: string }): Error {
  // PGRST202: Funktion fehlt – schema.sql ist älter als die App. P0001: eigene raise-exception-Meldung.
  if (error.code === 'PGRST202') return new FatalSyncError(SCHEMA_OUTDATED);
  if (error.code === 'P0001') return new FatalSyncError(error.message);
  return new Error(error.message);
}

const SCHEMA_OUTDATED = 'Datenbank ist nicht aktuell: supabase/schema.sql im SQL-Editor von Supabase ausführen.';

/** Legt das Projekt online an (Version 1) und liefert die ID. */
export async function createCloudProject(project: Project): Promise<string> {
  const { data, error } = await need().rpc('create_project', { p_pass: pass(), p_data: project });
  if (error) throw toError(error);
  return data as string;
}

export async function loadCloudProject(id: string): Promise<SyncBase> {
  const { data, error } = await need().rpc('get_project', { p_pass: pass(), p_id: id });
  if (error) throw toError(error);
  if (!data) throw new FatalSyncError('Projekt nicht gefunden – es wurde online gelöscht.');
  if (typeof data.version !== 'number') throw new FatalSyncError(SCHEMA_OUTDATED);
  return { version: data.version, project: parseProjectFile(JSON.stringify(data.data)) };
}

/** Speichert auf Basis von `version`; null, wenn online inzwischen ein anderer Stand liegt. */
export async function saveCloudProject(id: string, project: Project, version: number): Promise<number | null> {
  const { data, error } = await need().rpc('save_project', {
    p_pass: pass(),
    p_id: id,
    p_data: project,
    p_version: version,
  });
  if (error) throw toError(error);
  return data as number | null;
}

export async function deleteCloudProject(id: string): Promise<void> {
  const { error } = await need().rpc('delete_project', { p_pass: pass(), p_id: id });
  if (error) throw toError(error);
}

export interface CloudChannel {
  notify: () => void;
  close: () => void;
}

interface OpenChannel {
  channel: RealtimeChannel;
  listeners: Set<() => void>;
  closeTimer?: ReturnType<typeof setTimeout>;
}
const openChannels = new Map<string, OpenChannel>();

/**
 * Live-Kanal pro Projekt. Er überträgt bewusst keine Projektdaten, nur „es gibt etwas Neues“: Der Kanal
 * ist nicht passwortgeschützt, geladen wird deshalb immer über die Datenbankfunktion mit Passwort.
 */
export function joinCloudChannel(id: string, onNews: () => void): CloudChannel {
  let entry = openChannels.get(id);
  if (!entry) {
    const listeners = new Set<() => void>();
    const news = () => listeners.forEach((l) => l());
    const channel = need().channel(`project:${id}`, { config: { broadcast: { self: false } } });
    channel.on('broadcast', { event: 'changed' }, news).subscribe((state) => {
      // Auch nach einem Verbindungsabbruch: Nachrichten aus der Zwischenzeit sind verloren.
      if (state === 'SUBSCRIBED') news();
    });
    entry = { channel, listeners };
    openChannels.set(id, entry);
  }
  const { channel, listeners } = entry;
  clearTimeout(entry.closeTimer);
  listeners.add(onNews);
  return {
    notify: () => void channel.send({ type: 'broadcast', event: 'changed', payload: {} }),
    close: () => {
      listeners.delete(onNews);
      if (listeners.size > 0) return;
      // Kurz offen lassen: Ein letztes Speichern wird noch gemeldet, erneutes Öffnen nutzt denselben Kanal.
      clearTimeout(entry.closeTimer);
      entry.closeTimer = setTimeout(() => {
        openChannels.delete(id);
        void need().removeChannel(channel);
      }, 5000);
    },
  };
}
