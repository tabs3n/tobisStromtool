import { useState } from 'react';
import { useStore } from '../store';
import { cloudConfigured, createCloudProject, getPassword } from '../lib/cloud';
import { setCloudHash } from '../lib/useCloudSync';
import { fmtW, type ProjectResult } from '../lib/calc';
import { listBackups, stashProject } from '../lib/backup';
import { normalizeProject, pickProjectFile, saveProjectFile } from '../lib/projectFile';
import { MenuButton, TextInput } from './ui';
import { UndoButtons } from './Undo';

const CLOUD_LABEL = {
  idle: 'Online',
  loading: 'Lade …',
  saving: 'Speichert …',
  offline: 'Offline – wird nachgeholt',
  synced: 'Online ✓',
  error: 'Sync-Fehler',
} as const;

export function TopBar({ result }: { result: ProjectResult }) {
  const project = useStore((s) => s.project);
  const patchProject = useStore((s) => s.patchProject);
  const replaceProject = useStore((s) => s.replaceProject);
  const newProject = useStore((s) => s.newProject);

  const cloudId = useStore((s) => s.cloudId);
  const cloudStatus = useStore((s) => s.cloudStatus);
  const cloudError = useStore((s) => s.cloudError);
  const commitCloud = useStore((s) => s.commitCloud);
  const setBrowserOpen = useStore((s) => s.setBrowserOpen);
  const [sharing, setSharing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);

  async function exportPdf() {
    setExporting(true);
    try {
      // Erst bei Bedarf laden – hält den App-Start klein.
      const { exportPlanPdf } = await import('../lib/pdf');
      await exportPlanPdf(project);
    } catch (e) {
      alert(`PDF-Export fehlgeschlagen:\n${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setExporting(false);
    }
  }

  /** Aktuelles Projekt sichern, vom Online-Projekt trennen, dann ersetzen. */
  function replaceWith(replace: () => void) {
    stashProject(project);
    setCloudHash(null);
    replace();
  }

  async function share() {
    try {
      let id = cloudId;
      if (!id) {
        if (!cloudConfigured) {
          alert('Online-Speicher ist nicht eingerichtet.\nSiehe README: Abschnitt „Online teilen“.');
          return;
        }
        if (!getPassword()) {
          setBrowserOpen(true);
          return;
        }
        setSharing(true);
        id = await createCloudProject(project);
        commitCloud({ id, version: 1, project });
        setCloudHash(id);
      }
      const link = `${window.location.origin}${window.location.pathname}#p=${id}`;
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      alert(`Online teilen fehlgeschlagen:\n${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSharing(false);
    }
  }

  const errors = result.issues.filter((i) => i.level === 'error').length;
  const warns = result.issues.filter((i) => i.level === 'warn').length;

  return (
    <div className="topbar">
      <span className="brand">STROMTOOL</span>
      <TextInput
        className="inline"
        value={project.name}
        onChange={(name) => patchProject({ name })}
        placeholder="Projektname"
        style={{ fontWeight: 600, fontSize: 14, width: 170 }}
      />
      <TextInput
        className="inline"
        value={project.venue}
        onChange={(venue) => patchProject({ venue })}
        placeholder="Location"
        style={{ width: 120, color: 'var(--text-2)' }}
      />
      <TextInput
        className="inline"
        value={project.date}
        onChange={(date) => patchProject({ date })}
        placeholder="Datum"
        style={{ width: 90, color: 'var(--text-2)' }}
      />

      <UndoButtons />

      <span className="spacer" />

      <span className="badge" title="Gesamtleistung aller Verteiler">
        {fmtW(result.watt)}
      </span>
      <span className="badge" title="Anzahl Verbraucher">
        {result.fixtureCount} Stk.
      </span>
      {errors > 0 && (
        <span className="badge error" title="Fehler">
          {errors} Fehler
        </span>
      )}
      {warns > 0 && (
        <span className="badge warn" title="Warnungen">
          {warns} Warnungen
        </span>
      )}

      {cloudId && (
        <span
          className={`badge ${cloudStatus === 'error' ? 'error' : cloudStatus === 'offline' ? 'warn' : ''}`}
          title={cloudError ?? 'Online-Projekt – Änderungen werden live mit allen Bearbeitern abgeglichen'}
        >
          {CLOUD_LABEL[cloudStatus]}
        </span>
      )}
      <button className="btn" title="Alle Online-Projekte anzeigen" onClick={() => setBrowserOpen(true)}>
        Projekte
      </button>
      <button
        className="btn"
        disabled={sharing}
        title={cloudId ? 'Link zum gemeinsamen Bearbeiten kopieren' : 'Projekt online speichern und Link zum Teilen erzeugen'}
        onClick={share}
      >
        {sharing ? '…' : copied ? 'Kopiert ✓' : cloudId ? 'Link' : 'Online teilen'}
      </button>
      <MenuButton
        label="Datei ▾"
        items={[
          {
            label: 'Neues Projekt',
            onClick: () => {
              if (!confirm('Neues Projekt anlegen?')) return;
              replaceWith(newProject);
            },
          },
          {
            label: 'Datei öffnen …',
            onClick: () =>
              pickProjectFile(
                (p) => replaceWith(() => replaceProject(p)),
                (msg) => alert(`Datei konnte nicht geladen werden:\n${msg}`),
              ),
          },
          { label: 'Als Datei speichern', onClick: () => saveProjectFile(project) },
          ...listBackups().map((b, i) => ({
            label: `Zurückholen: ${b.project.name || 'Ohne Namen'}`,
            hint: `ersetzt am ${new Date(b.savedAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}`,
            separator: i === 0,
            onClick: () => replaceWith(() => replaceProject(normalizeProject(b.project))),
          })),
          ...(cloudId ? [{ label: 'Offline weiterarbeiten', onClick: () => setCloudHash(null) }] : []),
        ]}
      />
      <button className="btn primary" disabled={exporting} onClick={() => void exportPdf()}>
        {exporting ? '…' : 'PDF'}
      </button>
    </div>
  );
}
