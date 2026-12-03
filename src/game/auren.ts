/**
 * Die Auren der Bosse. Jeder der vier Bosse hat eine: Solange er lebt, betrifft sie jeden anderen Gegner der ganzen Karte (auch die anderen Bosse und
 * die später entstehenden); mit seinem Fall ist sie vorbei. Der Boss selbst bleibt davon unberührt.
 *
 *   tempo      Krähenkönig     Faktor auf das Tempo (2 = doppelt so schnell)
 *   leben      Verschlinger    Faktor auf das Leben (1,5 = die Hälfte mehr; `Enemies.syncLife` rechnet es in die Gegner ein)
 *   ruestung   Finsterläufer   Faktor auf den Schaden, den sie erleiden (0,75 = ein Viertel weniger; `Enemies.damage`)
 *   staerke    Stachelträger   Faktor auf den Schaden, den sie der Figur zufügen (1,25 = ein Viertel mehr; `Player.hurt`)
 *
 * Der Boss setzt seine Aura in jedem Bild neu (`set`), mit sich als Träger, solange er lebt, und ohne Träger, sobald er gefallen ist; so endet sie
 * von selbst. Wer sie liest, fragt `factor(id, enemy)`: Für den Träger gilt 1. Es entsteht nie etwas Neues; die vier Auren haben feste Plätze.
 *
 * In der Dhargass-Nacht (siehe `nights.ts`, `NightRules.passAuras`) erbt der nächste Boss die Aura eines gefallenen: `inherit` macht ihn zum Träger, sobald der Besitzer gefallen ist. Eine Aura
 * hat dabei weiter genau einen Träger; sie wandert nur von einem Boss zum nächsten und wirkt erst, wenn der Erbe da ist. Der Erbe ist von ihr ausgenommen
 * wie jeder Träger, strahlt sie aber auf alle anderen aus.
 */
import type { Enemy } from './enemies';

export type AuraId = 'tempo' | 'leben' | 'ruestung' | 'staerke';

/** Eine Aura: ihr Faktor und ihr Träger, der davon ausgenommen ist. Ohne Träger wirkt sie nicht, der Faktor ist dann 1. */
export interface Aura {
  factor: number;
  bearer: Enemy | null;
}

export class Auren {
  private readonly auras: Readonly<Record<AuraId, Aura>> = {
    tempo: { factor: 1, bearer: null },
    leben: { factor: 1, bearer: null },
    ruestung: { factor: 1, bearer: null },
    staerke: { factor: 1, bearer: null },
  };
  /**
   * Der Faktor, den der Besitzer jeder Aura zuletzt gemeldet hat, auch als er sie nicht (mehr) trug: Ein Erbe trägt die Aura mit demselben Faktor (`inherit`).
   * Die Bosse melden ihn in jedem Bild über `set`, auch vor ihrem Erscheinen und nach ihrem Fall.
   */
  private readonly strength: Record<AuraId, number> = { tempo: 1, leben: 1, ruestung: 1, staerke: 1 };

  /** Der Boss `bearer` trägt die Aura `id` mit dem Faktor `factor`; `null`: Niemand trägt sie, sie wirkt nicht. */
  set(id: AuraId, bearer: Enemy | null, factor: number): void {
    const aura = this.auras[id];
    this.strength[id] = factor;
    aura.bearer = bearer;
    aura.factor = bearer ? factor : 1;
  }

  /**
   * Dhargass-Nacht: Der Besitzer der Aura `id` ist gefallen, und `heir` trägt sie nun an seiner Stelle (ein Boss, der noch lebt). Ohne Erben (`null`, der nächste Boss
   * ist noch nicht da) wirkt sie nicht, bis er erscheint; das Spiel ruft es jedes Bild nach den Bossen auf (`Game.passAuras`), denn der gefallene Besitzer
   * setzt sie dort auf „niemand“ zurück. Der Faktor ist der des Besitzers, so wie er ihn zuletzt gemeldet hat.
   */
  inherit(id: AuraId, heir: Enemy | null): void {
    const aura = this.auras[id];
    aura.bearer = heir;
    aura.factor = heir ? this.strength[id] : 1;
  }

  /** Der Faktor der Aura für diesen Gegner: 1, wenn sie nicht wirkt oder er sie selbst trägt. */
  factor(id: AuraId, enemy: Enemy): number {
    const aura = this.auras[id];
    return aura.bearer === enemy ? 1 : aura.factor;
  }

  /** Die Aura selbst, ohne die Ausnahme für den Träger; der Aufrufer behandelt ihn von Hand. */
  of(id: AuraId): Readonly<Aura> {
    return this.auras[id];
  }

  /** Neue Nacht: Keine Aura wirkt. */
  reset(): void {
    for (const aura of Object.values(this.auras)) {
      aura.factor = 1;
      aura.bearer = null;
    }
    for (const id of Object.keys(this.strength) as AuraId[]) this.strength[id] = 1;
  }
}
