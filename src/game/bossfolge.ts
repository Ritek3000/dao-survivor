/**
 * Die Folge der Bosse: Jede Nacht hat vier Plätze (`CONFIG.bossFolge.slots`: Zeitpunkt und Leben), und die vier Bosse verteilen sich darauf in einer
 * Reihenfolge, die der Seed des Laufs festlegt. Derselbe Seed bringt dieselbe Folge; ein anderer meist eine andere.
 *
 * Der Platz bestimmt, **wann** ein Boss erscheint und **wie viel Leben** er hat. Wie hart er zuschlägt, hängt nur an der Bossart (ihr Schaden steht in
 * ihrem Eintrag in `config.ts`), nicht am Platz: Der Krähenkönig tut in Minute 3 dasselbe wie in Minute 12.
 */
import { CONFIG } from '../config';
import { createRandom, deriveSeed } from '../core/random';
import type { Enemy } from './enemies';

export const BOSS_IDS = ['verschlinger', 'stachelboss', 'kraehenkoenig', 'finsterlaeufer'] as const;
export type BossId = (typeof BOSS_IDS)[number];

/** Wann ein Boss erscheint (Sekunde der Nacht) und wie viel Leben er dann hat (vor dem Faktor des Grades). */
export interface BossPlan {
  from: number;
  hp: number;
}

/** Was ein Boss der Folge können muss, damit das Spiel ihn gleich behandeln kann. */
export interface BossLike {
  /** Sein Eintrag in der Horde, solange er lebt. */
  readonly enemy: Enemy | null;
  readonly appeared: boolean;
  readonly slain: boolean;
  /** Anteil seines Lebens von 0 bis 1. */
  readonly hpFraction: number;
}

/** Salz für den Strom der Reihenfolge; die anderen Ströme eines Laufs stehen in `game.ts` und bei den Bossen (100 bis 900). */
const ORDER_SALT = 700;

/** Die Bosse in der Reihenfolge ihres Erscheinens: gemischt nach dem Seed (Fisher-Yates), der Erste kommt zuerst. */
export function bossOrder(seed: number): readonly BossId[] {
  const random = createRandom(deriveSeed(seed, ORDER_SALT));
  const order: BossId[] = [...BOSS_IDS];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const held = order[i] as BossId;
    order[i] = order[j] as BossId;
    order[j] = held;
  }
  return order;
}

/** Zeitpunkt und Leben jedes Bosses in diesem Lauf, nach seinem Platz in der Folge. */
export function bossPlans(seed: number): Readonly<Record<BossId, BossPlan>> {
  const slots = CONFIG.bossFolge.slots;
  const plans = {} as Record<BossId, BossPlan>;
  bossOrder(seed).forEach((id, place) => {
    const slot = slots[place] ?? (slots[slots.length - 1] as BossPlan);
    plans[id] = { from: slot.from, hp: slot.hp };
  });
  return plans;
}
