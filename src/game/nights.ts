/**
 * Die Nachtarten: Vor der Nacht wählt man, wie sie sein soll. Jede hat eine Regel, ein Risiko und einen Lohn; schwerere Nächte
 * zahlen besser. So wird aus dem Risiko eine Entscheidung und kein Pech.
 *
 * Namen und Anlässe stammen aus dem Wiki: Dundar-Nacht und Branjur-Nacht, wenn der rote und der blaue Mond voll am Himmel stehen (Kalender), und die
 * Dhargass-Nacht, wenn Dhargass, der dunkle Mond, aufgeht (`finsternis.md`). **Die Wirkungen sind Vorschläge, die Zahlen Startwerte** für den Messlauf
 * (`__messlauf.start({ nacht: 'rotnacht' })`). Abweichung von der Lore: Dort bestimmt der Kalender, wann die Monde voll sind; im Spiel wählt die Spielerin
 * oder der Spieler die Nacht, damit die Schwierigkeit eine Entscheidung ist. Text und Faktoren eines Eintrags ändert man zusammen.
 *
 * **Die Kennungen bleiben, wie sie waren:** Die Dundar-Nacht heißt im Code weiter `rotnacht` und die Branjur-Nacht `blaunacht`, denn die Kennung steht in
 * Spielständen, im Protokoll der Nächte und in der Sammelstelle; umbenannt sind nur die Namen für den Spieler. Die Dhargass-Nacht (`dhargass`) ist die
 * gewöhnliche Nacht mit weitergegebenen Boss-Auren und löst das Regenlicht ab, das es nicht mehr gibt.
 *
 * Wie eine Nachtart wirkt, steht in `NightRules`: Die Gegner (`Enemies.reset`), die Schwaden (`Zones.reset`) und die Werte der Figur
 * (`Progression.reset`) lesen es beim Start der Nacht. Nichts davon ändert `CONFIG`.
 *
 * Auf jede Nachtart kann ein Grad kommen (`rulesAt`, die Grade selbst verwaltet `grade.ts`): Er macht die Gegner stärker und ändert sonst nichts.
 */

import { CONFIG } from '../config';
import type { Stats } from './progression';

export type NightId = 'gewoehnlich' | 'rotnacht' | 'blaunacht' | 'dhargass';

/** Die Werte der Figur, die eine Nachtart mit einem Faktor verändern darf. */
export type NightStat = 'cooldown' | 'restHeal' | 'verstaubung' | 'xp' | 'gold' | 'taken';

/** Was eine Nachtart verändert; fehlt eine Angabe, gilt der gewohnte Wert. Faktoren beginnen bei 1. */
export interface NightRules {
  /** Faktor auf das Tempo der Gegner. */
  enemySpeed?: number;
  /** Faktor auf das Leben der Gegner (nicht der Bosse; deren Leben ändert nur `bossHp`). */
  enemyHp?: number;
  /** Faktor auf das Leben der Bosse, des Verschlingers und des Stachelträgers. Die Nachtarten rühren es nicht an; der Grad (`rulesAt`) schon. */
  bossHp?: number;
  /** Faktor auf die Zahl der Gegner, die je Sekunde entstehen. */
  spawnRate?: number;
  /** Gegnerarten (`EnemyType.id`), die schon nach so vielen Sekunden erscheinen statt erst zu ihrer gewohnten Zeit. */
  appearFrom?: Readonly<Record<string, number>>;
  /** So viele Schwaden der Finsternis ziehen umher statt `CONFIG.finsternis.clouds`. */
  clouds?: number;
  /**
   * Die Bosse geben ihre Auren weiter: Fällt ein Boss, erbt der nächste noch lebende Boss der Folge seine Aura zu seiner eigenen (`Game.passAuras`, `auren.ts`).
   * Boss 2 trägt dann zwei Auren, Boss 3 drei und Boss 4 alle vier.
   */
  passAuras?: boolean;
  /** Faktoren auf die Werte der Figur, aufmultipliziert auf Klasse, Gegenstände und Stärkungen. */
  stats?: Readonly<Partial<Record<NightStat, number>>>;
}

export interface NightDef {
  id: NightId;
  name: string;
  /** Regel und Risiko in zwei Sätzen, für die Auswahlkarte. */
  text: string;
  /** Der Anlass in der Welt, kleingedruckt unter dem Text. */
  note: string;
  /** Der Lohn, gold gesetzt. */
  reward: string;
  rules: NightRules;
}

/** Die Nachtarten in der Reihenfolge der Auswahl; die erste ist die gewöhnliche Nacht und die vorgewählte. */
export const NIGHTS: readonly NightDef[] = [
  {
    id: 'gewoehnlich',
    name: 'Gewöhnliche Nacht',
    text: 'Die Nacht, wie sie ist: Finsternis, Horde und Feuerschalen ohne Besonderheit.',
    note: 'Kein Zuschlag, kein Abschlag',
    reward: 'Lohn: wie gewohnt',
    rules: {},
  },
  {
    id: 'rotnacht',
    name: 'Dundar-Nacht',
    text: 'Die Gegner laufen 20 % schneller, und du schlägst 10 % schneller zu. Die Rast im Licht heilt nur halb so viel.',
    note: 'Dundar steht voll am Himmel: Unter rotem Mond ist keiner, wer er ist.',
    reward: 'Lohn: Gold × 1,3',
    rules: { enemySpeed: 1.2, stats: { cooldown: 1 / 1.1, restHeal: 0.5, gold: 1.3 } },
  },
  {
    id: 'blaunacht',
    name: 'Branjur-Nacht',
    text: 'Weniger Gegner, aber zähere: 20 % seltener, mit 50 % mehr Leben. Die Dhargass-Priester kommen schon nach zwei Minuten.',
    note: 'Branjur steht voll am Himmel, und die Nacht ist still.',
    reward: 'Lohn: Erfahrung × 1,3',
    rules: { spawnRate: 0.8, enemyHp: 1.5, appearFrom: { priester: 120 }, stats: { xp: 1.3 } },
  },
  {
    id: 'dhargass',
    name: 'Dhargass-Nacht',
    text: 'Die dunkelste und gefährlichste Nacht: Was in der Finsternis lauert, gibt seine Macht weiter. Fällt ein Boss, erbt der nächste seine Aura zu seiner eigenen.',
    note: 'Dhargass, der dunkle Mond, steht am Himmel, und der Staub wird schwer.',
    reward: 'Lohn: Gold × 1,5',
    rules: { passAuras: true, stats: { gold: 1.5 } },
  },
];

/** Die gewöhnliche Nacht. */
export const USUAL_NIGHT: NightDef = NIGHTS[0] as NightDef;

export function nightById(id: string): NightDef | undefined {
  return NIGHTS.find((night) => night.id === id);
}

/**
 * Die Regeln einer Nacht im gewählten Grad (siehe `grade.ts`): die der Nachtart, dazu der Zuschlag des Grads auf das Leben der Gegner
 * und der Bosse und auf den Schaden, den die Figur erleidet (`taken`). Die Zuschläge sind additiv je Grad
 * (`CONFIG.grade`) und werden mit den Faktoren der Nachtart malgenommen. Grad 0 ergibt die Regeln der Nachtart unverändert.
 */
export function rulesAt(night: NightDef, grade: number): NightRules {
  if (grade <= 0) return night.rules;
  const { enemyHp, enemyDamage } = CONFIG.grade;
  const hp = 1 + grade * enemyHp;
  const damage = 1 + grade * enemyDamage;
  const { rules } = night;
  return {
    ...rules,
    enemyHp: (rules.enemyHp ?? 1) * hp,
    bossHp: (rules.bossHp ?? 1) * hp,
    stats: { ...rules.stats, taken: (rules.stats?.taken ?? 1) * damage },
  };
}

/** Legt die Faktoren der Nachtart auf die Werte der Figur. */
export function applyNightStats(rules: NightRules, stats: Stats): void {
  for (const [stat, factor] of Object.entries(rules.stats ?? {}) as [NightStat, number][]) stats[stat] *= factor;
}
