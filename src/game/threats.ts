/**
 * Was die Geschöpfe der Finsternis gegen die Spielfigur wirken, und wie es sich ankündigt.
 *
 * Der Schwarze Sog folgt der Vorlage (Domäne Finsternis): Der Staub nimmt die Wärme einer Stelle.
 * Sein Schaden verstaubt, und in der großen Form erlischt jede Flamme in der Fläche.
 * Alles kündigt sich am Boden an, damit man ausweichen kann; selbst leuchten darf dabei nur
 * der kalte Rand, denn die Finsternis gibt kein Licht.
 */
import * as THREE from 'three';
import { audio } from '../audio';
import type { Enemy } from './enemies';
import { Particles, type Particle } from './particles';
import type { Player } from './player';
import { Strips, type Strip } from './strips';
import type { Site, Zones } from './zones';

/** Die Farbe, in der Finsternis sich verrät: kaltes, fahles Blau. */
const COLD = 0x6f8cff;
const DARK_DUST = 0x3a3d4c;
/** Die Warnfarbe der Stachelsalve: glühendes Orange, damit sie sich vom kalten Blau der Finsternis abhebt. */
const WARNING = 0xff9a45;
const WARNING_SOFT = 0xb85a22;
/** Der Krähenruf glüht in der Farbe, in der die angetriebene Horde schimmert (`enemies.ts`: `HASTED`). */
const CALL = 0xff6a42;
/** Sekunden, in denen sich der Ring beim Beginn einer Aura ausbreitet; der Krähenruf gibt seine eigene Zeit an. */
const AURA_RING_SECONDS = 0.7;
/** Das Gift des Finsterläufers: ein giftiges Grün für den Kegel am Boden, ein dunkleres für den Dunst, ein helleres für die Funken darin. */
const POISON = 0x3fd07a;
const POISON_SOFT = 0x1b6b3a;
const POISON_MIST = 0x4f8a33;
const POISON_GLINT = 0xb4e86a;
/** Erde, die der Finsterläufer aufwirft. */
const DIRT = 0x6b5a45;
const WHITE = new THREE.Color(1, 1, 1);
const TAU = Math.PI * 2;

/** Ein Schwarzer Sog, der sich ankündigt und dann wirkt. */
export interface Sog extends Site {
  radius: number;
  /** Sekunden bis zur Wirkung. */
  delay: number;
  damage: number;
  /** Löscht brennende Feuerschalen in der Fläche. */
  quench: boolean;
  /** Stirbt der Wirkende vorher, verfällt der Zauber. */
  owner: Enemy | null;
  field: Strip;
  rim: Strip;
}

/** Ein Kegel am Boden, den der Wirkende festhält und nachführt, bis er ihn loslässt (der Gifthauch). */
export interface Cone {
  field: Strip;
  rim: Strip;
}

export class Threats {
  readonly group = new THREE.Group();
  /** Laufende Flächen; der Messlauf weicht ihnen aus. */
  readonly sogs: Sog[] = [];
  /** Feuerschalen, die ein Sog gelöscht hat, seit jemand zuletzt nachgesehen hat; für die Anzeige. */
  quenched = 0;
  private readonly strips = new Strips();
  private readonly motes = new Particles(500, 'glow');
  private readonly dust = new Particles(500, 'dust');
  private readonly lightTint = new THREE.Color();
  private readonly particle: Particle = {
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    life: 1,
    size: 0.1,
    grow: 0,
    gravity: 0,
    drag: 0,
    color: new THREE.Color(),
    alpha: 1,
  };

  constructor() {
    this.group.add(this.strips.group, this.dust.points, this.motes.points);
  }

  reset(): void {
    this.sogs.length = 0;
    this.quenched = 0;
    this.strips.reset();
    this.motes.reset();
    this.dust.reset();
  }

  resize(pixelHeight: number, fovDegrees: number): void {
    this.motes.resize(pixelHeight, fovDegrees);
    this.dust.resize(pixelHeight, fovDegrees);
  }

  /** Kündigt einen Schwarzen Sog an; nach `delay` Sekunden trifft er, wer dann noch in der Fläche steht. */
  sog(x: number, z: number, radius: number, delay: number, damage: number, owner: Enemy | null, quench = false): void {
    const field = this.strips.spawn({ look: 'sogfeld', x, z, inner: 0, outer: radius, y: 0.05, opacity: 0.85, life: delay + 0.05 });
    const rim = this.strips.spawn({
      look: 'sogrand',
      x,
      z,
      inner: 0,
      outer: radius,
      y: 0.07,
      color: COLD,
      opacity: quench ? 0.5 : 0.4,
      life: delay + 0.05,
    });
    this.sogs.push({ x, z, radius, delay, damage, quench, owner, field, rim });
    audio.play('sog.ankuendigung', x, z);
  }

  /**
   * Zerreibt die Schwarzen Sogs, die Priester wirken, wenn ihre Mitte höchstens `reach` Meter (oder ihr eigener Radius, wenn der größer
   * ist) von (x, z) liegt: Der Staub, den sie rufen, verweht, bevor er wirkt. Der Sog des Verschlingers-Bosses (`quench`) bleibt, er ist
   * kein Zauber, den man zerreiben kann. Es sagt, wie viele es waren.
   */
  dissolve(x: number, z: number, reach: number): number {
    let count = 0;
    const p = this.particle;
    for (let i = this.sogs.length - 1; i >= 0; i--) {
      const sog = this.sogs[i];
      if (!sog || sog.quench || sog.delay <= 0) continue;
      if (Math.hypot(sog.x - x, sog.z - z) > Math.max(reach, sog.radius)) continue;
      this.strips.cancel(sog.field, 0.2);
      this.strips.cancel(sog.rim, 0.2);
      this.sogs.splice(i, 1);
      count++;
      // Der Staub, der zur Mitte strömte, stiebt wieder auseinander; ein paar Körner leuchten kalt auf, wie das Zerreiben selbst.
      for (let n = 0; n < 16; n++) {
        const angle = Math.random() * TAU;
        const from = sog.radius * Math.random();
        p.x = sog.x + Math.sin(angle) * from;
        p.y = 0.15 + Math.random() * 0.4;
        p.z = sog.z + Math.cos(angle) * from;
        p.vx = Math.sin(angle) * (2 + Math.random() * 3);
        p.vy = 0.5 + Math.random();
        p.vz = Math.cos(angle) * (2 + Math.random() * 3);
        p.life = 0.4 + Math.random() * 0.3;
        p.size = 0.07 + Math.random() * 0.05;
        p.grow = -0.05;
        p.gravity = 0;
        p.drag = 1.2;
        p.color.set(0xbfd4ff).multiplyScalar(1.6);
        p.alpha = 0.9;
        this.motes.spawn(p);
      }
    }
    return count;
  }

  /** Kündigt den Hieb des Verschlingers an: die Fläche vor ihm, die seine Faust gleich trifft. */
  arc(x: number, z: number, angle: number, width: number, reach: number, seconds: number): void {
    const shape = { x, z, angle, width, inner: reach * 0.25, outer: reach, life: seconds + 0.08 };
    this.strips.spawn({ ...shape, look: 'sogfeld', y: 0.05, opacity: 0.7 });
    this.strips.spawn({ ...shape, look: 'sogrand', y: 0.07, color: COLD, opacity: 0.45 });
  }

  /** Kündigt die Bahn eines Ansturms an. */
  lane(x: number, z: number, angle: number, length: number, width: number, seconds: number): void {
    this.strips.spawn({ look: 'bahn', x, z, angle, width, inner: 0.5, outer: length, y: 0.07, color: COLD, opacity: 0.4, life: seconds });
  }

  /**
   * Kündigt die Fläche einer Stachelsalve an (Stachelträger): ein warmer, pulsierender Rand, innen ein weicher Schein; ein zweiter Ring zieht
   * sich in `seconds` Sekunden zur Mitte zusammen, bis die ersten Stacheln einschlagen. Warm und nicht kalt: Das ist kein Zauber der Finsternis.
   */
  marker(x: number, z: number, radius: number, seconds: number): void {
    this.strips.spawn({ look: 'glow', x, z, inner: 0, outer: radius, y: 0.05, color: WARNING_SOFT, opacity: 0.3, life: seconds });
    this.strips.spawn({ look: 'sogrand', x, z, inner: 0, outer: radius, y: 0.07, color: WARNING, opacity: 0.8, life: seconds });
  }

  /**
   * Der Krähenruf des Krähenkönigs, ebenso der Beginn der Auren der anderen Bosse (`color` ist dann die Farbe der Aura): Ein glühender Ring und eine Welle aus
   * Staub laufen in `seconds` Sekunden von (x, z) bis `radius` Meter nach außen. Der Ring ist nur das Bild (die Auren wirken auf die ganze Karte, siehe
   * `Auren`) und tut der Figur nichts.
   */
  call(x: number, z: number, radius: number, seconds: number, color = CALL): void {
    const front = Math.max(1, radius - 1.4);
    this.strips.spawn({ look: 'ring', x, z, inner: 0.6, outer: 1.4, innerTo: front, outerTo: radius, y: 0.12, color, opacity: 0.75, life: seconds });
    this.strips.spawn({ look: 'dustring', x, z, inner: 0.4, outer: 2.5, innerTo: radius * 0.7, outerTo: radius, color: DARK_DUST, opacity: 0.9, life: seconds });
  }

  /**
   * Der Beginn der Aura eines Bosses (Verschlinger, Stachelträger, Finsterläufer): der Ring des Krähenrufs in der Farbe der Aura. Ohne Farbe hat er die des
   * Krähenrufs; so zeigt ihn die Dhargass-Nacht für das Tempo, wenn ein anderer Boss es erbt.
   */
  aura(x: number, z: number, radius: number, color: number = CALL): void {
    this.call(x, z, radius, AURA_RING_SECONDS, color);
  }

  /** Risse im Boden um die Füße der Figur, solange Stacheln sie festhalten. */
  pin(x: number, z: number, seconds: number): void {
    this.strips.spawn({ look: 'footcrack', x, z, inner: 0, outer: 1.6, y: 0.04, opacity: 0.95, life: Math.max(0.6, seconds) });
  }

  /**
   * Kündigt den Gifthauch des Finsterläufers an: ein grüner Kegel am Boden, der von (x, z) `reach` Meter weit nach `angle` reicht und `width` Radiant weit
   * offen ist. Anders als die anderen Flächen bleibt er stehen, bis `releaseCone` ihn entlässt, und folgt dem Kopf (`moveCone`).
   */
  cone(x: number, z: number, angle: number, width: number, reach: number): Cone {
    const shape = { x, z, angle, width, inner: reach * 0.06, outer: reach, life: Infinity };
    return {
      field: this.strips.spawn({ ...shape, look: 'glow', y: 0.05, color: POISON_SOFT, opacity: 0.3 }),
      rim: this.strips.spawn({ ...shape, look: 'sogrand', y: 0.07, color: POISON, opacity: 0.5 }),
    };
  }

  /** Führt den Kegel nach: neue Mitte, Richtung und Stärke (0 bis 1). */
  moveCone(cone: Cone, x: number, z: number, angle: number, opacity: number): void {
    for (const strip of [cone.field, cone.rim]) {
      strip.x = x;
      strip.z = z;
      strip.angle = angle;
    }
    cone.field.opacity = opacity * 0.6;
    cone.rim.opacity = opacity;
  }

  /** Lässt den Kegel in `seconds` Sekunden ausklingen. */
  releaseCone(cone: Cone, seconds = 0.35): void {
    this.strips.release(cone.field, seconds);
    this.strips.release(cone.rim, seconds);
  }

  /**
   * Der Gifthauch selbst: Schwaden aus dem Maul bei (x, z), die im Kegel nach vorn ziehen. `amount` ist die Dichte (1 = voller Hauch); `dt` macht die Zahl
   * der Schwaden unabhängig von der Bildrate.
   */
  poisonBreath(x: number, z: number, angle: number, width: number, reach: number, dt: number, amount = 1): void {
    const wanted = (26 + reach * 4) * amount * dt;
    const p = this.particle;
    for (let n = Math.floor(wanted) + (Math.random() < wanted % 1 ? 1 : 0); n > 0; n--) {
      const a = angle + (Math.random() - 0.5) * width * 0.92;
      const speed = (reach / 1.4) * (0.45 + Math.random() * 0.65);
      p.x = x + Math.sin(a) * 0.5;
      p.y = 0.4 + Math.random() * 1.1;
      p.z = z + Math.cos(a) * 0.5;
      p.vx = Math.sin(a) * speed;
      p.vy = 0.1 + Math.random() * 0.5;
      p.vz = Math.cos(a) * speed;
      p.life = 0.8 + Math.random() * 0.6;
      p.size = 0.7 + Math.random() * 0.7;
      p.grow = 1.1;
      p.gravity = -0.2;
      p.drag = 0.9;
      p.color.set(POISON_MIST);
      p.alpha = 0.6;
      this.dust.spawn(p);
      if (Math.random() < 0.25) {
        p.size = 0.06 + Math.random() * 0.05;
        p.grow = -0.04;
        p.vy += 0.4;
        p.color.set(POISON_GLINT).multiplyScalar(1.4);
        p.alpha = 0.7;
        this.motes.spawn(p);
      }
    }
  }

  /**
   * Erde bricht auf: Wo der Finsterläufer aus dem Boden fährt (`radius` = die Fläche, die trifft) oder darin verschwindet. Ein Ring aus Staub, Risse im Boden
   * und Brocken, die hochfliegen und wieder fallen.
   */
  earth(x: number, z: number, radius: number, amount = 1): void {
    this.thud(x, z, radius);
    this.strips.spawn({ look: 'crack', x, z, inner: 0, outer: radius * 1.25, y: 0.05, opacity: 0.9, life: 1.6 });
    const p = this.particle;
    for (let n = Math.round(26 * amount); n > 0; n--) {
      const angle = Math.random() * TAU;
      const r = Math.sqrt(Math.random()) * radius * 0.7;
      p.x = x + Math.sin(angle) * r;
      p.y = 0.2;
      p.z = z + Math.cos(angle) * r;
      p.vx = Math.sin(angle) * (1 + Math.random() * 3);
      p.vy = 3 + Math.random() * 5;
      p.vz = Math.cos(angle) * (1 + Math.random() * 3);
      p.life = 0.7 + Math.random() * 0.6;
      p.size = 0.25 + Math.random() * 0.3;
      p.grow = -0.1;
      p.gravity = 14;
      p.drag = 0.2;
      p.color.set(DIRT);
      p.alpha = 0.9;
      this.dust.spawn(p);
    }
  }

  /** Erde, die der Hügel des Finsterläufers beim Wandern aufwirft: `rate` Brocken je Sekunde. */
  mound(x: number, z: number, dt: number, rate = 24): void {
    const wanted = rate * dt;
    const p = this.particle;
    for (let n = Math.floor(wanted) + (Math.random() < wanted % 1 ? 1 : 0); n > 0; n--) {
      const angle = Math.random() * TAU;
      p.x = x + Math.sin(angle) * Math.random() * 1.2;
      p.y = 0.3 + Math.random() * 0.4;
      p.z = z + Math.cos(angle) * Math.random() * 1.2;
      p.vx = Math.sin(angle) * (0.5 + Math.random() * 1.5);
      p.vy = 1.2 + Math.random() * 2.2;
      p.vz = Math.cos(angle) * (0.5 + Math.random() * 1.5);
      p.life = 0.5 + Math.random() * 0.5;
      p.size = 0.2 + Math.random() * 0.25;
      p.grow = -0.1;
      p.gravity = 9;
      p.drag = 0.4;
      p.color.set(DIRT);
      p.alpha = 0.8;
      this.dust.spawn(p);
    }
  }

  /** Staub, der aufgewirbelt wird, wo etwas Schweres aufschlägt. */
  thud(x: number, z: number, radius: number): void {
    this.strips.spawn({
      look: 'dustring',
      x,
      z,
      inner: radius * 0.3,
      outer: radius * 0.6,
      innerTo: radius,
      outerTo: radius * 1.4,
      color: 0xa3927a,
      opacity: 0.8,
      life: 0.6,
    });
  }

  update(dt: number, player: Player, zones: Zones): void {
    for (let i = this.sogs.length - 1; i >= 0; i--) {
      const sog = this.sogs[i];
      if (!sog) continue;
      if (sog.owner && sog.owner.hp <= 0) {
        // Der Wirkende ist gefallen: Der Auftrag an den Staub verfällt.
        this.strips.cancel(sog.field, 0.25);
        this.strips.cancel(sog.rim, 0.25);
        this.sogs.splice(i, 1);
        continue;
      }
      sog.delay -= dt;
      this.draw(sog, dt);
      if (sog.delay > 0) continue;
      this.sogs.splice(i, 1);
      this.strike(sog, player, zones);
    }

    const tint = this.lightTint.copy(player.lightColor).lerp(WHITE, 0.45);
    this.strips.update(dt, player.light, tint);
    this.motes.update(dt, player.light, tint);
    this.dust.update(dt, player.light, tint);
  }

  /** Solange der Sog sich aufbaut, zieht er Staub vom Rand zur Mitte. */
  private draw(sog: Sog, dt: number): void {
    const wanted = sog.radius * 9 * dt;
    const p = this.particle;
    for (let n = Math.floor(wanted) + (Math.random() < wanted % 1 ? 1 : 0); n > 0; n--) {
      const angle = Math.random() * TAU;
      const from = sog.radius * (0.55 + 0.45 * Math.random());
      const speed = from / 0.55;
      const cold = Math.random() < 0.35;
      p.x = sog.x + Math.sin(angle) * from;
      p.y = 0.1 + Math.random() * 0.5;
      p.z = sog.z + Math.cos(angle) * from;
      p.vx = -Math.sin(angle) * speed;
      p.vy = 0.2 + Math.random() * 0.5;
      p.vz = -Math.cos(angle) * speed;
      p.life = 0.5;
      p.gravity = 0;
      p.drag = 0.6;
      if (cold) {
        p.size = 0.05 + Math.random() * 0.04;
        p.grow = -0.04;
        p.color.set(COLD);
        p.alpha = 0.55;
        this.motes.spawn(p);
      } else {
        p.size = 0.3 + Math.random() * 0.25;
        p.grow = -0.3;
        p.color.set(DARK_DUST);
        p.alpha = 0.5;
        this.dust.spawn(p);
      }
    }
  }

  private strike(sog: Sog, player: Player, zones: Zones): void {
    const { x, z, radius } = sog;
    audio.play('sog.wirkung', x, z);
    // Der Ring schnürt sich zu: Was er einschließt, verliert seine Wärme.
    this.strips.spawn({
      look: 'ring',
      x,
      z,
      inner: radius * 0.85,
      outer: radius,
      innerTo: 0.05,
      outerTo: radius * 0.22,
      y: 0.12,
      color: COLD,
      opacity: 0.7,
      life: 0.35,
    });
    this.strips.spawn({
      look: 'dustring',
      x,
      z,
      inner: radius * 0.6,
      outer: radius,
      innerTo: 0.1,
      outerTo: radius * 0.4,
      color: DARK_DUST,
      opacity: 0.9,
      life: 0.5,
    });
    const p = this.particle;
    for (let n = Math.round(10 + radius * 4); n > 0; n--) {
      const angle = Math.random() * TAU;
      const r = Math.sqrt(Math.random()) * radius * 0.5;
      p.x = x + Math.sin(angle) * r;
      p.y = 0.2 + Math.random() * 0.6;
      p.z = z + Math.cos(angle) * r;
      p.vx = Math.sin(angle) * 0.5;
      p.vy = 1 + Math.random() * 2.2;
      p.vz = Math.cos(angle) * 0.5;
      p.life = 0.5 + Math.random() * 0.6;
      p.size = 0.06 + Math.random() * 0.05;
      p.grow = -0.05;
      p.gravity = 0;
      p.drag = 1.4;
      p.color.set(COLD);
      p.alpha = 0.8;
      this.motes.spawn(p);
    }

    const position = player.position;
    if (Math.hypot(position.x - x, position.z - z) <= radius) player.hurt(sog.damage, true, true, sog.owner, true);
    if (sog.quench) this.quenched += zones.quench(x, z, radius);
  }
}
