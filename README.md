# Stromtool

Planungstool für Stromverteilung mit Lastkabeln: Verteiler → Plugboxen → Abgänge → Verbraucher,
mit Auslastung je Abgang, Phasenbilanz L1/L2/L3, optionalem Spannungsfall und PDF-Export.

## Starten

```bash
npm install
```

```bash
npm run dev
```

Läuft dann auf <http://localhost:5180>.

```bash
npm test
```

prüft Rechenkern, Verteiler-Logik und Vorlagen.

## Aufbau

| Ebene | Bedeutung |
| --- | --- |
| **Verteiler** | z. B. `Avo1`, Modell frei benennbar. Zuleitung aus der Liste (CEE 16/32/63/125 A, Powerlock 200/400 A) oder eigener Wert; Absicherung je Netzphase und Watt-Budget bleiben einzeln editierbar. |
| **Plugbox** | z. B. `FS1`. Anzahl der Abgänge frei einstellbar (1–48, Standard 6) – ein 16-A-Verteiler bekommt so einfach 3. Optional eine Zuleitung für den Spannungsfall. |
| **Abgang** | heißt automatisch `FS1_1` … `FS1_6`, hat Netzphase (L1/L2/L3), Absicherung (16 A) und ein eigenes Ziel-Maximum (2 kW). |
| **Verbraucher** | Bibliothek mit Name, Watt/Stück, Farbe und optional eigenem cos φ. |

### Verteiler mit eigenen Ausgängen, Unterverteiler, Vorlagen

Nicht jeder Verteiler hat Plugboxen. Ein Verteiler kann zusätzlich oder stattdessen **direkte Ausgänge**
haben (**+ Ausgang**): Schuko 16 A, CEE 16/32 A (1~ oder 3~), CEE 63/125 A, Powerlock. Jeder Ausgang hat
Absicherung, Ziel-Maximum und ggf. Bestückung wie ein Plugbox-Abgang.

- **Drehstrom-Ausgänge (3~)**: die Last verteilt sich gleichmäßig auf L1/L2/L3, die Absicherung gilt je
  Phase (angezeigt als „A/Ph“). 1-phasige Ausgänge haben eine wählbare Netzphase.
- **Unterverteiler**: an einen direkten Ausgang lässt sich per **↳ Vt** ein weiterer Verteiler anschließen
  (beliebig tief, z. B. 125 A → 63 A → 32 A mit Schuko). Dessen Last zählt auf den Abgang des
  Elternverteilers (nicht doppelt); Zuleitung und Budget des Unterverteilers kommen aus der
  Absicherung dieses Ausgangs und folgen ihr, solange sie nicht von Hand geändert wurden. Überlastet ein Unterverteiler seinen Ausgang, meldet das der Abgang.
- **Vorlagen**: **+ Verteiler ▾** legt Verteiler aus Vorlagen an (Plugbox-Verteiler, 125/63/32/16 A, leer).
  Mit ☆ am Verteiler speicherst du die aktuelle Ausgangs-Zusammenstellung samt Plugboxen, Absicherungen und Phasen als eigene Vorlage; sie liegt
  im Projekt und ist damit auch für alle Bearbeiter eines Online-Projekts da.

Abgänge bekommen ihre Netzphase automatisch nach dem Muster 1&4 → L1, 2&5 → L2, 3&6 → L3;
sie lässt sich pro Abgang überschreiben (Klick auf das Phasen-Badge).

## Ansichten

- **Plan** – grafische Übersicht: Verteilerkopf mit Budget, Phasenbalken und Schieflast, darunter
  die Plugboxen als Karten mit Auslastungsbalken je Abgang. Klick auf einen Abgang öffnet den
  Bestückungsdialog.
- **Tabelle** – die Excel-Matrix: Zeilen = Abgänge, Spalten = Verbrauchertypen mit farbigem Kopf.
  Stückzahlen direkt eintippen, `Max W` und Phase inline änderbar.
- **Verbraucher** / **Kabel** – Bibliotheken.
- **Einstellungen** – Spannung, cos φ, κ, Grenzwert Spannungsfall, Vorgaben für neue Plugboxen.

## Rechenwege

- Strom: `I = P / (U · cos φ)`, cos φ projektweit (Standard 0,95) oder je Verbrauchertyp.
- Spannungsfall wird aus Wirkstrom `Ia = P / U` und Blindstrom `Ib = √(I² − Ia²)` je Phase gerechnet, mit
  `R = L / (κ · A)`, bezogen auf `U` (L–N):
  - Drehstrom (≥ 4 Adern): Außenleiter plus Rückstrom im Neutralleiter,
    `ΔU = R · (2·Ia_p − (Ia_q + Ia_r)/2 + √3/2 · |Ib_q − Ib_r|)` für jede Phase, die ungünstigste zählt.
    Symmetrisch belastet ist das `R · Ia`, bei nur einer belasteten Phase das Doppelte.
  - Einzeladern (Powerlock, „1 Ader“) gelten als Satz und rechnen wie Drehstrom.
  - Wechselstrom (2 oder 3 Adern): `ΔU = 2 · R · ΣIa` – die ganze Box liegt auf einer Phase.
  - Nicht enthalten: Leitungsinduktivität und Oberschwingungen im Neutralleiter.
- κ = 56 m/(Ω·mm²) für Kupfer bei 20 °C; betriebswarm ist 48 der konservativere Wert
  (in den Einstellungen änderbar).

Warnungen und Fehler sitzen als Pille unten rechts und klappen als Overlay auf – bewusst außerhalb
des Layoutflusses, damit beim Tippen nichts verspringt. Geprüft werden: überschrittene Absicherung,
überschrittenes Ziel-Maximum, Verteilerbudget, Phasenabsicherung, Schieflast > 25 %, Spannungsfall
über Grenzwert und Kabel über Strombelastbarkeit.

## Speichern

Das Projekt liegt automatisch im `localStorage` des Browsers. **Speichern** legt eine
`*.stromtool.json` ab, **Öffnen** lädt sie wieder – das ist der Weg für Backups und zum Weitergeben.

## Online-Projekte (Projekt-Browser & gemeinsam bearbeiten)

**Projekte** öffnet den Projekt-Browser: alle online gespeicherten Projekte mit Name, Location, Datum
und letzter Änderung – öffnen, löschen oder das aktuelle Projekt online speichern. **Online teilen**
kopiert zusätzlich den Link (`…/#p=<uuid>`) des geöffneten Projekts. Wer ein Projekt geöffnet hat,
bearbeitet es live mit den anderen: Änderungen gehen per Broadcast-Kanal sofort an alle, zusätzlich
wird der Stand (entprellt) in der Datenbank gespeichert. **Offline** trennt die Verbindung und behält
eine lokale Kopie.

Zugang: ein gemeinsames **Team-Passwort**, das beim ersten Mal abgefragt und nur im Browser gemerkt
wird. Ohne Passwort liefert die Datenbank nichts – auch nicht über einen Link.

Einrichtung (einmalig):

1. Auf <https://supabase.com> ein Projekt anlegen.
2. [supabase/schema.sql](supabase/schema.sql) im SQL-Editor ausführen.
3. Team-Passwort setzen (eigene Abfrage im SQL-Editor): `select public.set_team_password('dein-passwort');`
4. `.env.example` nach `.env.local` kopieren und URL + Publishable/anon key (Project Settings → API) eintragen.
5. `npm run dev` neu starten. Beim Deployen dieselben zwei Variablen als Build-Env setzen.

Hinweise: Die Tabellen sind per RLS gesperrt, Zugriff nur über Funktionen, die das Passwort prüfen
(gespeichert als bcrypt-Hash). Es gibt kein Rate-Limit – ein starkes Passwort wählen. Abgeglichen wird
immer das ganze Projekt (letzter Schreiber gewinnt); gleichzeitiges Bearbeiten *derselben* Stelle
überschreibt sich also.

## PDF

**PDF-Export** erzeugt einen Verteilerplan im Querformat:

- Kopf mit Projektdaten und fünf Kennzahlen (Gesamtleistung, Verbraucher, Verteiler, Plugboxen,
  belegte Abgänge), darunter eine Farblegende der eingesetzten Verbraucher mit Stückzahl.
- Je Verteiler ein Kennzahlenblock mit gezeichneten Balken für Budget und L1/L2/L3 – jeweils mit
  Ampere, Prozent und Ampelfarbe – plus Schieflast und Auslastungs-Pille in der Kopfzeile.
- Je Verteiler die Abgangsmatrix mit farbigen Verbraucherspalten, Zuleitung und Spannungsfall je
  Plugbox und einem Auslastungsbalken pro Abgang (Markierung = eigenes Ziel-Maximum).
- Stückliste mit Leistungsanteil und die Hinweisliste.

Das selbst gesetzte Ziel-Maximum je Abgang ist eine reine Planungshilfe und erscheint deshalb
**nicht** im Report – dort stehen nur echte Grenzwertverletzungen (Absicherung, Budget,
Phasenabsicherung, Schieflast, Spannungsfall, Kabelbelastbarkeit). In der App wird es weiter
angezeigt.

### Erweiterung: Labels

`await exportPlanPdf(project, save)` in [src/lib/pdf.ts](src/lib/pdf.ts) gibt das jsPDF-Dokument zurück.
Ein Label-Export (Beschriftung für Plugboxen und Abgänge) lässt sich daneben als zweite Funktion
im selben Modul aufsetzen – Namen, Phase, Bestückung und Leistung je Abgang liefert
`calcProject()` aus [src/lib/calc.ts](src/lib/calc.ts) bereits fertig.

## Projektstruktur

```
src/
  types.ts              Datenmodell
  store.ts              Zustand-Store (zustand + immer, localStorage-Persistenz)
  lib/calc.ts           Leistung, Strom, Phasenbilanz, Spannungsfall, Hinweise
  lib/defaults.ts       Startprojekt, Verbraucher- und Kabelbibliothek, Verteiler-Vorlagen
  lib/pdf.ts            PDF-Export
  lib/pdfFonts.ts       Eingebettete PDF-Schrift (Liberation Sans, SIL OFL)
  lib/projectFile.ts    Speichern / Öffnen der Projektdatei
  components/           Oberfläche
  **/*.test.ts          Tests (Vitest)
```
