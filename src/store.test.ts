import { beforeEach, describe, expect, it, vi } from 'vitest';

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
