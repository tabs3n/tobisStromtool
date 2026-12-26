import type {
  CableSpec,
  CableType,
  Distributor,
  FixtureType,
  LoadStatus,
  Outlet,
  PhaseId,
  PlugBox,
  Project,
} from '../types';
import { PHASES } from '../types';
import { directOutletName } from './defaults';
import { flattenDistributors } from './tree';

export type PhaseTotals = Record<PhaseId, number>;

export const zeroPhases = (): PhaseTotals => ({ L1: 0, L2: 0, L3: 0 });

export function fixtureIndex(project: Project): Map<string, FixtureType> {
  return new Map(project.fixtures.map((f) => [f.id, f]));
}

export function outletName(box: PlugBox, outlet: Outlet): string {
  return outlet.nameOverride?.trim() || `${box.name}_${outlet.index}`;
}

/** Name eines Abgangs; `box` fehlt bei direkten Verteilerausgängen. */
export function nameOfOutlet(dist: Distributor, box: PlugBox | undefined, outlet: Outlet): string {
  return box ? outletName(box, outlet) : directOutletName(dist, outlet);
}

/** Leistung, die die Absicherung des Abgangs trägt (Drehstrom: alle drei Phasen). */
export function outletBreakerWatt(outlet: Outlet, project: Pick<Project, 'voltage' | 'cosPhi'>): number {
  return outlet.breakerAmps * project.voltage * project.cosPhi * (outlet.threePhase ? 3 : 1);
}

export function qtyOf(outlet: Outlet, fixtureId: string): number {
  return outlet.loads.find((l) => l.fixtureId === fixtureId)?.qty ?? 0;
}

/** Scheinstrom aus Wirkleistung: I = P / (U · cos φ). */
export function wattToAmps(watt: number, voltage: number, cosPhi: number): number {
  if (voltage <= 0 || cosPhi <= 0) return 0;
  return watt / (voltage * cosPhi);
}

export interface OutletResult {
  watt: number;
  /** Strom je Leiter: bei 1~ der Strom, bei 3~ ein Drittel – vergleichbar mit der Absicherung. */
  amps: number;
  /** Strom je Netzphase des übergeordneten Verteilers. */
  phaseAmps: PhaseTotals;
  phaseWatt: PhaseTotals;
  /** Auslastung bezogen auf den weichen Max-Wert. */
  pctOfMax: number;
  /** Auslastung der Absicherung in %, gerechnet mit dem Strom (berücksichtigt eigene cos φ). */
  pctOfBreaker: number;
  /** Lage des Ziel-Maximums auf derselben Skala wie pctOfBreaker; null = kein Ziel-Maximum. */
  targetPct: number | null;
  /** warn = Ziel-Maximum überschritten oder Absicherung über der Vorwarngrenze. */
  status: LoadStatus;
  overTarget: boolean;
  /** Absicherung über der Vorwarngrenze, aber noch nicht überschritten. */
  nearBreaker: boolean;
  fixtureCount: number;
  /** Leitung vom Abgang zum Verbraucher bzw. der eigene Kreis im Lastkabel. */
  cable: CableResult | null;
  /** Spannungsfall ab Einspeisung in %, Summe aller angegebenen Leitungen; null = keine angegeben. */
  totalDropPct: number | null;
}

export function calcOutlet(
  outlet: Outlet,
  fx: Map<string, FixtureType>,
  project: Project,
  child?: DistributorResult,
): OutletResult {
  const phaseAmps = zeroPhases();
  const phaseWatt = zeroPhases();
  let watt = 0;
  let amps = 0;
  let fixtureCount = 0;

  if (outlet.enabled && child) {
    // Unterverteiler: dessen Phasen laufen 1:1 durch (3~) bzw. summieren sich auf die eine Phase (1~).
    watt = child.watt;
    fixtureCount = child.fixtureCount;
    if (outlet.threePhase) {
      for (const p of PHASES) {
        phaseAmps[p] = child.amps[p];
        phaseWatt[p] = child.wattPerPhase[p];
      }
      amps = Math.max(...PHASES.map((p) => child.amps[p]));
    } else {
      amps = PHASES.reduce((a, p) => a + child.amps[p], 0);
      phaseAmps[outlet.phase] = amps;
      phaseWatt[outlet.phase] = watt;
    }
  } else if (outlet.enabled) {
    let totalAmps = 0;
    for (const load of outlet.loads) {
      const f = fx.get(load.fixtureId);
      if (!f || load.qty <= 0) continue;
      const p = f.watt * load.qty;
      watt += p;
      totalAmps += wattToAmps(p, project.voltage, f.cosPhi ?? project.cosPhi);
      fixtureCount += load.qty;
    }
    if (outlet.threePhase) {
      amps = totalAmps / 3;
      for (const p of PHASES) {
        phaseAmps[p] = amps;
        phaseWatt[p] = watt / 3;
      }
    } else {
      amps = totalAmps;
      phaseAmps[outlet.phase] = amps;
      phaseWatt[outlet.phase] = watt;
    }
  }
  const breakerWatt = outletBreakerWatt(outlet, project);
  const pctOfMax = outlet.maxWatt > 0 ? (watt / outlet.maxWatt) * 100 : 0;
  const pctOfBreaker = outlet.breakerAmps > 0 ? (amps / outlet.breakerAmps) * 100 : amps > 0 ? 100 : 0;
  let targetPct: number | null = null;
  if (outlet.maxWatt > 0) {
    if (watt > 0) targetPct = (pctOfBreaker * outlet.maxWatt) / watt;
    else if (breakerWatt > 0) targetPct = (outlet.maxWatt / breakerWatt) * 100;
  }

  const over = amps > outlet.breakerAmps + 1e-9;
  const overTarget = outlet.maxWatt > 0 && watt > outlet.maxWatt + 1e-9;
  const nearBreaker = !over && pctOfBreaker > project.warnPct + 1e-9;
  const status: LoadStatus =
    watt === 0 ? 'empty' : over ? 'over' : overTarget || nearBreaker ? 'warn' : 'ok';

  return {
    watt,
    amps,
    phaseAmps,
    phaseWatt,
    pctOfMax,
    pctOfBreaker,
    targetPct,
    status,
    overTarget,
    nearBreaker,
    fixtureCount,
    // Bei Unterverteilern gehört die Leitung zum Unterverteiler.
    cable: outlet.child ? null : calcCable(outlet.cable, project, phaseAmps, phaseWatt, !outlet.threePhase),
    totalDropPct: null,
  };
}

export interface BoxResult {
  watt: number;
  amps: PhaseTotals;
  wattPerPhase: PhaseTotals;
  maxPhaseAmps: number;
  fixtureCount: number;
  outlets: Map<string, OutletResult>;
  /** Schieflast: (max − min) / max in %. */
  imbalancePct: number;
  /** Zuleitung; bei Lastkabeln der ungünstigste Kreis. */
  cable: CableResult | null;
  /** Höchster Spannungsfall ab Einspeisung unter den belasteten Abgängen. */
  worstDrop: { outletId: string; pct: number } | null;
}

export function calcBox(box: PlugBox, fx: Map<string, FixtureType>, project: Project): BoxResult {
  const amps = zeroPhases();
  const wattPerPhase = zeroPhases();
  const outlets = new Map<string, OutletResult>();
  let watt = 0;
  let fixtureCount = 0;

  for (const outlet of box.outlets) {
    const r = calcOutlet(outlet, fx, project);
    outlets.set(outlet.id, r);
    watt += r.watt;
    fixtureCount += r.fixtureCount;
    for (const p of PHASES) {
      amps[p] += r.phaseAmps[p];
      wattPerPhase[p] += r.phaseWatt[p];
    }
  }

  const values = PHASES.map((p) => amps[p]);
  const maxPhaseAmps = Math.max(...values);
  const minPhaseAmps = Math.min(...values);
  const imbalancePct = maxPhaseAmps > 0 ? ((maxPhaseAmps - minPhaseAmps) / maxPhaseAmps) * 100 : 0;

  const type = project.cableTypes.find((c) => c.id === box.cable?.cableTypeId);
  return {
    watt,
    amps,
    wattPerPhase,
    maxPhaseAmps,
    fixtureCount,
    outlets,
    imbalancePct,
    cable: isMulticore(type)
      ? calcMulticore(box, project, outlets)
      : calcCable(box.cable, project, amps, wattPerPhase),
    worstDrop: null,
  };
}

export interface DistributorResult {
  watt: number;
  amps: PhaseTotals;
  wattPerPhase: PhaseTotals;
  maxPhaseAmps: number;
  imbalancePct: number;
  fixtureCount: number;
  /** Ergebnisse der direkten Ausgänge. */
  direct: Map<string, OutletResult>;
  boxes: Map<string, BoxResult>;
  /** Auslastung des Watt-Budgets in %. */
  pctOfBudget: number;
  /** Auslastung der höchstbelasteten Phase in %. */
  pctOfPhaseLimit: number;
  remainingWatt: number;
  overBudget: boolean;
  overPhase: boolean;
  /** Strom im Neutralleiter der Zuleitung inkl. angenommener 3. Oberschwingung. */
  neutralAmps: number;
  /** Zuleitung ab Einspeisung bzw. ab dem Abgang des Elternverteilers. */
  cable: CableResult | null;
  /** Spannungsfall ab Einspeisung bis zu den Klemmen dieses Verteilers je Phase; null = keine Leitung angegeben. */
  busDropPct: PhaseTotals | null;
}

/**
 * Rechnet einen Verteiler samt Unterverteilern. Alle Ergebnisse (auch die der Unterverteiler)
 * landen in `all`.
 */
export function calcDistributor(
  dist: Distributor,
  fx: Map<string, FixtureType>,
  project: Project,
  all: Map<string, DistributorResult> = new Map(),
  /** Hängt an einem einphasigen Abgang: Alle Ströme fließen über einen Leiter. */
  singlePhase = false,
): DistributorResult {
  const amps = zeroPhases();
  const wattPerPhase = zeroPhases();
  const boxes = new Map<string, BoxResult>();
  const direct = new Map<string, OutletResult>();
  let watt = 0;
  let fixtureCount = 0;

  for (const outlet of dist.outlets) {
    const childRes = outlet.child ? calcDistributor(outlet.child, fx, project, all, !outlet.threePhase) : undefined;
    const r = calcOutlet(outlet, fx, project, childRes);
    direct.set(outlet.id, r);
    watt += r.watt;
    fixtureCount += r.fixtureCount;
    for (const p of PHASES) {
      amps[p] += r.phaseAmps[p];
      wattPerPhase[p] += r.phaseWatt[p];
    }
  }

  for (const box of dist.plugboxes) {
    const r = calcBox(box, fx, project);
    boxes.set(box.id, r);
    watt += r.watt;
    fixtureCount += r.fixtureCount;
    for (const p of PHASES) {
      amps[p] += r.amps[p];
      wattPerPhase[p] += r.wattPerPhase[p];
    }
  }

  const values = PHASES.map((p) => amps[p]);
  const maxPhaseAmps = Math.max(...values);
  const minPhaseAmps = Math.min(...values);

  const res: DistributorResult = {
    watt,
    amps,
    wattPerPhase,
    maxPhaseAmps,
    imbalancePct: maxPhaseAmps > 0 ? ((maxPhaseAmps - minPhaseAmps) / maxPhaseAmps) * 100 : 0,
    fixtureCount,
    direct,
    boxes,
    pctOfBudget: dist.maxWatt > 0 ? (watt / dist.maxWatt) * 100 : 0,
    pctOfPhaseLimit: dist.maxAmpsPerPhase > 0 ? (maxPhaseAmps / dist.maxAmpsPerPhase) * 100 : 0,
    remainingWatt: dist.maxWatt > 0 ? dist.maxWatt - watt : 0,
    overBudget: dist.maxWatt > 0 && watt > dist.maxWatt,
    overPhase: dist.maxAmpsPerPhase > 0 && maxPhaseAmps > dist.maxAmpsPerPhase,
    neutralAmps: singlePhase ? sumPhases(amps) : neutralCurrent(amps, project.thirdHarmonicPct),
    cable: calcCable(dist.cable, project, amps, wattPerPhase, singlePhase),
    busDropPct: null,
  };
  all.set(dist.id, res);
  return res;
}

const sumPhases = (v: PhaseTotals) => v.L1 + v.L2 + v.L3;
const uniform = (v: number): PhaseTotals => ({ L1: v, L2: v, L3: v });
const maxPhase = (v: PhaseTotals) => Math.max(v.L1, v.L2, v.L3);

export interface CableResult {
  cable: CableType;
  lengthM: number;
  /** Strom im höchstbelasteten Außenleiter. */
  amps: number;
  neutralAmps: number;
  /** Eigener Spannungsfall L–N je Phase in % (ohne vorgelagerte Leitungen). */
  dropPct: PhaseTotals;
  maxDropPct: number;
  maxDropV: number;
  /** Belastbarkeit je Ader; bei Lastkabeln für die Zahl belasteter Kreise gemindert. */
  ratedAmps: number;
  /** Nur Lastkabel: Zahl gleichzeitig belasteter Kreise. */
  loadedCircuits?: number;
  ampacityExceeded: boolean;
  neutralExceeded: boolean;
}

/** Drehstromleitung: ab 4 Adern oder als Satz Einzeladern (Powerlock, "1 Ader"). */
export function isThreePhaseCable(cable: Pick<CableType, 'cores'>): boolean {
  return cable.cores >= 4 || cable.cores === 1;
}

/** Lastkabel mit eigenem Stromkreis je Abgang (z. B. 18G2,5). */
export function isMulticore(cable: Pick<CableType, 'circuits'> | undefined): boolean {
  return (cable?.circuits ?? 0) > 1;
}

/**
 * Neutralleiterstrom: geometrische Summe der Phasenströme (gleicher cos φ angenommen) plus
 * 3. Oberschwingung, die sich im Neutralleiter nicht aufhebt, sondern addiert.
 */
export function neutralCurrent(a: PhaseTotals, thirdHarmonicPct: number): number {
  const { L1, L2, L3 } = a;
  const fundamental = Math.sqrt(Math.max(0, L1 * L1 + L2 * L2 + L3 * L3 - L1 * L2 - L2 * L3 - L3 * L1));
  const harmonic = (sumPhases(a) * thirdHarmonicPct) / 100;
  return Math.hypot(fundamental, harmonic);
}

/** Umrechnungsfaktoren für vieladrige Leitungen in Luft nach DIN VDE 0298-4: [belastete Adern, Faktor]. */
const GROUPING: [number, number][] = [
  [3, 1],
  [5, 0.75],
  [7, 0.65],
  [10, 0.55],
  [14, 0.5],
  [19, 0.45],
  [24, 0.4],
  [40, 0.35],
  [61, 0.3],
];

/** Minderung für ein Lastkabel; je Kreis sind zwei Adern belastet, Zwischenwerte zählen zur nächsten Stufe. */
export function groupingFactor(loadedCircuits: number): number {
  const cores = loadedCircuits * 2;
  return (GROUPING.find(([n]) => cores <= n) ?? GROUPING[GROUPING.length - 1])[1];
}

/**
 * Spannungsfall und Belastung einer Leitung, Spannungsfall bezogen auf U_LN.
 *
 * Mit Ia = P / U (Wirkstrom) und Ib = √(I² − Ia²) (Blindstrom) je Phase und R = L / (κ · A):
 * - Einphasig (2/3 Adern oder einphasiger Abgang): ΔU = 2 · R · ΣIa, alles hängt an derselben Phase.
 * - Drehstrom: Außenleiter plus Rückweg über den Neutralleiter, für jede Phase p mit den anderen q, r:
 *   ΔU_p = R · (2·Ia_p − (Ia_q + Ia_r)/2 + √3/2 · |Ib_q − Ib_r|).
 *   Symmetrisch belastet ergibt das R · Ia, bei nur einer belasteten Phase 2 · R · Ia.
 *
 * Der Betrag im Blindanteil ist die ungünstige Annahme, weil induktiv/kapazitiv nicht bekannt ist.
 * Leitungsinduktivität und der Spannungsfall durch Oberschwingungen sind nicht berücksichtigt.
 */
export function calcCable(
  spec: CableSpec | undefined,
  project: Project,
  amps: PhaseTotals,
  wattPerPhase: PhaseTotals,
  singlePhase = false,
): CableResult | null {
  if (!spec) return null;
  const cable = project.cableTypes.find((c) => c.id === spec.cableTypeId);
  if (!cable || cable.crossSectionMm2 <= 0) return null;

  const U = project.voltage;
  const lengthM = Math.max(0, spec.lengthM);
  const R = lengthM / (project.conductivity * cable.crossSectionMm2);
  const active = PHASES.map((p) => (U > 0 ? wattPerPhase[p] / U : 0));
  const reactive = PHASES.map((p, i) => Math.sqrt(Math.max(0, amps[p] ** 2 - active[i] ** 2)));

  let dropPct: PhaseTotals;
  let conductorAmps: number;
  let neutralAmps: number;
  if (singlePhase || !isThreePhaseCable(cable)) {
    dropPct = uniform((2 * R * active.reduce((a, b) => a + b, 0) * 100) / U);
    conductorAmps = sumPhases(amps);
    neutralAmps = conductorAmps;
  } else {
    const drop = (p: number) => {
      const q = (p + 1) % 3;
      const r = (p + 2) % 3;
      const amp =
        2 * active[p] - (active[q] + active[r]) / 2 + (Math.sqrt(3) / 2) * Math.abs(reactive[q] - reactive[r]);
      // Schwach belastete Phasen können rechnerisch steigen; das wird nicht gutgeschrieben.
      return Math.max(0, (R * amp * 100) / U);
    };
    dropPct = { L1: drop(0), L2: drop(1), L3: drop(2) };
    conductorAmps = maxPhase(amps);
    neutralAmps = neutralCurrent(amps, project.thirdHarmonicPct);
  }
  const maxDropPct = maxPhase(dropPct);

  return {
    cable,
    lengthM,
    amps: conductorAmps,
    neutralAmps,
    dropPct,
    maxDropPct,
    maxDropV: (maxDropPct * U) / 100,
    ratedAmps: cable.maxAmps,
    ampacityExceeded: cable.maxAmps > 0 && conductorAmps > cable.maxAmps,
    neutralExceeded: cable.maxAmps > 0 && neutralAmps > cable.maxAmps && neutralAmps > conductorAmps,
  };
}

/** Lastkabel: jeder Abgang hat Hin- und Rückleiter für sich. Trägt die Kreise in `outlets` ein. */
function calcMulticore(
  box: PlugBox,
  project: Project,
  outlets: Map<string, OutletResult>,
): CableResult | null {
  const loaded = [...outlets.values()].filter((o) => o.amps > 0);
  const factor = groupingFactor(loaded.length);
  let worst: CableResult | null = null;
  for (const or of outlets.values()) {
    const c = calcCable(box.cable, project, or.phaseAmps, or.phaseWatt, true);
    if (!c) return null;
    c.ratedAmps *= factor;
    c.loadedCircuits = loaded.length;
    c.ampacityExceeded = c.ratedAmps > 0 && c.amps > c.ratedAmps + 1e-9;
    or.totalDropPct = c.maxDropPct;
    if (!worst || c.amps > worst.amps) worst = c;
  }
  return worst;
}

/**
 * Summiert die Spannungsfälle von der Einspeisung nach unten. `upstream` ist der Spannungsfall je Phase
 * an der Stelle, an der die Zuleitung dieses Verteilers beginnt.
 */
function applyDrops(
  dist: Distributor,
  project: Project,
  all: Map<string, DistributorResult>,
  upstream: PhaseTotals | null,
) {
  const res = all.get(dist.id)!;
  const add = (a: PhaseTotals | null, b: PhaseTotals | null | undefined): PhaseTotals | null =>
    !a ? (b ?? null) : !b ? a : { L1: a.L1 + b.L1, L2: a.L2 + b.L2, L3: a.L3 + b.L3 };
  const at = (v: PhaseTotals | null, o: Outlet) => (v ? (o.threePhase ? maxPhase(v) : v[o.phase]) : null);
  const plus = (a: number | null, b: number | null | undefined) => (a == null && b == null ? null : (a ?? 0) + (b ?? 0));

  const bus = add(upstream, res.cable?.dropPct);
  res.busDropPct = bus;

  for (const o of dist.outlets) {
    const or = res.direct.get(o.id)!;
    or.totalDropPct = plus(at(bus, o), or.cable?.maxDropPct);
    if (o.child) applyDrops(o.child, project, all, bus && !o.threePhase ? uniform(bus[o.phase]) : bus);
  }

  for (const box of dist.plugboxes) {
    const br = res.boxes.get(box.id)!;
    const multicore = isMulticore(br.cable?.cable);
    const boxBus = multicore ? bus : add(bus, br.cable?.dropPct);
    for (const o of box.outlets) {
      const or = br.outlets.get(o.id)!;
      // Beim Lastkabel steht der Spannungsfall des eigenen Kreises schon in totalDropPct.
      const circuit = multicore ? or.totalDropPct : null;
      or.totalDropPct = plus(plus(at(boxBus, o), circuit), or.cable?.maxDropPct);
      if (or.watt > 0 && or.totalDropPct !== null && or.totalDropPct > (br.worstDrop?.pct ?? -1))
        br.worstDrop = { outletId: o.id, pct: or.totalDropPct };
    }
  }
}

export interface ProjectResult {
  watt: number;
  fixtureCount: number;
  distributors: Map<string, DistributorResult>;
  /** Stückzahlen je Verbrauchertyp über das ganze Projekt. */
  fixtureTotals: Map<string, { qty: number; watt: number }>;
  issues: Issue[];
}

export type IssueLevel = 'error' | 'warn';

export type IssueCode =
  | 'dist-budget'
  | 'dist-phase'
  | 'dist-high'
  | 'dist-neutral'
  | 'dist-imbalance'
  | 'cable-ampacity'
  | 'cable-neutral'
  | 'cable-protection'
  | 'cable-unprotected'
  | 'cable-circuits'
  | 'cable-phases'
  | 'cable-missing-type'
  | 'cable-drop'
  | 'feed-breaker'
  | 'feed-high'
  | 'outlet-breaker'
  | 'outlet-high'
  /** Selbst gesetztes Ziel-Maximum überschritten – reine Planungshilfe, nicht im Report. */
  | 'outlet-target';

export interface Issue {
  level: IssueLevel;
  code: IssueCode;
  scope: string;
  message: string;
}

export function calcProject(project: Project): ProjectResult {
  const fx = fixtureIndex(project);
  const distributors = new Map<string, DistributorResult>();
  const fixtureTotals = new Map<string, { qty: number; watt: number }>();
  const issues: Issue[] = [];
  /** Spannungsfall am Elternverteiler, je Unterverteiler. */
  const dropAt = new Map<string, number>();
  let watt = 0;
  let fixtureCount = 0;

  const addFixtureTotals = (outlet: Outlet) => {
    if (!outlet.enabled) return;
    for (const load of outlet.loads) {
      if (load.qty <= 0) continue;
      const f = fx.get(load.fixtureId);
      if (!f) continue;
      const prev = fixtureTotals.get(load.fixtureId) ?? { qty: 0, watt: 0 };
      prev.qty += load.qty;
      prev.watt += load.qty * f.watt;
      fixtureTotals.set(load.fixtureId, prev);
    }
  };

  // Hauptverteiler enthalten ihre Unterverteiler bereits in der Summe.
  for (const dist of project.distributors) {
    const dr = calcDistributor(dist, fx, project, distributors);
    watt += dr.watt;
    fixtureCount += dr.fixtureCount;
  }

  for (const dist of project.distributors) applyDrops(dist, project, distributors, null);

  const add = (level: IssueLevel, code: IssueCode, scope: string, message: string) =>
    issues.push({ level, code, scope, message });
  const A = (n: number) => `${n.toLocaleString('de-DE', { maximumFractionDigits: 1 })} A`;
  const pct = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
  const limit = project.maxVoltageDropPct;

  /** Prüfungen, die für jede Leitung gelten. `fuse` = vorgeschaltete Absicherung, falls bekannt. */
  const checkCable = (scope: string, what: string, spec: CableSpec | undefined, c: CableResult | null, fuse: number) => {
    if (spec && !c) {
      add('warn', 'cable-missing-type', scope, `${what}: Kabeltyp fehlt oder hat keinen Querschnitt – nicht gerechnet.`);
    }
    if (!c) return;
    const name = `${what} ${c.cable.name}`;
    const reduced =
      c.loadedCircuits !== undefined ? ` (gemindert bei ${c.loadedCircuits} belasteten Kreisen)` : '';
    if (c.ampacityExceeded)
      add('error', 'cable-ampacity', scope, `${name}: ${A(c.amps)} über Belastbarkeit ${A(c.ratedAmps)}${reduced}.`);
    if (c.neutralExceeded)
      add('error', 'cable-neutral', scope, `${name}: Neutralleiter ${A(c.neutralAmps)} über Belastbarkeit ${A(c.ratedAmps)}.`);
    if (c.cable.maxAmps > 0 && fuse > c.cable.maxAmps)
      add('error', 'cable-protection', scope, `${name}: Absicherung ${A(fuse)} schützt das Kabel nicht (nur ${A(c.cable.maxAmps)}).`);
  };

  const checkOutlet = (scope: string, outlet: Outlet, or: OutletResult) => {
    const per = outlet.threePhase ? ' je Phase' : '';
    if (or.status === 'over')
      add('error', 'outlet-breaker', scope, `${A(or.amps)}${per} über Absicherung ${A(outlet.breakerAmps)} (${fmtW(or.watt)}).`);
    else if (or.nearBreaker && or.watt > 0)
      add('warn', 'outlet-high', scope, `${A(or.amps)}${per}: Absicherung ${A(outlet.breakerAmps)} zu ${Math.round(or.pctOfBreaker)} % ausgelastet.`);
    if (or.status !== 'over' && or.overTarget)
      add('warn', 'outlet-target', scope, `${fmtW(or.watt)} über eigenem Maximum ${fmtW(outlet.maxWatt)}.`);
    if (outlet.child) return;
    checkCable(scope, 'Leitung', outlet.cable, or.cable, outlet.breakerAmps);
    if (outlet.threePhase && or.cable && !isThreePhaseCable(or.cable.cable))
      add('error', 'cable-phases', scope, `Drehstromabgang mit ${or.cable.cable.cores}-adriger Leitung ${or.cable.cable.name}.`);
  };

  for (const { dist, parentOutlet } of flattenDistributors(project)) {
    const dr = distributors.get(dist.id)!;

    if (dr.overBudget)
      add('error', 'dist-budget', dist.name, `Leistungsbudget überschritten: ${fmtW(dr.watt)} von ${fmtW(dist.maxWatt)}.`);
    if (dr.overPhase)
      add('error', 'dist-phase', dist.name, `Phasenabsicherung überschritten: ${A(dr.maxPhaseAmps)} von ${A(dist.maxAmpsPerPhase)}.`);
    else {
      if (dr.pctOfPhaseLimit > project.warnPct)
        add('warn', 'dist-high', dist.name, `Höchste Phase ${A(dr.maxPhaseAmps)}: Absicherung ${A(dist.maxAmpsPerPhase)} zu ${Math.round(dr.pctOfPhaseLimit)} % ausgelastet.`);
      if (dr.imbalancePct > 25 && dr.maxPhaseAmps > 5)
        add('warn', 'dist-imbalance', dist.name, `Schieflast ${dr.imbalancePct.toFixed(0)} % (L1 ${A(dr.amps.L1)} / L2 ${A(dr.amps.L2)} / L3 ${A(dr.amps.L3)}).`);
    }
    // Der Neutralleiter ist meist nicht abgesichert – mehr als die Phasensicherung darf er nicht führen.
    if (dist.maxAmpsPerPhase > 0 && dr.neutralAmps > dist.maxAmpsPerPhase && dr.neutralAmps > dr.maxPhaseAmps)
      add('error', 'dist-neutral', dist.name, `Neutralleiter ${A(dr.neutralAmps)} über Absicherung ${A(dist.maxAmpsPerPhase)}.`);

    checkCable(dist.name, 'Zuleitung', dist.cable, dr.cable, parentOutlet?.breakerAmps ?? dist.maxAmpsPerPhase);
    if (dr.cable && (!parentOutlet || parentOutlet.threePhase) && !isThreePhaseCable(dr.cable.cable))
      add('error', 'cable-phases', dist.name, `Drehstromverteiler mit ${dr.cable.cable.cores}-adriger Zuleitung ${dr.cable.cable.name}.`);

    // Nur die erste Stelle melden, an der der Grenzwert reißt – alles dahinter liegt zwangsläufig auch darüber.
    const busDrop = dr.watt > 0 && dr.busDropPct ? maxPhase(dr.busDropPct) : 0;
    const parentDrop = parentOutlet ? (dropAt.get(dist.id) ?? 0) : 0;
    if (busDrop > limit && parentDrop <= limit)
      add('warn', 'cable-drop', dist.name, `Spannungsfall ab Einspeisung ${pct(busDrop)}, Grenzwert ${pct(limit)}.`);

    for (const outlet of dist.outlets) {
      const or = dr.direct.get(outlet.id)!;
      const scope = `${dist.name} · ${directOutletName(dist, outlet)}`;
      if (outlet.child) dropAt.set(outlet.child.id, busDrop);
      checkOutlet(scope, outlet, or);
      if (!outlet.child && or.watt > 0 && busDrop <= limit && (or.totalDropPct ?? 0) > limit)
        add('warn', 'cable-drop', scope, `Spannungsfall ab Einspeisung ${pct(or.totalDropPct!)}, Grenzwert ${pct(limit)}.`);
      addFixtureTotals(outlet);
    }

    for (const box of dist.plugboxes) {
      const br = dr.boxes.get(box.id)!;
      const scope = `${dist.name} · ${box.name}`;
      const circuits = br.cable?.cable.circuits ?? 0;
      const multicore = isMulticore(br.cable?.cable);

      if (multicore) {
        // Jeder Kreis hängt an der Sicherung seines Abgangs; die höchste entscheidet.
        checkCable(scope, 'Zuleitung', box.cable, br.cable, Math.max(0, ...box.outlets.map((o) => o.breakerAmps)));
        if (box.outlets.length > circuits)
          add('error', 'cable-circuits', scope, `${box.outlets.length} Abgänge, aber ${br.cable!.cable.name} hat nur ${circuits} Kreise.`);
      } else {
        const feed = box.feedAmps ?? 0;
        checkCable(scope, 'Zuleitung', box.cable, br.cable, feed);
        if (br.cable && feed <= 0)
          add('warn', 'cable-unprotected', scope, `Vorsicherung der Zuleitung nicht angegeben – Kabelschutz nicht geprüft.`);
        if (br.cable && feed > 0) {
          if (br.cable.amps > feed)
            add('error', 'feed-breaker', scope, `${A(br.cable.amps)} über Vorsicherung ${A(feed)}.`);
          else if (br.cable.amps > (feed * project.warnPct) / 100)
            add('warn', 'feed-high', scope, `${A(br.cable.amps)}: Vorsicherung ${A(feed)} zu ${Math.round((br.cable.amps / feed) * 100)} % ausgelastet.`);
        }
        const phases = new Set(box.outlets.filter((o) => br.outlets.get(o.id)!.watt > 0).map((o) => o.phase));
        if (br.cable && !isThreePhaseCable(br.cable.cable) && phases.size > 1)
          add('warn', 'cable-phases', scope, `${br.cable.cable.name} führt nur eine Phase, die Abgänge liegen aber auf ${[...phases].sort().join(', ')}.`);
      }

      if (br.worstDrop && br.worstDrop.pct > limit && busDrop <= limit) {
        const worst = box.outlets.find((o) => o.id === br.worstDrop!.outletId)!;
        add('warn', 'cable-drop', scope, `Spannungsfall ab Einspeisung bis ${outletName(box, worst)} ${pct(br.worstDrop.pct)}, Grenzwert ${pct(limit)}.`);
      }
      for (const outlet of box.outlets) {
        checkOutlet(`${dist.name} · ${outletName(box, outlet)}`, outlet, br.outlets.get(outlet.id)!);
        addFixtureTotals(outlet);
      }
    }
  }

  return { watt, fixtureCount, distributors, fixtureTotals, issues };
}

// ── Formatierung ───────────────────────────────────────────────────────────

export function fmtW(watt: number): string {
  if (Math.abs(watt) >= 10000) return `${(watt / 1000).toLocaleString('de-DE', { maximumFractionDigits: 1 })} kW`;
  if (Math.abs(watt) >= 1000) return `${(watt / 1000).toLocaleString('de-DE', { maximumFractionDigits: 2 })} kW`;
  return `${Math.round(watt).toLocaleString('de-DE')} W`;
}

export function fmtWattPlain(watt: number): string {
  return Math.round(watt).toLocaleString('de-DE');
}

export function fmtA(amps: number): string {
  return `${amps.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} A`;
}

export function statusColor(status: LoadStatus): string {
  switch (status) {
    case 'over':
      return 'var(--danger)';
    case 'warn':
      return 'var(--warn)';
    case 'ok':
      return 'var(--ok)';
    default:
      return 'var(--muted)';
  }
}
