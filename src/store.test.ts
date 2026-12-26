import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const mem = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  });
});

import { calcProject } from './lib/calc';
import { budgetFromAmps } from './lib/defaults';
import { normalizeProject } from './lib/projectFile';
import { DIRECT, useStore } from './store';

const s = () => useStore.getState();
const dists = () => s().project.distributors;

beforeEach(() => s().newProject());

describe('Unterverteiler', () => {
  const child = () => dists()[1].outlets[0].child!;
  const outletId = () => dists()[1].outlets[0].id;

  beforeEach(() => {
    s().addDistributor('tpl_125');
    s().attachChild(dists()[1].id, outletId(), 'tpl_32');
  });

  it('lässt sich bearbeiten', () => {
    s().updateDistributor(child().id, { name: 'Bühne links', maxWatt: 5000 });
    expect(child()).toMatchObject({ name: 'Bühne links', maxWatt: 5000 });
  });

  it('Zuleitung folgt dem Abgang', () => {
    s().updateOutlet(dists()[1].id, DIRECT, outletId(), { connector: 'cee16-1p', threePhase: false, breakerAmps: 16 });
    expect(child().maxAmpsPerPhase).toBe(16);
    expect(child().maxWatt).toBe(budgetFromAmps(16, s().project, false));
  });

  it('von Hand gesetzte Zuleitung bleibt stehen', () => {
    s().updateDistributor(child().id, { maxAmpsPerPhase: 25, maxWatt: 9000 });
    s().updateOutlet(dists()[1].id, DIRECT, outletId(), { breakerAmps: 16 });
    expect(child()).toMatchObject({ maxAmpsPerPhase: 25, maxWatt: 9000 });
  });
});

it('vergibt nach dem Löschen keine doppelten Verteilernamen', () => {
  s().addDistributor('tpl_32');
  s().addDistributor('tpl_32');
  s().removeDistributor(dists()[1].id);
  s().addDistributor('tpl_32');
  const names = dists().map((d) => d.name);
  expect(new Set(names).size).toBe(names.length);
});

describe('Vorlagen', () => {
  it('merken sich Abgangszahl, Absicherung, Ziel-Maximum und Phase', () => {
    const [d] = dists();
    s().setOutletCount(d.id, d.plugboxes[0].id, 3);
    s().updateOutlet(d.id, d.plugboxes[0].id, d.plugboxes[0].outlets[1].id, { breakerAmps: 10, maxWatt: 1500, phase: 'L3' });
    s().addDirectOutlet(d.id, 'cee32-3p');
    s().addDirectOutlet(d.id, 'cee32-3p');
    s().updateOutlet(d.id, DIRECT, dists()[0].outlets[1].id, { breakerAmps: 25 });
    s().saveTemplate(d.id, 'Meine');
    s().addDistributor(s().project.templates![0].id);
    const copy = dists()[1];
    expect(copy.plugboxes.map((b) => b.outlets.length)).toEqual([3, 6]);
    expect(copy.plugboxes[0].outlets[1]).toMatchObject({ breakerAmps: 10, maxWatt: 1500, phase: 'L3', loads: [] });
    expect(copy.outlets.map((o) => o.breakerAmps)).toEqual([32, 25]);
  });

  it('ältere Vorlagen ohne Plugbox-Details funktionieren weiter', () => {
    s().patchProject({
      templates: [{ id: 'alt', name: 'Alt', model: '', maxAmpsPerPhase: 63, outlets: [{ connector: 'schuko', count: 2 }], plugboxes: 1 }],
    });
    s().addDistributor('alt');
    expect(dists()[1].plugboxes[0].outlets).toHaveLength(6);
    expect(dists()[1].outlets.map((o) => o.breakerAmps)).toEqual([16, 16]);
  });
});

it('repariert Projekte, in denen cos φ oder Spannung als 0 gespeichert wurde', () => {
  const p = normalizeProject({ ...s().project, cosPhi: 0, voltage: 0, conductivity: 0 });
  expect(p).toMatchObject({ cosPhi: 0.95, voltage: 230, conductivity: 56 });
  p.distributors[0].plugboxes[0].outlets[0].loads = [{ fixtureId: 'fx_forte', qty: 10 }];
  expect(calcProject(p).issues.map((i) => i.code)).toContain('outlet-breaker');
});

describe('Rückgängig', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const pause = () => vi.advanceTimersByTime(1000);

  it('macht Schritte rückgängig und wiederholt sie, Tippen zählt als ein Schritt', () => {
    const start = s().project;
    for (const name of ['S', 'Sh', 'Show']) s().patchProject({ name });
    pause();
    s().removeDistributor(dists()[0].id);
    s().undo();
    expect(dists()).toHaveLength(1);
    expect(s().project.name).toBe('Show');
    s().undo();
    expect(s().project).toBe(start);
    s().redo();
    s().redo();
    expect(dists()).toHaveLength(0);
  });

  it('fasst verschiedene Aktionen nicht zusammen, auch wenn sie schnell kommen', () => {
    const d = dists()[0];
    s().bumpQty(d.id, d.plugboxes[0].id, d.plugboxes[0].outlets[0].id, 'fx_forte', 1);
    s().bumpQty(d.id, d.plugboxes[0].id, d.plugboxes[0].outlets[3].id, 'fx_forte', 1);
    s().balancePhases(d.id, 'loads');
    s().undo();
    const used = () => dists()[0].plugboxes[0].outlets.flatMap((o, i) => (o.loads.length ? [i] : []));
    expect(used()).toEqual([0, 3]);
    s().undo();
    expect(used()).toEqual([0]);
  });

  it('lässt Änderungen anderer Bearbeiter stehen', () => {
    const base = s().project;
    s().commitCloud({ id: 'x', version: 1, project: base }, base);
    s().patchProject({ name: 'Meins' });
    const merged = { ...s().project, venue: 'von Kollegen' };
    s().commitCloud({ id: 'x', version: 2, project: merged }, merged);
    s().undo();
    expect(s().project).toMatchObject({ name: base.name, venue: 'von Kollegen' });
    s().redo();
    expect(s().project).toMatchObject({ name: 'Meins', venue: 'von Kollegen' });
  });

  it('ein neues Projekt leert den Verlauf', () => {
    s().patchProject({ name: 'Alt' });
    s().newProject();
    const p = s().project;
    s().undo();
    expect(s().project).toBe(p);
  });
});
