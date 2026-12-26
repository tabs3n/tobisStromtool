import type { CableSpec, CableType, Project } from '../types';
import { calcProject, nameOfOutlet, outletName, qtyOf } from './calc';
import { connectorLabel, directOutletName } from './defaults';
import { flattenDistributors } from './tree';

/** Eine verlegte Leitung im Plan. */
export interface CableRun {
  from: string;
  to: string;
  cable: CableType;
  lengthM: number;
}

export interface PackRow {
  item: string;
  detail: string;
  qty: number;
  unit: string;
  /** Wofür: Namen der Verteiler, Plugboxen bzw. Strecken. */
  usage: string;
}

export interface PackGroup {
  title: string;
  rows: PackRow[];
}

/** "3× Robe Esprite, 1× Hazer" */
export function loadText(project: Project, outlet: Parameters<typeof qtyOf>[0]): string {
  return project.fixtures
    .map((f) => [qtyOf(outlet, f.id), f.name] as const)
    .filter(([q]) => q > 0)
    .map(([q, name]) => `${q}× ${name}`)
    .join(', ');
}

export function cableRuns(project: Project): CableRun[] {
  const runs: CableRun[] = [];
  const add = (from: string, to: string, spec: CableSpec | undefined) => {
    const cable = project.cableTypes.find((c) => c.id === spec?.cableTypeId);
    if (spec && cable) runs.push({ from, to, cable, lengthM: spec.lengthM });
  };
  for (const { dist, parent, parentOutlet } of flattenDistributors(project)) {
    add(parent && parentOutlet ? directOutletName(parent, parentOutlet) : 'Einspeisung', dist.name, dist.cable);
    for (const o of dist.outlets)
      if (!o.child) add(directOutletName(dist, o), loadText(project, o) || 'Verbraucher', o.cable);
    for (const box of dist.plugboxes) {
      add(dist.name, box.name, box.cable);
      for (const o of box.outlets) add(outletName(box, o), loadText(project, o) || 'Verbraucher', o.cable);
    }
  }
  return runs;
}

/**
 * Deckt eine Strecke mit vorhandenen Längen ab: möglichst wenige Stücke, dann möglichst wenig Überlänge.
 * Ohne Lagerlängen kommt die geplante Länge zurück.
 */
export function splitLength(lengthM: number, stock: number[] | undefined): number[] {
  const sizes = [...new Set(stock ?? [])].filter((s) => s > 0).sort((a, b) => b - a);
  if (sizes.length === 0 || lengthM <= 0) return [lengthM];
  // Bei sehr langen Strecken genügt es, die letzten vier Stücke zu optimieren.
  const count = Math.max(1, Math.ceil(lengthM / sizes[0] - 1e-9));
  const long = Math.max(0, count - 4);
  const need = lengthM - long * sizes[0];
  let best: number[] = [];
  let bestSum = Infinity;
  const walk = (from: number, left: number, sum: number, picked: number[]) => {
    if (left === 0) {
      if (sum >= need - 1e-9 && sum < bestSum) {
        bestSum = sum;
        best = picked;
      }
      return;
    }
    for (let i = from; i < sizes.length; i++) walk(i, left - 1, sum + sizes[i], [...picked, sizes[i]]);
  };
  walk(0, count - long, 0, []);
  return [...Array<number>(long).fill(sizes[0]), ...best];
}

function grouped<T>(items: T[], key: (t: T) => string): T[][] {
  const map = new Map<string, T[]>();
  for (const it of items) {
    const list = map.get(key(it));
    if (list) list.push(it);
    else map.set(key(it), [it]);
  }
  return [...map.values()];
}

const uniq = (names: string[]) => [...new Set(names)].join(', ');
const metres = (n: number) => `${n.toLocaleString('de-DE', { maximumFractionDigits: 1 })} m`;

export function packlist(project: Project): PackGroup[] {
  const nodes = flattenDistributors(project).map((n) => n.dist);

  const dists = grouped(nodes, (d) => `${d.model.trim()}|${d.maxAmpsPerPhase}`).map((g): PackRow => ({
    item: g[0].model.trim() || 'Verteiler ohne Modell',
    detail: g[0].maxAmpsPerPhase > 0 ? `${g[0].maxAmpsPerPhase} A je Phase` : '',
    qty: g.length,
    unit: 'Stk.',
    usage: uniq(g.map((d) => d.name)),
  }));

  const boxes = grouped(
    nodes.flatMap((d) => d.plugboxes),
    (b) => String(b.outlets.length),
  )
    .sort((a, b) => b[0].outlets.length - a[0].outlets.length)
    .map((g): PackRow => ({
      item: `Plugbox ${g[0].outlets.length}-fach`,
      detail: '',
      qty: g.length,
      unit: 'Stk.',
      usage: uniq(g.map((b) => b.name)),
    }));

  const pieces = cableRuns(project).flatMap((run) =>
    splitLength(run.lengthM, run.cable.stockLengths).map((piece) => ({ run, piece })),
  );
  const order = (c: CableType) => project.cableTypes.findIndex((x) => x.id === c.id);
  const cables = grouped(pieces, (p) => `${p.run.cable.id}|${p.piece}`)
    .sort((a, b) => order(a[0].run.cable) - order(b[0].run.cable) || b[0].piece - a[0].piece)
    .map((g): PackRow => {
      const single = g[0].run.cable.cores === 1;
      return {
        item: g[0].run.cable.name,
        detail: single ? `${metres(g[0].piece)} · Satz aus 5 Leitungen` : metres(g[0].piece),
        qty: g.length,
        unit: single ? (g.length === 1 ? 'Satz' : 'Sätze') : 'Stk.',
        usage: uniq(g.map(({ run }) => `${run.from} → ${run.to}`)),
      };
    });

  const totals = calcProject(project).fixtureTotals;
  const fixtures = project.fixtures
    .filter((f) => totals.has(f.id))
    .map((f): PackRow => ({
      item: f.name,
      detail: `${f.watt} W`,
      qty: totals.get(f.id)!.qty,
      unit: 'Stk.',
      usage: uniq(
        flattenDistributors(project).flatMap(({ dist }) => [
          ...dist.outlets.filter((o) => o.enabled && qtyOf(o, f.id) > 0).map((o) => nameOfOutlet(dist, undefined, o)),
          ...dist.plugboxes.filter((b) => b.outlets.some((o) => o.enabled && qtyOf(o, f.id) > 0)).map((b) => b.name),
        ]),
      ),
    }));

  return [
    { title: 'Verteiler', rows: dists },
    { title: 'Plugboxen', rows: boxes },
    { title: 'Kabel', rows: cables },
    { title: 'Verbraucher', rows: fixtures },
  ].filter((g) => g.rows.length > 0);
}

/** CSV für Excel in deutscher Einstellung (Semikolon, UTF-8 mit BOM). */
export function packlistCsv(groups: PackGroup[]): string {
  const cell = (v: string | number) => {
    // Führende Rechenzeichen würde Excel als Formel ausführen.
    const s = String(v).replace(/^([=+\-@])/, "'$1");
    return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows: (string | number)[][] = [['Gruppe', 'Artikel', 'Angabe', 'Menge', 'Einheit', 'Für']];
  for (const g of groups) for (const r of g.rows) rows.push([g.title, r.item, r.detail, r.qty, r.unit, r.usage]);
  return `\uFEFF${rows.map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;
}

/* ── Labels ──────────────────────────────────────────────────────────── */

export interface Label {
  title: string;
  /** Kurzer Text im Kasten rechts oben, z. B. die Netzphase. */
  tag?: string;
  lines: string[];
}

export interface LabelOptions {
  distributors: boolean;
  plugboxes: boolean;
  outlets: boolean;
  cables: boolean;
  /** Nur belegte Abgänge. */
  usedOnly: boolean;
}

export function collectLabels(project: Project, opt: LabelOptions): Label[] {
  const labels: Label[] = [];
  const nodes = flattenDistributors(project);
  if (opt.distributors)
    for (const { dist, parent, parentOutlet } of nodes)
      labels.push({
        title: dist.name,
        tag: dist.maxAmpsPerPhase > 0 ? `${dist.maxAmpsPerPhase} A` : undefined,
        lines: [dist.model, parent && parentOutlet ? `an ${directOutletName(parent, parentOutlet)}` : 'an Einspeisung'],
      });
  for (const { dist } of nodes) {
    const outlet = (title: string, o: (typeof dist.outlets)[number], where: string) => {
      const load = o.child ? `→ ${o.child.name}` : loadText(project, o);
      if (!opt.outlets || !o.enabled || (opt.usedOnly && !load)) return;
      labels.push({ title, tag: o.threePhase ? '3~' : o.phase, lines: [load || 'frei', where] });
    };
    for (const o of dist.outlets)
      outlet(directOutletName(dist, o), o, `${dist.name} · ${o.connector ? connectorLabel(o.connector) : `${o.breakerAmps} A`}`);
    for (const box of dist.plugboxes) {
      if (opt.plugboxes)
        labels.push({ title: box.name, tag: `${box.outlets.length}×`, lines: [`an ${dist.name}`, box.note ?? ''] });
      for (const o of box.outlets) outlet(outletName(box, o), o, `${dist.name} / ${box.name} · ${o.breakerAmps} A`);
    }
  }
  if (opt.cables)
    for (const run of cableRuns(project)) {
      const lines = [`${run.from} → ${run.to}`, `${run.cable.name} · ${metres(run.lengthM)}`];
      // Ein Label je Kabelende; der Titel nennt, wo dieses Ende eingesteckt wird.
      labels.push({ title: run.from, tag: 'Anfang', lines }, { title: run.to, tag: 'Ende', lines });
    }
  return labels.map((l) => ({ ...l, lines: l.lines.filter(Boolean) }));
}

export interface LabelFormat {
  id: string;
  name: string;
  /** Seite und Etikett in mm. */
  page: [number, number];
  size: [number, number];
  cols: number;
  rows: number;
  left: number;
  top: number;
  gapX: number;
}

export const LABEL_FORMATS: LabelFormat[] = [
  { id: 'a4-70x37', name: 'A4-Bogen, 24 Stück (70 × 37 mm)', page: [210, 297], size: [70, 37], cols: 3, rows: 8, left: 0, top: 0.5, gapX: 0 },
  { id: 'a4-99x38', name: 'A4-Bogen, 14 Stück (99,1 × 38,1 mm)', page: [210, 297], size: [99.1, 38.1], cols: 2, rows: 7, left: 4.65, top: 15.15, gapX: 2.5 },
  { id: 'roll-62x29', name: 'Etikettendrucker 62 × 29 mm', page: [62, 29], size: [62, 29], cols: 1, rows: 1, left: 0, top: 0, gapX: 0 },
  { id: 'roll-100x50', name: 'Etikettendrucker 100 × 50 mm', page: [100, 50], size: [100, 50], cols: 1, rows: 1, left: 0, top: 0, gapX: 0 },
];
