import type { Project } from '../types';
import { same } from './merge';
import { allOutlets } from './tree';

/** Projekte, die beim Öffnen eines anderen ersetzt wurden – zurückholbar über das Datei-Menü. */
export interface Backup {
  savedAt: string;
  project: Project;
}

const KEY = 'stromtool-backups-v1';
const KEEP = 3;

export function hasContent(p: Project): boolean {
  return p.distributors.length > 1 || allOutlets(p).some((o) => o.loads.length > 0 || o.child);
}

export function listBackups(): Backup[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function stashProject(project: Project) {
  if (!hasContent(project)) return;
  const rest = listBackups().filter((b) => !same(b.project, project));
  try {
    const next: Backup[] = [{ savedAt: new Date().toISOString(), project }, ...rest];
    localStorage.setItem(KEY, JSON.stringify(next.slice(0, KEEP)));
  } catch {
    /* Speicher voll oder gesperrt – dann gibt es keine Sicherung */
  }
}
