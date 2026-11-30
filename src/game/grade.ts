/**
 * Die Grade der Nächte: Wer eine Nachtart geschafft hat, darf sie beim nächsten Mal einen Grad höher wählen. Man beginnt jede Nachtart
 * bei Grad 0; schafft man sie (die Sonne geht auf), steht Grad 1 zur Wahl, schafft man den, Grad 2 und so fort. Gewählt werden darf
 * höchstens der geschaffte Grad plus 1, niedrigere Grade bleiben jederzeit offen. Jede Nachtart zählt für sich, und jede Klasse schaltet ihre
 * Grade selbst frei: Was der Kämpfer geschafft hat, öffnet der Magierin nichts. Was ein Grad an der Nacht ändert, steht in `nights.ts` (`rulesAt`)
 * und in `CONFIG.grade`.
 *
 * Neben dem Zähler der Nachtart gibt es den **Expertenmodus**: Er steht für eine Klasse und eine Nachtart offen, sobald sie die Nachtart im Grundmodus
 * geschafft hat (`CONFIG.grade.expertFrom`), und hat einen eigenen Zähler mit denselben Regeln. Der Grad wirkt dort wie sonst; dazu geben die Bosse ihre
 * Auren weiter (siehe `auren.ts`, `Game.passAuras`). Ein Sieg im Expertenmodus zählt nur dort.
 *
 * Gespeichert wird im Spielstand (`core/savegame.ts`, Felder `grades` und `expert`); darum nehmen Sicherungsdatei, Laden und "Neues Spiel" die Grade mit.
 * Die Klasse folgt dem Muster der Geldbörse (`boerse.ts`): Sie liest vor jeder Änderung den gespeicherten Stand neu, damit zwei offene
 * Tabs einander nichts überschreiben, und schreibt nichts, solange `persist` aus ist (der Messlauf).
 */

import { CONFIG } from '../config';
import { gradedNights, loadSavegame, writeSavegame, type Savegame } from '../core/savegame';

/** Was ein Grad an den Gegnern ändert, für die Karte: „Gegner: Leben +10 %, Schaden +5 %“; Grad 0 ändert nichts. */
export function describeGrade(grade: number): string {
  if (grade <= 0) return 'Grundgrad: ohne Zuschlag';
  // Auf eine Nachkommastelle gerundet, mit Komma (der Schaden wächst um 2,5 % je Grad).
  const percent = (perGrade: number): string => String(Math.round(grade * perGrade * 1000) / 10).replace('.', ',');
  // Geschützte Leerzeichen: Auf der schmalen Karte soll die Zeile nur hinter dem Komma brechen.
  return `Gegner: Leben\u00a0+${percent(CONFIG.grade.enemyHp)}\u00a0%, Schaden\u00a0+${percent(CONFIG.grade.enemyDamage)}\u00a0%`;
}

/** Was der Expertenmodus an der Nacht ändert, für die Karte. */
export const EXPERT_TEXT = 'Die Auren der Bosse gehen von Boss zu Boss: Ein gefallener Boss vererbt seine Aura an den nächsten.';

export class Grade {
  /** Der Messlauf spielt Nächte im Zeitraffer und schaltet das Speichern ab, damit seine Proben die echten Grade nicht verändern. */
  persist = true;
  private save: Savegame = loadSavegame();

  /** Liest den Spielstand neu, etwa nachdem eine Datei ihn ersetzt hat. */
  reload(): void {
    this.save = loadSavegame();
  }

  /** Der Zähler des Modus: der des Grundmodus oder der des Expertenmodus. */
  private table(expert: boolean): Record<string, Record<string, number>> {
    return expert ? this.save.expert : this.save.grades;
  }

  /** Der höchste Grad, den die Klasse in dieser Nachtart geschafft hat; -1, wenn noch keiner. */
  cleared(classId: string, night: string, expert = false): number {
    return this.table(expert)[classId]?.[night] ?? -1;
  }

  /** Der höchste Grad, den die Klasse wählen darf: der geschaffte plus 1, höchstens `CONFIG.grade.max`. */
  highest(classId: string, night: string, expert = false): number {
    return Math.min(CONFIG.grade.max, this.cleared(classId, night, expert) + 1);
  }

  /** Steht der Expertenmodus der Nachtart für die Klasse offen? Ja, sobald sie die Nachtart im Grundmodus bis `CONFIG.grade.expertFrom` geschafft hat. */
  expertOpen(classId: string, night: string): boolean {
    return this.cleared(classId, night) >= CONFIG.grade.expertFrom;
  }

  /** Gibt es irgendeine Klasse mit einem geschafften Grad, im Grundmodus oder als Experte? */
  hasAny(): boolean {
    this.refresh();
    return gradedNights(this.save).size > 0;
  }

  /** In wie vielen Nachtarten hat irgendeine Klasse einen Grad geschafft? */
  nightsCleared(): number {
    this.refresh();
    return gradedNights(this.save).size;
  }

  /**
   * Hält fest, dass die Klasse die Nachtart in diesem Grad geschafft hat, im Grundmodus oder (`expert`) als Experte. Ein Grad, der nicht über dem bisher
   * geschafften liegt, ändert nichts. Gibt `true` zurück, wenn dadurch ein höherer Grad zur Wahl steht.
   */
  record(classId: string, night: string, grade: number, expert = false): boolean {
    this.refresh();
    const reached = Math.min(CONFIG.grade.max, Math.max(0, Math.floor(grade)));
    if (reached <= this.cleared(classId, night, expert)) return false;
    const before = this.highest(classId, night, expert);
    const table = this.table(expert);
    (table[classId] ?? (table[classId] = {}))[night] = reached;
    this.persistNow();
    return this.highest(classId, night, expert) > before;
  }

  /**
   * Liest den gespeicherten Stand neu, außer der Messlauf spielt (`persist` aus). Das Spiel ruft es auf, bevor es die Grade anzeigt,
   * und `record` tut es vor jeder Änderung (siehe `Boerse.refresh`).
   */
  refresh(): void {
    if (this.persist) this.reload();
  }

  private persistNow(): void {
    if (this.persist) writeSavegame(this.save);
  }
}
