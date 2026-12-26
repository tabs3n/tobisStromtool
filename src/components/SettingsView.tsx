import { useStore } from '../store';
import { flattenDistributors } from '../lib/tree';
import { NumInput } from './ui';

export function SettingsView() {
  const p = useStore((s) => s.project);
  const patch = useStore((s) => s.patchProject);
  const setAll = useStore((s) => s.setAllOutletMaxWatt);

  return (
    <>
      <div className="card">
        <h2>Netz &amp; Berechnung</h2>
        <p className="hint">
          Ströme werden als I = P / (U · cos φ) berechnet. κ ist die Leitfähigkeit für den Spannungsfall: 56 für
          Kupfer bei 20 °C, betriebswarm eher 48 – der kleinere Wert rechnet konservativer.
        </p>
        <div className="settings-grid">
          <label className="field">
            <span>Spannung L–N (V)</span>
            <NumInput value={p.voltage} onChange={(voltage) => patch({ voltage })} min={1} />
          </label>
          <label className="field">
            <span>cos φ (Projekt)</span>
            <NumInput value={p.cosPhi} onChange={(cosPhi) => patch({ cosPhi })} min={0.1} max={1} step={0.01} />
          </label>
          <label className="field">
            <span>κ Leitfähigkeit</span>
            <NumInput value={p.conductivity} onChange={(conductivity) => patch({ conductivity })} min={1} step={1} />
          </label>
          <label className="field">
            <span>Max. Spannungsfall (%)</span>
            <NumInput
              value={p.maxVoltageDropPct}
              onChange={(maxVoltageDropPct) => patch({ maxVoltageDropPct })}
              min={0}
              step={0.5}
            />
          </label>
          <label className="field">
            <span>Vorwarnung ab (%)</span>
            <NumInput value={p.warnPct} onChange={(warnPct) => patch({ warnPct })} min={1} max={100} step={5} />
          </label>
          <label className="field">
            <span>3. Oberschwingung (%)</span>
            <NumInput
              value={p.thirdHarmonicPct}
              onChange={(thirdHarmonicPct) => patch({ thirdHarmonicPct })}
              min={0}
              max={100}
              step={5}
            />
          </label>
        </div>
        <p className="hint" style={{ marginTop: 12 }}>
          Die 3. Oberschwingung von Schaltnetzteilen hebt sich im Neutralleiter nicht auf, sondern addiert sich.
          15 % ist eine Annahme für Netzteile mit Leistungsfaktorkorrektur; ältere oder einfache Netzteile liegen
          deutlich höher.
        </p>
      </div>

      <div className="card">
        <h2>Vorgaben für neue Plugboxen</h2>
        <p className="hint">
          Gilt für neu angelegte Plugboxen und Abgänge. Bestehende Abgänge behalten ihre Werte – die lassen sich
          einzeln im Abgangs-Dialog oder in der Tabellenansicht ändern.
        </p>
        <div className="settings-grid">
          <label className="field">
            <span>Abgänge je Plugbox</span>
            <NumInput value={p.outletsPerBox} onChange={(outletsPerBox) => patch({ outletsPerBox })} min={1} max={24} />
          </label>
          <label className="field">
            <span>Absicherung je Abgang (A)</span>
            <NumInput
              value={p.defaultBreakerAmps}
              onChange={(defaultBreakerAmps) => patch({ defaultBreakerAmps })}
              min={1}
            />
          </label>
          <label className="field">
            <span>Ziel-Maximum je Abgang (W)</span>
            <NumInput
              value={p.defaultOutletMaxWatt}
              onChange={(defaultOutletMaxWatt) => patch({ defaultOutletMaxWatt })}
              min={0}
              step={100}
            />
          </label>
        </div>
        <p className="hint" style={{ marginTop: 12 }}>
          Das Ziel-Maximum gilt nur für neue Abgänge. Um es auch bei allen bestehenden Abgängen zu übernehmen:
        </p>
        <button
          className="btn"
          onClick={() => {
            const n = flattenDistributors(p).reduce(
              (a, { dist: d }) => a + d.plugboxes.reduce((b, x) => b + x.outlets.length, 0),
              0,
            );
            if (confirm(`Ziel-Maximum ${p.defaultOutletMaxWatt} W bei allen ${n} bestehenden Abgängen setzen?`))
              setAll(p.defaultOutletMaxWatt);
          }}
        >
          Auf alle bestehenden Abgänge anwenden
        </button>
      </div>

      <div className="card">
        <h2>Speicherung</h2>
        <p className="hint">
          Das Projekt liegt automatisch im Browser-Speicher dieses Rechners. Für Backups und zum Weitergeben
          „Speichern" benutzen – das legt eine <code>.stromtool.json</code> ab, die sich über „Öffnen" wieder laden
          lässt.
        </p>
      </div>
    </>
  );
}
