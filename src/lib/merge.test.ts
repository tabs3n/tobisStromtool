import { beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../types';
import { createEmptyProject, makeDistributor, makePlugBox } from './defaults';
import { mergeProjects } from './merge';

let base: Project;
let local: Project;
let remote: Project;
beforeEach(() => {
  base = createEmptyProject();
  local = structuredClone(base);
  remote = structuredClone(base);
});
const merge = () => mergeProjects(base, local, remote);
const boxes = (p: Project) => p.distributors[0].plugboxes;

describe('mergeProjects', () => {
  it('übernimmt Änderungen an verschiedenen Stellen von beiden Seiten', () => {
    local.name = 'Show';
    boxes(local)[0].outlets[0].loads = [{ fixtureId: 'fx_forte', qty: 2 }];
    boxes(remote)[0].outlets[0].loads = [{ fixtureId: 'fx_glpx5', qty: 1 }];
    boxes(remote)[1].name = 'Bühne';
    remote.distributors.push(makeDistributor('Neu'));
    const m = merge();
    expect(m.name).toBe('Show');
    expect(boxes(m)[1].name).toBe('Bühne');
    expect(m.distributors.map((d) => d.name)).toEqual(['Avo1', 'Neu']);
    expect(boxes(m)[0].outlets[0].loads.map((l) => l.fixtureId).sort()).toEqual(['fx_forte', 'fx_glpx5']);
  });

  it('gleiche Stelle auf beiden Seiten: die eigene Eingabe gilt', () => {
    local.venue = 'Köln';
    remote.venue = 'Bonn';
    expect(merge().venue).toBe('Köln');
  });

  it('löscht Unverändertes, behält aber Bearbeitetes', () => {
    remote.distributors[0].plugboxes = [];
    boxes(local)[1].name = 'Bearbeitet';
    expect(boxes(merge()).map((b) => b.name)).toEqual(['Bearbeitet']);
  });

  it('nummeriert Abgänge neu, wenn beide Seiten welche anlegen', () => {
    for (const p of [local, remote]) boxes(p)[0].outlets.push({ ...makePlugBox('x', p).outlets[0], index: 7 });
    expect(boxes(merge())[0].outlets.map((o) => o.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('behält die umsortierte Reihenfolge', () => {
    boxes(local).reverse();
    boxes(remote).push(makePlugBox('FS3', remote));
    expect(boxes(merge()).map((b) => b.name)).toEqual(['FS2', 'FS3', 'FS1']);
  });

  it('holt einen gelöschten Verbraucher zurück, wenn er inzwischen verwendet wird', () => {
    remote.fixtures = remote.fixtures.filter((f) => f.id !== 'fx_forte');
    boxes(local)[0].outlets[0].loads = [{ fixtureId: 'fx_forte', qty: 1 }];
    expect(merge().fixtures.some((f) => f.id === 'fx_forte')).toBe(true);
  });
});
