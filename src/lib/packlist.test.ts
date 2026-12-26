import { beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '../types';
import { createEmptyProject, makeDirectOutlet, makeDistributor } from './defaults';
import { cableRuns, collectLabels, packlist, packlistCsv, splitLength } from './packlist';

let project: Project;
beforeEach(() => {
  project = createEmptyProject();
  const [d] = project.distributors;
  d.cable = { cableTypeId: 'cbl_50', lengthM: 20 };
  d.plugboxes[0].cable = { cableTypeId: 'cbl_lk18', lengthM: 35 };
  d.plugboxes[1].cable = { cableTypeId: 'cbl_lk18', lengthM: 35 };
  d.plugboxes[0].outlets[0].loads = [{ fixtureId: 'fx_forte', qty: 2 }];
  const o = makeDirectOutlet('cee32-3p', 1, 0);
  o.child = makeDistributor('Vt2');
  o.child.cable = { cableTypeId: 'cbl_6', lengthM: 10 };
  d.outlets = [o];
});

describe('Packliste', () => {
  it('teilt Strecken in wenige, knapp passende Stücke auf', () => {
    expect(splitLength(37, undefined)).toEqual([37]);
    expect(splitLength(35, [10, 15, 20])).toEqual([20, 15]);
    expect(splitLength(32, [15, 16, 25])).toEqual([16, 16]);
    expect(splitLength(8, [5, 10, 25])).toEqual([10]);
    expect(splitLength(260, [25, 50, 10])).toEqual([50, 50, 50, 50, 50, 10]);
  });

  it('zählt Kabel aller Ebenen', () => {
    expect(cableRuns(project).map((r) => `${r.from}>${r.to}`)).toEqual(['Einspeisung>Avo1', 'Avo1>FS1', 'Avo1>FS2', 'Avo1.1>Vt2']);
    project.cableTypes.find((c) => c.id === 'cbl_lk18')!.stockLengths = [15, 20];
    const rows = packlist(project).find((g) => g.title === 'Kabel')!.rows;
    expect(rows.map((r) => [r.item, r.detail, r.qty, r.unit])).toEqual([
      ['Lastkabel 18G2,5', '20 m', 2, 'Stk.'],
      ['Lastkabel 18G2,5', '15 m', 2, 'Stk.'],
      ['H07RN-F 5G6', '10 m', 1, 'Stk.'],
      ['Powerlock 1×50', '20 m · Satz aus 5 Leitungen', 1, 'Satz'],
    ]);
  });

  it('CSV maskiert Trennzeichen und Formeln', () => {
    const csv = packlistCsv([{ title: 'X', rows: [{ item: '=1+1', detail: 'a;"b"', qty: 1, unit: 'Stk.', usage: '' }] }]);
    expect(csv).toContain(`X;'=1+1;"a;""b""";1;Stk.;`);
  });

  it('Labels: je Kabelende eines, leere Abgänge nur auf Wunsch', () => {
    const none = { distributors: false, plugboxes: false, outlets: false, cables: false, usedOnly: true };
    expect(collectLabels(project, { ...none, cables: true })).toHaveLength(8);
    expect(collectLabels(project, { ...none, outlets: true }).map((l) => [l.title, l.tag, l.lines[0]])).toEqual([
      ['Avo1.1', '3~', '→ Vt2'],
      ['FS1_1', 'L1', '2× Robe Forte'],
    ]);
    expect(collectLabels(project, { ...none, outlets: true, usedOnly: false })).toHaveLength(13);
  });
});
