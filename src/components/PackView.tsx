import { useMemo, useState } from 'react';
import { useStore } from '../store';
import { collectLabels, LABEL_FORMATS, packlist, packlistCsv, type LabelOptions } from '../lib/packlist';
import { download, safeFilename } from '../lib/projectFile';
import { NumInput } from './ui';

const LABEL_KINDS: { key: keyof LabelOptions; text: string }[] = [
  { key: 'distributors', text: 'Verteiler' },
  { key: 'plugboxes', text: 'Plugboxen' },
  { key: 'outlets', text: 'Abgänge' },
  { key: 'cables', text: 'Kabel (beide Enden)' },
];

export function PackView() {
  const project = useStore((s) => s.project);
  const groups = useMemo(() => packlist(project), [project]);
  const [opt, setOpt] = useState<LabelOptions>({
    distributors: true,
    plugboxes: true,
    outlets: true,
    cables: true,
    usedOnly: true,
  });
  const [formatId, setFormatId] = useState(LABEL_FORMATS[0].id);
  const [first, setFirst] = useState(1);
  const [busy, setBusy] = useState(false);
  const labels = useMemo(() => collectLabels(project, opt), [project, opt]);
  const format = LABEL_FORMATS.find((f) => f.id === formatId)!;
  const perPage = format.cols * format.rows;
  const skip = Math.min(first, perPage) - 1;

  async function run(job: (pdf: typeof import('../lib/packPdf')) => Promise<void>) {
    setBusy(true);
    try {
      await job(await import('../lib/packPdf'));
    } catch (e) {
      alert(`PDF-Export fehlgeschlagen:\n${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="card">
        <h2>Packliste</h2>
        <p className="hint">
          Kommt direkt aus dem Plan. Kabel erscheinen nur, wenn sie im Plan mit Typ und Länge angegeben sind. Trägst
          du unter „Kabel“ Lagerlängen ein, wird jede Strecke in vorhandene Stücke aufgeteilt.
        </p>
        {groups.length === 0 && <div className="empty-state">Noch nichts geplant.</div>}
        {groups.map((g) => (
          <table className="list pack" key={g.title}>
            <thead>
              <tr>
                <th className="num">Menge</th>
                <th>{g.title}</th>
                <th>Angabe</th>
                <th>Für</th>
              </tr>
            </thead>
            <tbody>
              {g.rows.map((r) => (
                <tr key={`${r.item}|${r.detail}`}>
                  <td className="num">
                    <b>{r.qty}</b> {r.unit}
                  </td>
                  <td>{r.item}</td>
                  <td>{r.detail}</td>
                  <td className="usage">{r.usage}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
        <div className="row" style={{ marginTop: 12 }}>
          <button
            className="btn primary"
            disabled={busy || groups.length === 0}
            onClick={() => void run((pdf) => pdf.exportPacklistPdf(project, groups))}
          >
            Packliste als PDF
          </button>
          <button
            className="btn"
            disabled={groups.length === 0}
            onClick={() =>
              download(`${safeFilename(project.name)}-packliste.csv`, packlistCsv(groups), 'text/csv;charset=utf-8')
            }
          >
            CSV für Excel
          </button>
        </div>
      </div>

      <div className="card">
        <h2>Labels</h2>
        <div className="row" style={{ gap: 16, marginBottom: 12 }}>
          {LABEL_KINDS.map(({ key, text }) => (
            <label className="check" key={key}>
              <input type="checkbox" checked={opt[key]} onChange={(e) => setOpt({ ...opt, [key]: e.target.checked })} />
              {text}
            </label>
          ))}
          <label className="check">
            <input
              type="checkbox"
              checked={opt.usedOnly}
              disabled={!opt.outlets}
              onChange={(e) => setOpt({ ...opt, usedOnly: e.target.checked })}
            />
            nur belegte Abgänge
          </label>
        </div>
        <div className="row" style={{ gap: 12, alignItems: 'end' }}>
          <label className="field">
            <span>Format</span>
            <select value={formatId} onChange={(e) => setFormatId(e.target.value)}>
              {LABEL_FORMATS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
          {perPage > 1 && (
            <label className="field" title="Für angebrochene Bögen: Nummer des ersten freien Etiketts">
              <span>Erstes Etikett</span>
              <NumInput value={first} onChange={(v) => setFirst(Math.round(v))} min={1} max={perPage} style={{ width: 80 }} />
            </label>
          )}
          <button
            className="btn primary"
            disabled={busy || labels.length === 0}
            onClick={() =>
              void run((pdf) => pdf.exportLabelsPdf(project, labels, format, skip))
            }
          >
            {labels.length} {labels.length === 1 ? 'Label' : 'Labels'} als PDF
          </button>
        </div>
        <p className="hint" style={{ marginTop: 12 }}>
          Beim Drucken „Tatsächliche Größe“ bzw. 100 % wählen, sonst passen die Etiketten nicht auf den Bogen.
        </p>
      </div>
    </>
  );
}
