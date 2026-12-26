import { beforeEach, describe, expect, it } from 'vitest';
import type { Outlet, Project } from '../types';
import { balanceDistributor } from './balance';
import { calcProject } from './calc';
import { createEmptyProject, makeDirectOutlet, makeDistributor } from './defaults';

let project: Project;
const dist = () => project.distributors[0];
const load = (o: Outlet, qty: number) => (o.loads = [{ fixtureId: 'last', qty }]);
const watts = (p: Project) => calcProject(p).watt;

beforeEach(() => {
  project = createEmptyProject();
  project.fixtures = [{ id: 'last', name: 'Last', watt: 100, color: '#ffffff' }];
});

describe('Phasen verteilen', () => {
  it('Bestückung tauschen: Phasen bleiben, Lasten wandern nur innerhalb der Box', () => {
    const [fs1, fs2] = dist().plugboxes;
    // 1 und 4 liegen auf L1
    load(fs1.outlets[0], 10);
    load(fs1.outlets[3], 10);
    load(fs2.outlets[0], 10);
    const r = balanceDistributor(project, dist().id, 'loads');
    expect(r.before).toBe(100);
    expect(r.after).toBeCloseTo(0, 6);
    const after = r.project.distributors[0];
    expect(after.plugboxes.map((b) => b.outlets.map((o) => o.phase))).toEqual(
      dist().plugboxes.map((b) => b.outlets.map((o) => o.phase)),
    );
    expect(after.plugboxes.map((b) => b.outlets.filter((o) => o.loads.length).length)).toEqual([2, 1]);
    expect(watts(r.project)).toBe(watts(project));
    expect(fs1.outlets[0].loads).toHaveLength(1); // Original unverändert
  });

  it('Phasen neu zuordnen: Bestückung bleibt, fixierte Abgänge auch', () => {
    const qty = [9, 7, 6, 5, 4, 3, 2, 2, 1, 1, 1, 1];
    const all = dist().plugboxes.flatMap((b) => b.outlets);
    all.forEach((o, i) => {
      load(o, qty[i]);
      o.phase = 'L1';
    });
    all[0].phaseLocked = true;
    const r = balanceDistributor(project, dist().id, 'phases');
    const after = r.project.distributors[0].plugboxes.flatMap((b) => b.outlets);
    expect(r.after).toBeCloseTo(0, 6); // 42 = 3 × 14
    expect(after[0].phase).toBe('L1');
    expect(after.map((o) => o.loads[0].qty)).toEqual(qty);
  });

  it('eine Box an 3-adriger Leitung wechselt nur als Ganzes', () => {
    const [fs1, fs2] = dist().plugboxes;
    fs1.cable = { cableTypeId: 'cbl_3g25', lengthM: 10 };
    fs1.outlets.forEach((o) => (o.phase = 'L1'));
    load(fs1.outlets[0], 5);
    load(fs1.outlets[1], 5);
    load(fs2.outlets[0], 10);
    const r = balanceDistributor(project, dist().id, 'phases');
    const [a, b] = r.project.distributors[0].plugboxes;
    expect(new Set(a.outlets.map((o) => o.phase)).size).toBe(1);
    expect(b.outlets[0].phase).not.toBe(a.outlets[0].phase);
  });

  it('überlastet keine Zuleitung, um den Verteiler auszugleichen', () => {
    const [fs1] = dist().plugboxes;
    fs1.cable = { cableTypeId: 'cbl_25', lengthM: 10 };
    fs1.feedAmps = 16;
    const direct = [0, 1].map((i) => makeDirectOutlet('schuko', i + 1, i));
    direct.forEach((o) => {
      load(o, 30);
      o.phaseLocked = true;
    });
    dist().outlets = direct; // L1 und L2 schwer belastet, L3 leer
    for (const o of fs1.outlets.slice(0, 3)) load(o, 15);
    const r = balanceDistributor(project, dist().id, 'phases');
    expect(calcProject(r.project).issues.map((i) => i.code)).not.toContain('feed-breaker');
  });

  it('gleicht dreiphasige Unterverteiler mit aus', () => {
    const o = makeDirectOutlet('cee32-3p', 1, 0);
    o.child = makeDistributor('Vt2');
    o.child.outlets = [0, 1, 2].map((i) => makeDirectOutlet('schuko', i + 1, 0));
    o.child.outlets.forEach((x) => load(x, 5));
    dist().plugboxes = [];
    dist().outlets = [o];
    expect(balanceDistributor(project, dist().id, 'phases')).toMatchObject({ before: 100, changed: 2 });
  });

  it('bleibt bei großen Verteilern schnell', () => {
    dist().plugboxes = Array.from({ length: 20 }, (_, b) => ({
      id: `b${b}`,
      name: `FS${b}`,
      outlets: Array.from({ length: 6 }, (_, i) => ({ ...makeDirectOutlet('schuko', i + 1, 0), loads: [{ fixtureId: 'last', qty: ((b * 7 + i * 3) % 11) + 1 }] })),
    }));
    const t = performance.now();
    const r = balanceDistributor(project, dist().id, 'phases');
    expect(performance.now() - t).toBeLessThan(3000);
    expect(r.after).toBeLessThan(1);
  });
});
