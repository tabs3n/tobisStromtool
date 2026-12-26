import type { Distributor, Project } from '../types';

type Json = unknown;
type Obj = Record<string, Json>;

const isObj = (v: Json): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Tiefer Vergleich; `undefined` und fehlende Felder gelten als gleich (JSON kennt kein undefined). */
export function same(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (isObj(a) && isObj(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same(a[k], b[k]));
  }
  return false;
}

/** Schlüssel eines Listeneintrags: Verteiler, Abgänge … haben `id`, Bestückungen `fixtureId`. */
const keyOf = (v: Json): string | undefined => {
  if (!isObj(v)) return undefined;
  const k = v.id ?? v.fixtureId;
  return typeof k === 'string' ? k : undefined;
};

const isKeyed = (v: Json): v is Obj[] => Array.isArray(v) && v.every((x) => keyOf(x) !== undefined);

/**
 * Drei-Wege-Abgleich: übernimmt, was sich gegenüber `base` auf einer der beiden Seiten geändert hat.
 * Wurde dieselbe Stelle auf beiden Seiten geändert, gilt `local`. Einträge, die eine Seite löscht und
 * die andere bearbeitet, bleiben erhalten – lieber einmal zu viel löschen müssen als Arbeit verlieren.
 */
export function merge3(base: Json, local: Json, remote: Json): Json {
  if (same(local, remote) || same(remote, base)) return local;
  if (same(local, base)) return remote;

  if (isKeyed(local) && isKeyed(remote)) return mergeLists(isKeyed(base) ? base : [], local, remote);

  if (isObj(local) && isObj(remote) && keyOf(local) === keyOf(remote)) {
    const b = isObj(base) ? base : {};
    const out: Obj = {};
    for (const k of new Set([...Object.keys(remote), ...Object.keys(local)])) {
      const v = merge3(b[k], local[k], remote[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  // Unterverteiler hier gelöscht, dort bearbeitet → behalten.
  if (local === undefined && keyOf(remote) !== undefined) return remote;
  return local;
}

function mergeLists(base: Obj[], local: Obj[], remote: Obj[]): Obj[] {
  const index = (list: Obj[]) => new Map(list.map((v) => [keyOf(v)!, v]));
  const [b, l, r] = [index(base), index(local), index(remote)];

  const merged = new Map<string, Obj>();
  for (const k of new Set([...l.keys(), ...r.keys()])) {
    const [bv, lv, rv] = [b.get(k), l.get(k), r.get(k)];
    if (lv && rv) merged.set(k, merge3(bv, lv, rv) as Obj);
    else {
      const only = (lv ?? rv)!;
      // Auf der anderen Seite gelöscht und hier unverändert → weg; neu oder bearbeitet → bleibt.
      if (!bv || !same(bv, only)) merged.set(k, only);
    }
  }

  // Reihenfolge: die Seite, die umsortiert hat (sonst remote). Der Rest kommt hinter seinen Vorgänger.
  const order = (list: Obj[]) => list.map((v) => keyOf(v)!);
  const common = (list: Obj[]) => order(list).filter((k) => b.has(k) && l.has(k) && r.has(k));
  const [lead, other] = same(common(local), common(base)) ? [remote, local] : [local, remote];
  const keys = order(lead).filter((k) => merged.has(k));
  const otherKeys = order(other);
  otherKeys.forEach((k, i) => {
    if (!merged.has(k) || keys.includes(k)) return;
    const prev = otherKeys.slice(0, i).reverse().find((p) => keys.includes(p));
    keys.splice(prev ? keys.indexOf(prev) + 1 : 0, 0, k);
  });
  return keys.map((k) => merged.get(k)!);
}

/** Führt zwei Projektstände zusammen und stellt sicher, dass das Ergebnis in sich stimmig ist. */
export function mergeProjects(base: Project, local: Project, remote: Project): Project {
  const p = structuredClone(merge3(base, local, remote)) as Project;

  // Fehlende Verbraucher/Kabel, die noch verwendet werden, zurückholen: Sonst fiele ihre Last still weg.
  const fixtures = new Set<string>();
  const cables = new Set<string>();
  const walk = (d: Distributor) => {
    if (d.cable) cables.add(d.cable.cableTypeId);
    d.outlets.forEach((o, i) => (o.index = i + 1));
    for (const b of d.plugboxes) {
      if (b.cable) cables.add(b.cable.cableTypeId);
      b.outlets.forEach((o, i) => (o.index = i + 1));
    }
    for (const o of [...d.outlets, ...d.plugboxes.flatMap((b) => b.outlets)]) {
      if (o.cable) cables.add(o.cable.cableTypeId);
      for (const x of o.loads) fixtures.add(x.fixtureId);
      if (o.child) walk(o.child);
    }
  };
  p.distributors.forEach(walk);
  const restore = <T extends { id: string }>(list: T[], used: Set<string>, pools: T[][]) => {
    for (const id of used) {
      if (list.some((x) => x.id === id)) continue;
      const found = pools.flat().find((x) => x.id === id);
      if (found) list.push(structuredClone(found));
    }
  };
  restore(p.fixtures, fixtures, [local.fixtures, remote.fixtures, base.fixtures]);
  restore(p.cableTypes, cables, [local.cableTypes, remote.cableTypes, base.cableTypes]);
  return p;
}
