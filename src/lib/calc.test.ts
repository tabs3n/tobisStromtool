import { beforeEach, describe, expect, it } from 'vitest';
import type { Outlet, PlugBox, Project } from '../types';
import { calcProject, isThreePhaseCable } from './calc';
import { createEmptyProject } from './defaults';

let project: Project;
let box: PlugBox;

const load = (outlet: Outlet, qty: number) => {
  outlet.loads = [{ fixtureId: 'last', qty }];
};
const boxResult = () => calcProject(project).distributors.get(project.distributors[0].id)!.boxes.get(box.id)!;
const codes = () => calcProject(project).issues.map((i) => i.code);

beforeEach(() => {
  project = createEmptyProject();
  project.fixtures = [{ id: 'last', name: 'Testlast', watt: 1000, color: '#ffffff' }];
  box = project.distributors[0].plugboxes[0];
});

describe('Spannungsfall', () => {
  const cable = (id: string, lengthM: number) => {
    box.cable = { cableTypeId: id, lengthM };
  };

  it('symmetrisch: entspricht √3·L·I·cos φ/(κ·A) bezogen auf 400 V', () => {
    for (const i of [0, 1, 2]) load(box.outlets[i], 2);
    cable('cbl_25', 50);
    const amps = 2000 / (230 * 0.95);
    const expected = ((Math.sqrt(3) * 50 * amps * 0.95) / (56 * 2.5) / (Math.sqrt(3) * 230)) * 100;
    expect(boxResult().drop!.dropPct).toBeCloseTo(expected, 6);
  });

  it('nur eine Phase belastet: Hin- und Rückleiter zählen, also doppelt so viel', () => {
    project.fixtures[0].watt = 1250;
    load(box.outlets[0], 2);
    cable('cbl_25', 50);
    const drop = boxResult().drop!;
    // 2 · 50 m · (2500 W / 230 V) / (56 · 2,5) = 7,76 V
    expect(drop.dropV).toBeCloseTo(7.764, 3);
    expect(drop.dropPct).toBeCloseTo(3.376, 3);
    expect(codes()).toContain('cable-drop');
  });

  it('stimmt bei beliebiger Schieflast mit der Zeigerrechnung überein (Obergrenze beider Vorzeichen)', () => {
    const watts = [3, 1, 2];
    const cos = 0.8;
    project.fixtures[0].cosPhi = cos;
    watts.forEach((w, i) => load(box.outlets[i], w));
    cable('cbl_25', 40);
    const R = 40 / (56 * 2.5);
    const I = watts.map((w) => (w * 1000) / (230 * cos));
    const phasor = (sign: number) => {
      const phi = sign * Math.acos(cos);
      const angle = (k: number) => (-2 * Math.PI * k) / 3;
      return Math.max(
        ...[0, 1, 2].map((p) => {
          // Realteil von I_p + I_N, gedreht auf die Lage der Phase p
          const neutral = I.reduce((a, amp, k) => a + amp * Math.cos(angle(k) - phi - angle(p)), 0);
          return R * (I[p] * Math.cos(phi) + neutral);
        }),
      );
    };
    const got = boxResult().drop!.dropV;
    const worst = Math.max(phasor(1), phasor(-1));
    expect(got).toBeGreaterThanOrEqual(worst - 1e-9);
    expect(got).toBeLessThan(worst * 1.02);
  });

  it('Powerlock (Einzeladern) rechnet als Drehstrom', () => {
    expect([1, 2, 3, 4, 5].map((cores) => isThreePhaseCable({ cores }))).toEqual([true, false, false, true, true]);
    for (const i of [0, 1, 2]) load(box.outlets[i], 2);
    cable('cbl_50', 100);
    expect(boxResult().drop!.dropV).toBeCloseTo((100 * (2000 / 230)) / (56 * 50), 6);
  });

  it('3-adrige Zuleitung trägt die ganze Box auf einer Phase', () => {
    project.cableTypes.push({ id: '3g', name: '3G2,5', cores: 3, crossSectionMm2: 2.5, maxAmps: 20 });
    for (const i of [0, 1, 2]) load(box.outlets[i], 2);
    cable('3g', 10);
    const drop = boxResult().drop!;
    expect(drop.amps).toBeCloseTo(6000 / (230 * 0.95), 6);
    expect(drop.ampacityExceeded).toBe(true);
  });
});

describe('Abgang', () => {
  it('Balken und Status passen auch bei eigenem cos φ zusammen', () => {
    project.fixtures[0] = { ...project.fixtures[0], watt: 1250, cosPhi: 0.6 };
    load(box.outlets[0], 2);
    const or = boxResult().outlets.get(box.outlets[0].id)!;
    expect(or.status).toBe('over');
    expect(or.pctOfBreaker).toBeGreaterThan(100);
    // 2500 W liegen über dem Ziel von 2000 W → Marke liegt links vom Balkenende.
    expect(or.targetPct!).toBeCloseTo(or.pctOfBreaker * 0.8, 6);
  });

  it('meldet überschrittene Absicherung', () => {
    load(box.outlets[0], 4);
    expect(codes()).toContain('outlet-breaker');
  });
});
