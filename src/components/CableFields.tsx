import { useStore } from '../store';
import type { CableSpec } from '../types';
import { isMulticore, type CableResult } from '../lib/calc';
import { NumInput } from './ui';

export const fmtPct = (n: number) =>
  `${n.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;

const amps = (n: number) => `${n.toLocaleString('de-DE', { maximumFractionDigits: 1 })} A`;

/** Auswahl von Kabeltyp und Länge. Lastkabel gibt es nur zwischen Verteiler und Plugbox. */
export function CableFields({
  value,
  onChange,
  allowMulticore = false,
}: {
  value?: CableSpec;
  onChange: (spec: CableSpec | undefined) => void;
  allowMulticore?: boolean;
}) {
  const cableTypes = useStore((s) => s.project.cableTypes);
  const known = cableTypes.some((c) => c.id === value?.cableTypeId);
  return (
    <>
      <select
        aria-label="Kabeltyp"
        value={value?.cableTypeId ?? ''}
        onChange={(e) =>
          onChange(e.target.value ? { cableTypeId: e.target.value, lengthM: value?.lengthM ?? 25 } : undefined)
        }
      >
        <option value="">– kein Kabel –</option>
        {value && !known && <option value={value.cableTypeId}>unbekannter Typ</option>}
        {cableTypes
          .filter((c) => allowMulticore || !isMulticore(c) || c.id === value?.cableTypeId)
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
      </select>
      {value && (
        <>
          <NumInput
            value={value.lengthM}
            onChange={(lengthM) => onChange({ ...value, lengthM })}
            min={0}
            step={5}
            title="Länge in Metern"
          />
          <span>m</span>
        </>
      )}
    </>
  );
}

/** ΔU-Plakette: Spannungsfall ab Einspeisung, Details zur Leitung im Tooltip. */
export function DropBadge({ cable, totalPct }: { cable: CableResult | null; totalPct: number | null }) {
  const limit = useStore((s) => s.project.maxVoltageDropPct);
  if (totalPct === null) return null;
  const bad = totalPct > limit || !!cable?.ampacityExceeded || !!cable?.neutralExceeded;
  const details = [
    `Spannungsfall ab Einspeisung ${fmtPct(totalPct)}, Grenzwert ${fmtPct(limit)}`,
    cable && `davon diese Leitung ${fmtPct(cable.maxDropPct)} (${cable.maxDropV.toFixed(1)} V)`,
    cable &&
      `${amps(cable.amps)} von ${amps(cable.ratedAmps)}${cable.loadedCircuits ? ` je Kreis bei ${cable.loadedCircuits} belasteten Kreisen` : ''}`,
  ].filter(Boolean);
  return (
    <span className={`drop ${bad ? 'bad' : ''}`} title={details.join('\n')}>
      ΔU {fmtPct(totalPct)}
    </span>
  );
}
