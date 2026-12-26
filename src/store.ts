import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';
import type { CableType, Distributor, FixtureType, Outlet, PlugBox, Project } from './types';
import {
  allTemplates,
  budgetFromAmps,
  BUILTIN_TEMPLATES,
  createEmptyProject,
  makeDirectOutlet,
  makeDistributorFromTemplate,
  makeOutlet,
  makePlugBox,
  nextDistributorName,
  nextPlugBoxName,
  templateFromDistributor,
} from './lib/defaults';
import { findDistributor, flattenDistributors, ownOutlets } from './lib/tree';
import { balanceDistributor, type BalanceMode } from './lib/balance';
import { clearHistory, record, takeRedo, takeUndo } from './lib/history';
import { normalizeProject } from './lib/projectFile';
import { uid } from './lib/uid';
import type { SyncBase, SyncStatus } from './lib/cloudSync';

/** boxId für direkte Verteilerausgänge (statt einer Plugbox-ID). */
export const DIRECT = '';

interface Locate {
  dist?: Distributor;
  box?: PlugBox;
  outlet?: Outlet;
}

function locate(project: Project, distId: string, boxId?: string, outletId?: string): Locate {
  const dist = findDistributor(project, distId);
  const box = boxId ? dist?.plugboxes.find((b) => b.id === boxId) : undefined;
  const pool = boxId === DIRECT ? dist?.outlets : box?.outlets;
  const outlet = outletId ? pool?.find((o) => o.id === outletId) : undefined;
  return { dist, box, outlet };
}

/** Auswahl zurücksetzen, wenn ihr Verteiler oder Abgang nicht mehr existiert. */
function pruneSelection(s: { project: Project; selectedOutlet: StoreState['selectedOutlet'] }) {
  const sel = s.selectedOutlet;
  if (sel && !locate(s.project, sel.distId, sel.boxId, sel.outletId).outlet) s.selectedOutlet = null;
}

export interface StoreState {
  project: Project;
  selectedOutlet: { distId: string; boxId: string; outletId: string } | null;
  /** ID des online geteilten Projekts (aus dem URL-Hash), sonst null. */
  cloudId: string | null;
  cloudStatus: 'idle' | SyncStatus;
  /** Letzter abgeglichener Online-Stand; wird mit dem Projekt gespeichert, damit Offline-Änderungen ein Neuladen überstehen. */
  cloudBase: (SyncBase & { id: string }) | null;
  cloudError: string | null;
  /** Erhöht sich, um das Laden des Online-Projekts erneut anzustoßen (z. B. nach Passworteingabe). */
  cloudNonce: number;
  browserOpen: boolean;
  /** Kurze Rückmeldung am unteren Rand. */
  notice: string | null;

  retryCloud: () => void;
  setBrowserOpen: (open: boolean) => void;
  setCloud: (id: string | null) => void;
  setCloudStatus: (status: StoreState['cloudStatus'], error?: string) => void;
  /** Abgeglichenen Online-Stand merken und ggf. das zusammengeführte Projekt übernehmen (Auswahl bleibt erhalten). */
  commitCloud: (base: SyncBase & { id: string }, project?: Project) => void;

  replaceProject: (p: Project) => void;
  newProject: () => void;
  patchProject: (patch: Partial<Project>) => void;
  /** Setzt das Ziel-Maximum (W) bei allen bestehenden Abgängen. */
  setAllOutletMaxWatt: (maxWatt: number) => void;

  addDistributor: (templateId?: string) => void;
  updateDistributor: (id: string, patch: Partial<Distributor>) => void;
  removeDistributor: (id: string) => void;
  moveDistributor: (id: string, dir: -1 | 1) => void;

  addDirectOutlet: (distId: string, connectorId: string) => void;
  /** Hängt einen Unterverteiler (aus Vorlage) an einen direkten Ausgang. */
  attachChild: (distId: string, outletId: string, templateId: string) => void;
  saveTemplate: (distId: string, name: string) => void;
  removeTemplate: (id: string) => void;

  addPlugBox: (distId: string) => void;
  updatePlugBox: (distId: string, boxId: string, patch: Partial<PlugBox>) => void;
  removePlugBox: (distId: string, boxId: string) => void;
  duplicatePlugBox: (distId: string, boxId: string) => void;
  movePlugBox: (distId: string, boxId: string, dir: -1 | 1) => void;
  removeOutlet: (distId: string, boxId: string, outletId: string) => void;
  setOutletCount: (distId: string, boxId: string, count: number) => void;

  updateOutlet: (distId: string, boxId: string, outletId: string, patch: Partial<Outlet>) => void;
  setQty: (distId: string, boxId: string, outletId: string, fixtureId: string, qty: number) => void;
  bumpQty: (distId: string, boxId: string, outletId: string, fixtureId: string, delta: number) => void;
  clearOutlet: (distId: string, boxId: string, outletId: string) => void;

  addFixture: () => void;
  updateFixture: (id: string, patch: Partial<FixtureType>) => void;
  removeFixture: (id: string) => void;
  moveFixture: (id: string, dir: -1 | 1) => void;

  addCableType: () => void;
  updateCableType: (id: string, patch: Partial<CableType>) => void;
  removeCableType: (id: string) => void;

  selectOutlet: (sel: StoreState['selectedOutlet']) => void;

  undo: () => void;
  redo: () => void;
  /** Verteilt die Last eines Verteilers möglichst gleichmäßig auf L1/L2/L3. */
  balancePhases: (distId: string, mode: BalanceMode) => void;
  setNotice: (text: string | null) => void;
}

function moveInArray<T>(arr: T[], index: number, dir: -1 | 1) {
  const target = index + dir;
  if (index < 0 || target < 0 || target >= arr.length) return;
  const [item] = arr.splice(index, 1);
  arr.splice(target, 0, item);
}

/** Woher eine Projektänderung kommt; nur eigene Bearbeitungen landen im Verlauf. */
let origin: 'edit' | 'other' = 'edit';
function untracked(fn: () => void) {
  origin = 'other';
  try {
    fn();
  } finally {
    origin = 'edit';
  }
}

/** Stelle, an der gerade getippt wird; fasst Tastendrücke im Verlauf zu einem Schritt zusammen. */
let place: string | null = null;
function typingAt(parts: string[], patch: object, fn: () => void) {
  place = [...parts, ...Object.keys(patch)].join('|');
  try {
    fn();
  } finally {
    place = null;
  }
}

export const useStore = create<StoreState>()(
  persist(
    immer((set, get) => ({
      project: createEmptyProject(),
      selectedOutlet: null,
      cloudId: null,
      cloudStatus: 'idle',
      cloudError: null,
      cloudBase: null,
      cloudNonce: 0,
      browserOpen: false,
      notice: null,

      retryCloud: () =>
        set((s) => {
          s.cloudNonce += 1;
        }),

      setBrowserOpen: (open) =>
        set((s) => {
          s.browserOpen = open;
        }),

      setCloud: (id) =>
        set((s) => {
          // Der gemerkte Stand gilt nur für genau dieses Online-Projekt.
          if (s.cloudBase?.id !== id) s.cloudBase = null;
          if (s.cloudId === id) return;
          s.cloudId = id;
          s.cloudStatus = 'idle';
          s.cloudError = null;
        }),

      setCloudStatus: (status, error) =>
        set((s) => {
          s.cloudStatus = status;
          s.cloudError = error ?? null;
        }),

      commitCloud: (base, project) =>
        untracked(() => {
          // Ein anderes Projekt wird geöffnet – der Verlauf des alten passt nicht dazu.
          if (!get().cloudBase && project && project !== get().project) clearHistory();
          set((s) => {
            s.cloudBase = base;
            if (!project) return;
            s.project = project;
            pruneSelection(s);
          });
        }),

      replaceProject: (p) =>
        untracked(() => {
          clearHistory();
          set((s) => {
            s.project = p;
            s.selectedOutlet = null;
          });
        }),

      newProject: () => get().replaceProject(createEmptyProject()),

      patchProject: (patch) =>
        typingAt(['project'], patch, () =>
          set((s) => {
            Object.assign(s.project, patch);
          }),
        ),

      setAllOutletMaxWatt: (maxWatt) =>
        set((s) => {
          for (const { dist } of flattenDistributors(s.project))
            for (const b of dist.plugboxes) for (const o of b.outlets) o.maxWatt = maxWatt;
        }),

      addDistributor: (templateId = 'tpl_plugbox') =>
        set((s) => {
          const tpl = allTemplates(s.project).find((x) => x.id === templateId) ?? BUILTIN_TEMPLATES[0];
          const name = nextDistributorName(s.project, tpl.id === 'tpl_plugbox' ? 'Avo' : 'Vt');
          s.project.distributors.push(makeDistributorFromTemplate(tpl, name, s.project));
        }),

      addDirectOutlet: (distId, connectorId) =>
        set((s) => {
          const { dist } = locate(s.project, distId);
          if (!dist) return;
          const singles = dist.outlets.filter((o) => !o.threePhase).length;
          dist.outlets.push(makeDirectOutlet(connectorId, dist.outlets.length + 1, singles));
        }),

      attachChild: (distId, outletId, templateId) =>
        set((s) => {
          const { outlet } = locate(s.project, distId, DIRECT, outletId);
          if (!outlet || outlet.child) return;
          const tpl = allTemplates(s.project).find((x) => x.id === templateId) ?? BUILTIN_TEMPLATES[0];
          const name = nextDistributorName(s.project, 'Vt');
          outlet.child = makeDistributorFromTemplate(tpl, name, s.project, {
            amps: outlet.breakerAmps,
            threePhase: !!outlet.threePhase,
          });
          // Die Leitung am Abgang ist jetzt die Zuleitung des Unterverteilers.
          outlet.child.cable = outlet.cable;
          outlet.cable = undefined;
          outlet.loads = [];
        }),

      saveTemplate: (distId, name) =>
        set((s) => {
          const { dist } = locate(s.project, distId);
          if (!dist) return;
          (s.project.templates ??= []).push(templateFromDistributor(dist, name));
        }),

      removeTemplate: (id) =>
        set((s) => {
          s.project.templates = (s.project.templates ?? []).filter((x) => x.id !== id);
        }),

      updateDistributor: (id, patch) =>
        typingAt(['dist', id], patch, () =>
          set((s) => {
            const d = findDistributor(s.project, id);
            if (d) Object.assign(d, patch);
          }),
        ),

      removeDistributor: (id) =>
        set((s) => {
          const top = s.project.distributors.findIndex((d) => d.id === id);
          if (top >= 0) s.project.distributors.splice(top, 1);
          else {
            const node = flattenDistributors(s.project).find((n) => n.dist.id === id);
            if (node?.parentOutlet) node.parentOutlet.child = undefined;
          }
          pruneSelection(s);
        }),

      moveDistributor: (id, dir) =>
        set((s) => {
          moveInArray(
            s.project.distributors,
            s.project.distributors.findIndex((d) => d.id === id),
            dir,
          );
        }),

      addPlugBox: (distId) =>
        set((s) => {
          const { dist } = locate(s.project, distId);
          if (dist) dist.plugboxes.push(makePlugBox(nextPlugBoxName(s.project), s.project));
        }),

      updatePlugBox: (distId, boxId, patch) =>
        typingAt(['box', boxId], patch, () =>
          set((s) => {
            const { box } = locate(s.project, distId, boxId);
            if (box) Object.assign(box, patch);
          }),
        ),

      removePlugBox: (distId, boxId) =>
        set((s) => {
          const { dist } = locate(s.project, distId);
          if (dist) dist.plugboxes = dist.plugboxes.filter((b) => b.id !== boxId);
          if (s.selectedOutlet?.boxId === boxId) s.selectedOutlet = null;
        }),

      duplicatePlugBox: (distId, boxId) =>
        set((s) => {
          const { dist, box } = locate(s.project, distId, boxId);
          if (!dist || !box) return;
          const copy: PlugBox = {
            ...JSON.parse(JSON.stringify(box)),
            id: uid('box'),
            name: nextPlugBoxName(s.project),
          };
          copy.outlets = copy.outlets.map((o) => ({ ...o, id: uid('out') }));
          dist.plugboxes.splice(dist.plugboxes.indexOf(box) + 1, 0, copy);
        }),

      movePlugBox: (distId, boxId, dir) =>
        set((s) => {
          const { dist } = locate(s.project, distId);
          if (!dist) return;
          moveInArray(
            dist.plugboxes,
            dist.plugboxes.findIndex((b) => b.id === boxId),
            dir,
          );
        }),

      removeOutlet: (distId, boxId, outletId) =>
        set((s) => {
          const { dist, box } = locate(s.project, distId, boxId);
          const pool = boxId === DIRECT ? dist?.outlets : box?.outlets;
          if (!pool || (boxId !== DIRECT && pool.length <= 1)) return;
          const at = pool.findIndex((o) => o.id === outletId);
          if (at < 0) return;
          pool.splice(at, 1);
          // Nur neu durchnummerieren – eine bewusst gesetzte Netzphase bleibt stehen.
          pool.forEach((o, i) => {
            o.index = i + 1;
          });
          pruneSelection(s);
        }),

      setOutletCount: (distId, boxId, count) =>
        set((s) => {
          const { box } = locate(s.project, distId, boxId);
          if (!box) return;
          const target = Math.max(1, Math.min(48, Math.round(count)));
          while (box.outlets.length > target) box.outlets.pop();
          while (box.outlets.length < target) box.outlets.push(makeOutlet(box.outlets.length + 1, s.project));
          box.outlets.forEach((o, i) => {
            o.index = i + 1;
          });
          if (s.selectedOutlet?.boxId === boxId && !box.outlets.some((o) => o.id === s.selectedOutlet?.outletId)) {
            s.selectedOutlet = null;
          }
        }),

      updateOutlet: (distId, boxId, outletId, patch) =>
        typingAt(['outlet', outletId], patch, () =>
          set((s) => {
            const { outlet } = locate(s.project, distId, boxId, outletId);
            if (!outlet) return;
            const before = { amps: outlet.breakerAmps, threePhase: !!outlet.threePhase };
            Object.assign(outlet, patch);
            const { child } = outlet;
            const after = { amps: outlet.breakerAmps, threePhase: !!outlet.threePhase };
            if (!child || (before.amps === after.amps && before.threePhase === after.threePhase)) return;
            // Zuleitung des Unterverteilers folgt dem Abgang – außer sie wurde von Hand geändert.
            if (child.maxWatt === budgetFromAmps(before.amps, s.project, before.threePhase))
              child.maxWatt = budgetFromAmps(after.amps, s.project, after.threePhase);
            if (child.maxAmpsPerPhase === before.amps) child.maxAmpsPerPhase = after.amps;
          }),
        ),

      setQty: (distId, boxId, outletId, fixtureId, qty) =>
        typingAt(['qty', outletId, fixtureId], {}, () =>
          set((s) => {
            const { outlet } = locate(s.project, distId, boxId, outletId);
            if (!outlet) return;
            const clean = Math.max(0, Math.round(qty || 0));
            const existing = outlet.loads.find((l) => l.fixtureId === fixtureId);
            if (clean === 0) {
              outlet.loads = outlet.loads.filter((l) => l.fixtureId !== fixtureId);
            } else if (existing) {
              existing.qty = clean;
            } else {
              outlet.loads.push({ fixtureId, qty: clean });
            }
          }),
        ),

      /** Relativ ändern – bleibt auch bei schnellen Klicks auf +/− korrekt. */
      bumpQty: (distId, boxId, outletId, fixtureId, delta) =>
        typingAt(['qty', outletId, fixtureId], {}, () =>
          set((s) => {
            const { outlet } = locate(s.project, distId, boxId, outletId);
            if (!outlet) return;
            const existing = outlet.loads.find((l) => l.fixtureId === fixtureId);
            const next = Math.max(0, (existing?.qty ?? 0) + delta);
            if (next === 0) {
              outlet.loads = outlet.loads.filter((l) => l.fixtureId !== fixtureId);
            } else if (existing) {
              existing.qty = next;
            } else {
              outlet.loads.push({ fixtureId, qty: next });
            }
          }),
        ),

      clearOutlet: (distId, boxId, outletId) =>
        set((s) => {
          const { outlet } = locate(s.project, distId, boxId, outletId);
          if (outlet) outlet.loads = [];
        }),

      addFixture: () =>
        set((s) => {
          const palette = ['#ff2b2b', '#ffb300', '#d4e02a', '#8bd14a', '#12b04c', '#25c0ef', '#1f76d2', '#b02aa8'];
          s.project.fixtures.push({
            id: uid('fx'),
            name: 'Neuer Verbraucher',
            watt: 100,
            color: palette[s.project.fixtures.length % palette.length],
          });
        }),

      updateFixture: (id, patch) =>
        typingAt(['fixture', id], patch, () =>
          set((s) => {
            const f = s.project.fixtures.find((x) => x.id === id);
            if (f) Object.assign(f, patch);
          }),
        ),

      removeFixture: (id) =>
        set((s) => {
          s.project.fixtures = s.project.fixtures.filter((f) => f.id !== id);
          for (const { dist } of flattenDistributors(s.project))
            for (const o of [...dist.outlets, ...dist.plugboxes.flatMap((b) => b.outlets)])
              o.loads = o.loads.filter((l) => l.fixtureId !== id);
        }),

      moveFixture: (id, dir) =>
        set((s) => {
          moveInArray(
            s.project.fixtures,
            s.project.fixtures.findIndex((f) => f.id === id),
            dir,
          );
        }),

      addCableType: () =>
        set((s) => {
          s.project.cableTypes.push({
            id: uid('cbl'),
            name: 'Neuer Kabeltyp',
            crossSectionMm2: 2.5,
            cores: 5,
            maxAmps: 20,
          });
        }),

      updateCableType: (id, patch) =>
        typingAt(['cable', id], patch, () =>
          set((s) => {
            const c = s.project.cableTypes.find((x) => x.id === id);
            if (c) Object.assign(c, patch);
          }),
        ),

      removeCableType: (id) =>
        set((s) => {
          s.project.cableTypes = s.project.cableTypes.filter((c) => c.id !== id);
          for (const { dist } of flattenDistributors(s.project))
            for (const x of [dist, ...dist.plugboxes, ...ownOutlets(dist)])
              if (x.cable?.cableTypeId === id) x.cable = undefined;
        }),

      selectOutlet: (sel) =>
        set((s) => {
          s.selectedOutlet = sel;
        }),

      undo: () =>
        untracked(() => {
          const p = takeUndo(get().project);
          if (!p) return;
          set((s) => {
            s.project = p;
            s.notice = null;
            pruneSelection(s);
          });
        }),

      redo: () =>
        untracked(() => {
          const p = takeRedo(get().project);
          if (!p) return;
          set((s) => {
            s.project = p;
            s.notice = null;
            pruneSelection(s);
          });
        }),

      balancePhases: (distId, mode) => {
        const r = balanceDistributor(get().project, distId, mode);
        const pct = (n: number) => `${Math.round(n)} %`;
        const other =
          mode === 'loads' && r.after > 25 ? ' Mehr geht nur mit „Phasen neu zuordnen“ oder anderer Aufteilung.' : '';
        set((s) => {
          if (r.changed > 0) s.project = r.project;
          s.notice =
            r.changed > 0
              ? `Schieflast ${pct(r.before)} → ${pct(r.after)}, ${r.changed} Abgänge geändert.${other}`
              : `Besser geht es so nicht (Schieflast ${pct(r.before)}).${other}`;
        });
      },

      setNotice: (text) =>
        set((s) => {
          s.notice = text;
        }),
    })),
    {
      name: 'stromtool-project-v1',
      partialize: (s) => ({ project: s.project, cloudBase: s.cloudBase }) as never,
      // Ältere gespeicherte Projekte kennen direkte Ausgänge und Vorlagen noch nicht.
      merge: (persisted, current) => {
        const saved = persisted as Partial<Pick<StoreState, 'project' | 'cloudBase'>> | undefined;
        if (!saved?.project) return current;
        return { ...current, project: normalizeProject(saved.project), cloudBase: saved.cloudBase ?? null };
      },
    },
  ),
);

useStore.subscribe((s, prev) => {
  if (origin === 'edit' && s.project !== prev.project) record(prev.project, s.project, place);
});
