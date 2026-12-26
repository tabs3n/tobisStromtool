import type { Outlet, PhaseId, Project } from '../types';
import { PHASES } from '../types';
import { calcProject, isMulticore, isThreePhaseCable } from './calc';
import { findDistributor } from './tree';

/**
 * - `loads`: Verdrahtung bleibt, die Bestückung wird zwischen gleichwertigen Abgängen getauscht –
 *   nur innerhalb einer Plugbox bzw. zwischen direkten Ausgängen mit gleichem Stecker.
 * - `phases`: Bestückung bleibt, die Abgänge bekommen andere Netzphasen.
 */
export type BalanceMode = 'loads' | 'phases';

export interface BalanceResult {
  project: Project;
  /** Schieflast des Verteilers in %. */
  before: number;
  after: number;
  /** Namen-unabhängige Zahl geänderter Abgänge. */
  changed: number;
}

interface Slot {
  outlet: Outlet;
  amps: number;
  phase: number;
  /** Index in `boxes` oder -1, wenn der Abgang keine gemeinsame Drehstromleitung hat. */
  box: number;
  /** Tauschgruppe; leer = nicht tauschbar. */
  group: string;
  movable: boolean;
}

/** Bewertung, lexikografisch: Überlast gemeinsamer Leitungen, höchste Phase, Spreizung, Last je Box. */
type Score = [number, number, number, number];

const better = (a: Score, b: Score) => {
  for (let i = 0; i < a.length; i++) {
    if (a[i] < b[i] - 1e-6) return true;
    if (a[i] > b[i] + 1e-6) return false;
  }
  return false;
};

/** Gleicht einen Verteiler aus, vorher seine dreiphasig angeschlossenen Unterverteiler. Ändert `project` nicht. */
export function balanceDistributor(project: Project, distId: string, mode: BalanceMode): BalanceResult {
  const next = structuredClone(project);
  const before = calcProject(project).distributors.get(distId)?.imbalancePct ?? 0;
  const changed = balance(next, distId, mode);
  const after = calcProject(next).distributors.get(distId)?.imbalancePct ?? 0;
  return changed > 0 ? { project: next, before, after, changed } : { project, before, after: before, changed: 0 };
}

function balance(project: Project, distId: string, mode: BalanceMode): number {
  const dist = findDistributor(project, distId);
  if (!dist) return 0;
  let changed = 0;
  // An einphasigen Abgängen hängt der ganze Unterverteiler auf einer Phase – dort gibt es nichts auszugleichen.
  for (const o of dist.outlets) if (o.child && o.threePhase) changed += balance(project, o.child.id, mode);

  const res = calcProject(project).distributors.get(distId)!;
  const fixed = [0, 0, 0];
  const slots: Slot[] = [];
  /** Abgänge, die ihre Phase nur gemeinsam wechseln können. */
  const units: number[][] = [];
  const boxLimits: number[] = [];

  for (const o of dist.outlets) {
    const or = res.direct.get(o.id)!;
    if (o.threePhase) {
      PHASES.forEach((p, i) => (fixed[i] += or.phaseAmps[p]));
      continue;
    }
    units.push([slots.length]);
    slots.push({
      outlet: o,
      amps: or.amps,
      phase: PHASES.indexOf(o.phase),
      box: -1,
      group: o.child || !o.enabled ? '' : ['direkt', o.connector, o.breakerAmps, o.maxWatt].join('|'),
      movable: !o.phaseLocked,
    });
  }
  for (const box of dist.plugboxes) {
    const br = res.boxes.get(box.id)!;
    const cable = br.cable?.cable;
    const shared = cable && !isMulticore(cable) && isThreePhaseCable(cable);
    if (shared) boxLimits.push(Math.min(box.feedAmps || Infinity, cable.maxAmps || Infinity));
    const indices = box.outlets.map((o) => {
      slots.push({
        outlet: o,
        amps: br.outlets.get(o.id)!.amps,
        phase: PHASES.indexOf(o.phase),
        box: shared ? boxLimits.length - 1 : -1,
        group: o.enabled ? [box.id, o.breakerAmps, o.maxWatt].join('|') : '',
        movable: !o.phaseLocked,
      });
      return slots.length - 1;
    });
    // Eine 2-/3-adrige Zuleitung führt nur eine Phase: Die Box wechselt als Ganzes.
    if (cable && !isMulticore(cable) && !isThreePhaseCable(cable)) units.push(indices);
    else units.push(...indices.map((i) => [i]));
  }

  const total = [...fixed];
  const boxes = boxLimits.map(() => [0, 0, 0]);
  const put = (s: Slot, sign: 1 | -1) => {
    total[s.phase] += sign * s.amps;
    if (s.box >= 0) boxes[s.box][s.phase] += sign * s.amps;
  };
  slots.forEach((s) => put(s, 1));
  const score = (): Score => {
    let over = 0;
    let peaks = 0;
    boxes.forEach((b, i) => {
      const peak = Math.max(...b);
      peaks += peak;
      over += Math.max(0, peak - boxLimits[i]);
    });
    const max = Math.max(...total);
    return [over, max, max - Math.min(...total), peaks];
  };

  type Op = () => void;
  const edit = (list: Slot[], fn: Op): Op => () => {
    list.forEach((s) => put(s, -1));
    fn();
    list.forEach((s) => put(s, 1));
  };
  const ops = (): { apply: Op; revert: Op }[] => {
    const out: { apply: Op; revert: Op }[] = [];
    const swap = <K extends 'amps' | 'outlet' | 'phase'>(a: Slot, b: Slot, key: K) => {
      const t = a[key];
      a[key] = b[key];
      b[key] = t;
    };
    if (mode === 'loads') {
      for (let i = 0; i < slots.length; i++)
        for (let j = i + 1; j < slots.length; j++) {
          const [a, b] = [slots[i], slots[j]];
          if (!a.movable || !b.movable || !a.group || a.group !== b.group) continue;
          if (a.phase === b.phase || a.amps === b.amps) continue;
          const op = edit([a, b], () => {
            swap(a, b, 'amps');
            swap(a, b, 'outlet');
          });
          out.push({ apply: op, revert: op });
        }
      return out;
    }
    const free = units
      .map((u) => u.map((i) => slots[i]))
      .filter((u) => u.every((s) => s.movable) && u.some((s) => s.amps > 0));
    free.forEach((u, i) => {
      const old = u.map((s) => s.phase);
      for (const p of [0, 1, 2]) {
        if (old.every((x) => x === p)) continue;
        out.push({
          apply: edit(u, () => u.forEach((s) => (s.phase = p))),
          revert: edit(u, () => u.forEach((s, k) => (s.phase = old[k]))),
        });
      }
      for (const v of free.slice(i + 1)) {
        const [pu, pv] = [u[0].phase, v[0].phase];
        const mixed = u.some((s) => s.phase !== pu) || v.some((s) => s.phase !== pv);
        if (pu === pv || mixed) continue;
        out.push({
          apply: edit([...u, ...v], () => {
            u.forEach((s) => (s.phase = pv));
            v.forEach((s) => (s.phase = pu));
          }),
          revert: edit([...u, ...v], () => {
            u.forEach((s) => (s.phase = pu));
            v.forEach((s) => (s.phase = pv));
          }),
        });
      }
    });
    return out;
  };

  // In jedem Schritt die beste Einzeländerung, bis nichts mehr hilft – das hält auch die Zahl der Änderungen klein.
  for (let round = 0; round < 500; round++) {
    let best = score();
    let pick: Op | null = null;
    for (const op of ops()) {
      op.apply();
      const s = score();
      op.revert();
      if (better(s, best)) {
        best = s;
        pick = op.apply;
      }
    }
    if (!pick) break;
    pick();
  }

  if (mode === 'phases') {
    for (const s of slots) {
      const phase = PHASES[s.phase] as PhaseId;
      if (s.outlet.phase === phase) continue;
      s.outlet.phase = phase;
      changed++;
    }
    return changed;
  }
  // `slots` sind in Reihenfolge der Abgänge; `outlet` zeigt jetzt auf den, dessen Bestückung hierher gehört.
  const targets = [...dist.outlets.filter((o) => !o.threePhase), ...dist.plugboxes.flatMap((b) => b.outlets)];
  const contents = slots.map(({ outlet: { loads, cable, note } }) => ({ loads, cable, note }));
  targets.forEach((o, i) => {
    if (slots[i].outlet === o) return;
    Object.assign(o, contents[i]);
    changed++;
  });
  return changed;
}
