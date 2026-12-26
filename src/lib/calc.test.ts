import { beforeEach, describe, expect, it } from 'vitest';
import type { Outlet, PlugBox, Project } from '../types';
import { calcProject, groupingFactor, isThreePhaseCable, neutralCurrent } from './calc';
import { createEmptyProject, makeDirectOutlet, makeDistributor } from './defaults';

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
    expect(boxResult().cable!.maxDropPct).toBeCloseTo(expected, 6);
  });

  it('nur eine Phase belastet: Hin- und Rückleiter zählen, also doppelt so viel', () => {
    project.fixtures[0].watt = 1250;
    load(box.outlets[0], 2);
    cable('cbl_25', 50);
    const drop = boxResult().cable!;
    // 2 · 50 m · (2500 W / 230 V) / (56 · 2,5) = 7,76 V
    expect(drop.maxDropV).toBeCloseTo(7.764, 3);
    expect(drop.maxDropPct).toBeCloseTo(3.376, 3);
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
    const got = boxResult().cable!.maxDropV;
    const worst = Math.max(phasor(1), phasor(-1));
    expect(got).toBeGreaterThanOrEqual(worst - 1e-9);
    expect(got).toBeLessThan(worst * 1.02);
  });

  it('Powerlock (Einzeladern) rechnet als Drehstrom', () => {
    expect([1, 2, 3, 4, 5].map((cores) => isThreePhaseCable({ cores }))).toEqual([true, false, false, true, true]);
    for (const i of [0, 1, 2]) load(box.outlets[i], 2);
    cable('cbl_50', 100);
    expect(boxResult().cable!.maxDropV).toBeCloseTo((100 * (2000 / 230)) / (56 * 50), 6);
  });

  it('3-adrige Zuleitung trägt die ganze Box auf einer Phase', () => {
    project.cableTypes.push({ id: '3g', name: '3G2,5', cores: 3, crossSectionMm2: 2.5, maxAmps: 20 });
    for (const i of [0, 1, 2]) load(box.outlets[i], 2);
    cable('3g', 10);
    const drop = boxResult().cable!;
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

describe('Kabel an jeder Verbindung', () => {
  it('summiert den Spannungsfall von der Einspeisung bis zum Verbraucher', () => {
    const dist = project.distributors[0];
    dist.cable = { cableTypeId: 'cbl_35', lengthM: 50 };
    box.cable = { cableTypeId: 'cbl_25', lengthM: 20 };
    box.outlets[1].cable = { cableTypeId: 'cbl_3g15', lengthM: 10 };
    load(box.outlets[1], 2);
    const ia = 2000 / 230;
    const volts = (l: number, a: number) => (2 * l * ia) / (56 * a);
    const or = boxResult().outlets.get(box.outlets[1].id)!;
    expect(or.totalDropPct).toBeCloseTo(((volts(50, 35) + volts(20, 2.5) + volts(10, 1.5)) / 230) * 100, 6);
  });

  it('reicht den Spannungsfall durch Unterverteiler, einphasig nur von der eigenen Phase', () => {
    const main = project.distributors[0];
    main.plugboxes = [];
    main.cable = { cableTypeId: 'cbl_25', lengthM: 30 };
    const l1 = makeDirectOutlet('schuko', 1, 0);
    const l2 = makeDirectOutlet('schuko', 2, 1);
    load(l1, 3);
    const sub = makeDistributor('Vt2');
    sub.cable = { cableTypeId: 'cbl_3g25', lengthM: 10 };
    const subOut = makeDirectOutlet('schuko', 1, 0); // im Unterverteiler L1, tatsächlich auf L2
    load(subOut, 1);
    sub.outlets = [subOut];
    l2.child = sub;
    main.outlets = [l1, l2];
    const r = calcProject(project).distributors;
    const busL2 = r.get(main.id)!.busDropPct!.L2;
    const own = r.get(sub.id)!.cable!.maxDropPct;
    expect(busL2).toBeLessThan(r.get(main.id)!.busDropPct!.L1);
    expect(r.get(sub.id)!.direct.get(subOut.id)!.totalDropPct).toBeCloseTo(busL2 + own, 9);
  });

  it('meldet den Grenzwert nur an der ersten Stelle, an der er reißt', () => {
    project.distributors[0].cable = { cableTypeId: 'cbl_25', lengthM: 200 };
    box.cable = { cableTypeId: 'cbl_25', lengthM: 50 };
    load(box.outlets[0], 2);
    const drops = calcProject(project).issues.filter((i) => i.code === 'cable-drop');
    expect(drops.map((i) => i.scope)).toEqual(['Avo1']);
  });

  it('meldet einen gelöschten Kabeltyp statt still nichts zu rechnen', () => {
    box.cable = { cableTypeId: 'weg', lengthM: 10 };
    expect(codes()).toContain('cable-missing-type');
  });
});

describe('Lastkabel', () => {
  beforeEach(() => {
    box.cable = { cableTypeId: 'cbl_lk18', lengthM: 50 };
  });

  it('rechnet je Kreis: gleiche Phase auf zwei Kreisen verdoppelt den Spannungsfall nicht', () => {
    load(box.outlets[0], 2);
    const single = boxResult().outlets.get(box.outlets[0].id)!.totalDropPct!;
    expect(single).toBeCloseTo(((2 * 50 * (2000 / 230)) / (56 * 2.5) / 230) * 100, 6);
    load(box.outlets[3], 2); // ebenfalls L1
    expect(boxResult().outlets.get(box.outlets[0].id)!.totalDropPct).toBeCloseTo(single, 9);
  });

  it('mindert die Belastbarkeit nach Zahl der belasteten Kreise', () => {
    expect([1, 2, 3, 4, 5, 6, 12].map(groupingFactor)).toEqual([1, 0.75, 0.65, 0.55, 0.55, 0.5, 0.4]);
    load(box.outlets[0], 3); // 13,7 A
    expect(codes()).not.toContain('cable-ampacity');
    for (const o of box.outlets) load(o, 3);
    expect(boxResult().cable!.ratedAmps).toBeCloseTo(10.5, 6);
    expect(codes()).toContain('cable-ampacity');
  });

  it('meldet mehr Abgänge als Kreise', () => {
    box.outlets.push({ ...box.outlets[0], id: 'x', index: 7, loads: [] });
    expect(codes()).toContain('cable-circuits');
  });

  it('braucht keine Vorsicherung, prüft aber die Abgangssicherung', () => {
    expect(codes()).not.toContain('cable-unprotected');
    box.outlets[0].breakerAmps = 32;
    expect(codes()).toContain('cable-protection');
  });
});

describe('Weitere Prüfungen', () => {
  it('Sicherung muss zum Kabel passen', () => {
    box.cable = { cableTypeId: 'cbl_25', lengthM: 10 };
    expect(codes()).toContain('cable-unprotected');
    box.feedAmps = 16;
    expect(codes().filter((c) => c.startsWith('cable'))).toEqual([]);
    box.feedAmps = 32;
    expect(codes()).toContain('cable-protection');
    box.cable = undefined;
    project.distributors[0].cable = { cableTypeId: 'cbl_16', lengthM: 10 }; // 63 A an 125 A
    expect(codes()).toContain('cable-protection');
  });

  it('Neutralleiter: hebt sich symmetrisch auf, Oberschwingungen addieren sich', () => {
    expect(neutralCurrent({ L1: 10, L2: 10, L3: 10 }, 0)).toBeCloseTo(0, 9);
    expect(neutralCurrent({ L1: 10, L2: 0, L3: 0 }, 0)).toBeCloseTo(10, 9);
    expect(neutralCurrent({ L1: 10, L2: 10, L3: 0 }, 0)).toBeCloseTo(10, 9);
    expect(neutralCurrent({ L1: 100, L2: 100, L3: 100 }, 40)).toBeCloseTo(120, 9);
  });

  it('meldet einen überlasteten Neutralleiter auch bei zulässigen Phasen', () => {
    project.thirdHarmonicPct = 50;
    project.distributors[0].maxAmpsPerPhase = 16;
    for (const i of [0, 1, 2]) load(box.outlets[i], 3);
    expect(codes()).toContain('dist-neutral');
    expect(codes()).not.toContain('dist-phase');
  });

  it('Vorwarnung ab 80 %, Fehler ab 100 %', () => {
    box.outlets[0].maxWatt = 0;
    load(box.outlets[0], 2); // 57 %
    expect(codes()).not.toContain('outlet-high');
    load(box.outlets[0], 3); // 86 %
    expect(codes()).toContain('outlet-high');
    load(box.outlets[0], 4);
    expect(codes()).toContain('outlet-breaker');
    expect(codes()).not.toContain('outlet-high');
  });
});
