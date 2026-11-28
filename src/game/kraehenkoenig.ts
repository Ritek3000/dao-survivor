/**
 * Der Krähenkönig: der Zwischenboss in Minute 8. Er ist ein Nahkämpfer, der die Horde um sich antreibt.
 *
 * Für die Angriffe der Spielfigur ist er ein Gegner wie jeder andere (ein Eintrag in der Horde), aber er bewegt sich nach eigenen Regeln und hat ein
 * eigenes Skelett mit Animationen (Meshy-Rig; „Stehen“ und „Kraehenruf“ legt tools/kraehenkoenig-aufbereiten.py an):
 *   Krallenhieb     der Standardangriff: ein Aufwärtshieb alle 0,9 s, der Boden kündigt die Fläche vor ihm an (`Threats.arc`)
 *   Krähenwelle     ein Schwarm Krähen rast in einer angekündigten Bahn (`Threats.lane`) auf die Figur zu; die Krähen fliegen im Vorrat von `kraehen.ts`
 *   Krähenruf       Alle anderen Gegner im Umkreis von 25 m laufen 5 s lang doppelt so schnell (`Enemy.haste`)
 * Alle Zahlen stehen in `CONFIG.kraehenkoenig`.
 *
 * Er greift in dieser Reihenfolge an: Ruf, wenn er bereit ist; Welle, wenn sie bereit ist und die Figur in Reichweite des Schwarms steht; sonst Hieb,
 * wenn die Figur nah ist; sonst geht er auf sie zu.
 */
import * as THREE from 'three';
import { audio } from '../audio';
import { CONFIG } from '../config';
import { createRandom, deriveSeed, type Random } from '../core/random';
import { extendShader, swallowedByFinsternis } from './darkness';
import type { Enemies, Enemy } from './enemies';
import { Kraehen } from './kraehen';
import type { BossModel } from './models';
import type { Player } from './player';
import { clearStatus, slowFactor } from './status';
import type { Threats } from './threats';
import type { World } from './world';

/** 'walk' = geht auf die Spielfigur zu oder steht, 'klaue' = der Hieb läuft, 'welle' = lässt den Schwarm fliegen, 'ruf' = ruft, 'dying' = fällt und zerfällt. */
type Mode = 'walk' | 'klaue' | 'welle' | 'ruf' | 'dying';
type ClipName = keyof typeof CONFIG.kraehenkoenig.clips;
export type KraehenkoenigEvent = 'erschienen' | 'ruf';

const SPEC = CONFIG.kraehenkoenig;
const TYPE = SPEC.type;
/** Sekunden, in denen er nach dem Sturz zu Staub zerfällt. */
const DISSOLVE_SECONDS = 1.8;
const CROSSFADE = 0.18;
/** Stärke des Aufglühens beim Ruf (Emission; 0 = keins). */
const CALL_GLOW = 0.2;

/**
 * Der Hieb läuft nur über den Abschnitt `clipFrom` bis `clipTo` der Animation, auf `interval` Sekunden gerafft. `KLAUE_PACE` ist das Tempo der
 * Animation, `KLAUE_HIT` die Sekunde seit dem Beginn des Hiebs, in der die Kralle vorn ist.
 */
const KLAUE_PACE = (SPEC.klaue.clipTo - SPEC.klaue.clipFrom) / SPEC.klaue.interval;
const KLAUE_HIT = (SPEC.klaue.hitAt - SPEC.klaue.clipFrom) / KLAUE_PACE;

function wrap(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

export class Kraehenkoenig {
  /** Trägt Position und Blickrichtung; darin steht das Modell oder der Platzhalter. */
  readonly group = new THREE.Group();
  /** Sein Schwarm, im Flug. */
  readonly kraehen = new Kraehen();
  /** Sein Eintrag in der Horde, solange er lebt. */
  enemy: Enemy | null = null;
  /** Ist er in dieser Nacht schon erschienen, und wurde er erschlagen? */
  appeared = false;
  slain = false;
  /** Sekunde der Nacht, in der er erschlagen wurde; für den Messlauf. */
  slainAt = 0;
  /** Wie oft er in dieser Nacht gerufen und wie oft er getroffen hat (Hieb und Welle); für den Messlauf. */
  calls = 0;
  clawHits = 0;
  /** Die angekündigte Bahn der Welle, von der Ankündigung bis zum Start des Schwarms; der Messlauf weicht ihr aus. */
  readonly lane = { active: false, x: 0, z: 0, heading: 0 };
  private readonly placeholder: THREE.Mesh;
  private readonly dissolve = { value: 0 };
  private model: BossModel | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private readonly actions = new Map<ClipName, THREE.AnimationAction>();
  private playing: ClipName | null = null;
  private mode: Mode = 'walk';
  /** Faktor der Nacht auf sein Leben; 1, solange kein Grad es erhöht. */
  private hpFactor = 1;
  /** Eigener Strom des Zufalls, damit er den des Laufs (Angebote, Verschlinger) nicht verschiebt. */
  private random: Random = createRandom(0);
  /** Restsekunden des laufenden Abschnitts, und wie viele Sekunden der Animation schon vergangen sind. */
  private timer = 0;
  private elapsed = 0;
  private heading = 0;
  private welleIn = 0;
  private rufIn = 0;
  /** Hat der Hieb schon getroffen (oder verfehlt), flog der Schwarm schon los, erscholl der Ruf schon? Je einmal je Angriff. */
  private struck = false;
  private released = false;
  private called = false;
  private event: KraehenkoenigEvent | null = null;
  /** Der Ort des Rufs, solange `hasten` die Gegner besucht. */
  private callX = 0;
  private callZ = 0;
  private callSelf: Enemy | null = null;

  constructor() {
    const height = TYPE.model.height;
    const geometry = new THREE.CapsuleGeometry(height * 0.2, height * 0.5, 6, 14);
    geometry.translate(0, height * 0.49, 0);
    this.placeholder = new THREE.Mesh(
      geometry,
      swallowedByFinsternis(new THREE.MeshStandardMaterial({ color: TYPE.color, roughness: 0.85 }), true),
    );
    this.placeholder.castShadow = true;
    // Die Krähen (`kraehen.group`) gehören der Welt, nicht ihm: Sie fliegen weiter, wenn er sich dreht, und sind auch zu sehen, wenn er fällt.
    this.group.add(this.placeholder);
    this.group.visible = false;
  }

  /** Ersetzt den Platzhalter durch das Modell; ohne Modell bleibt die Kapsel stehen. */
  setModel(model: BossModel | null): void {
    if (!model) return;
    this.model = model;
    this.group.remove(this.placeholder);
    this.group.add(model.root);
    this.mixer = new THREE.AnimationMixer(model.root);
    for (const name of Object.keys(SPEC.clips) as ClipName[]) {
      const wanted = SPEC.clips[name].toLowerCase();
      // Genau passend zuerst, dann ein Teil des Namens.
      const clip =
        model.clips.find((candidate) => candidate.name.toLowerCase() === wanted) ??
        model.clips.find((candidate) => candidate.name.toLowerCase().includes(wanted));
      if (clip) this.actions.set(name, this.mixer.clipAction(clip));
    }
    for (const material of model.materials) {
      extendShader(material, 'zerfall', (shader) => {
        shader.uniforms.uDissolve = this.dissolve;
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform float uDissolve;')
          .replace(
            '#include <color_fragment>',
            /* glsl */ `#include <color_fragment>
            if (uDissolve > 0.0) {
              // Körnig statt durchsichtig, wie bei der Horde: Staub rieselt, er verblasst nicht.
              float grain = fract(sin(dot(floor(gl_FragCoord.xy * 0.5), vec2(12.9898, 78.233))) * 43758.5453);
              if (grain < uDissolve) discard;
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.46, 0.43, 0.39), min(1.0, uDissolve * 1.5));
            }`,
          );
      });
    }
  }

  /** Neue Nacht: Er ist noch nicht da. `hpFactor` ist der Faktor der Nacht auf sein Leben (der Grad, siehe `nights.ts`). */
  reset(hpFactor = 1, seed = 0): void {
    this.hpFactor = hpFactor;
    this.random = createRandom(deriveSeed(seed, 610));
    this.enemy = null;
    this.appeared = false;
    this.slain = false;
    this.slainAt = 0;
    this.calls = 0;
    this.clawHits = 0;
    this.lane.active = false;
    this.event = null;
    this.group.visible = false;
    this.dissolve.value = 0;
    this.mode = 'walk';
    this.mixer?.stopAllAction();
    this.playing = null;
    this.kraehen.reset();
    this.setGlow(0, 0);
  }

  /** Anteil seines Lebens von 0 bis 1; 0, wenn er nicht da ist. */
  get hpFraction(): number {
    return this.enemy ? Math.max(0, this.enemy.hp / this.enemy.maxHp) : 0;
  }

  /** Was seit dem letzten Aufruf geschehen ist; jedes Ereignis wird einmal gemeldet. */
  consumeEvent(): KraehenkoenigEvent | null {
    const event = this.event;
    this.event = null;
    return event;
  }

  update(dt: number, time: number, player: Player, enemies: Enemies, threats: Threats, world: World): void {
    if (!this.appeared && time >= SPEC.from) this.appear(player, enemies);
    if (this.mode === 'dying') this.updateDying(dt);
    const enemy = this.enemy;
    if (enemy) {
      // Ihn hält nichts fest; verlangsamen lässt er sich, aber nur bis `CONFIG.boss.slowFloor`.
      clearStatus(enemy.status, 'hold');
      this.welleIn -= dt;
      this.rufIn -= dt;
      this.act(dt, enemy, player, enemies, threats, world);
      this.group.position.set(enemy.x, 0, enemy.z);
      this.group.rotation.y = this.heading;
      enemy.heading = this.heading;
      this.setGlow(enemy.flash, this.callGlow());
    }
    this.mixer?.update(dt);
    this.kraehen.update(dt, player);
  }

  /** Die Spielfigur hat ihn erschlagen: Er stürzt und zerfällt zu Staub. */
  fall(time: number): void {
    audio.play('kraehenkoenig.faellt', this.group.position.x, this.group.position.z);
    this.enemy = null;
    this.slain = true;
    this.slainAt = time;
    this.lane.active = false;
    this.mode = 'dying';
    this.timer = (this.actions.get('dead')?.getClip().duration ?? 0.6) + DISSOLVE_SECONDS;
    this.play('dead', 0.12, false);
    this.setGlow(0, 0);
  }

  /** Nach dem Ende der Nacht: Er rührt sich nicht mehr vom Fleck, bleibt aber lebendig. */
  animate(dt: number): void {
    if (this.mode === 'dying') this.updateDying(dt);
    else if (this.enemy) this.play('idle');
    this.mixer?.update(dt);
  }

  private appear(player: Player, enemies: Enemies): void {
    this.appeared = true;
    // Er kommt vom Rand des Sichtfelds, möglichst von innerhalb der Steinmale.
    const distance = CONFIG.enemies.spawnRing.max;
    let x = 0;
    let z = 0;
    for (let attempt = 0; attempt < 12; attempt++) {
      const angle = this.random() * Math.PI * 2;
      x = player.position.x + Math.cos(angle) * distance;
      z = player.position.z + Math.sin(angle) * distance;
      if (Math.hypot(x, z) < CONFIG.world.radius - 3) break;
    }
    this.enemy = enemies.summon(TYPE, x, z, this.hpFactor);
    this.heading = Math.atan2(player.position.x - x, player.position.z - z);
    this.mode = 'walk';
    this.timer = 0;
    // Die erste Welle kommt kurz nach dem Erscheinen, der erste Ruf etwas später: Die Figur hat Zeit, ihn zu sehen.
    this.welleIn = 3;
    this.rufIn = 5;
    this.dissolve.value = 0;
    this.group.visible = true;
    this.event = 'erschienen';
    audio.play('kraehenkoenig.erscheint', x, z);
  }

  private act(dt: number, enemy: Enemy, player: Player, enemies: Enemies, threats: Threats, world: World): void {
    const dx = player.position.x - enemy.x;
    const dz = player.position.z - enemy.z;
    const distance = Math.hypot(dx, dz);
    const toPlayer = Math.atan2(dx, dz);
    this.timer -= dt;
    this.elapsed += dt;

    switch (this.mode) {
      case 'walk': {
        if (distance > CONFIG.enemies.recycleDistance) {
          // Abgehängt: Wie jeder Gegner taucht er am Rand des Sichtfelds wieder aus dem Dunkel auf.
          const back = CONFIG.enemies.spawnRing.max / distance;
          enemy.x = player.position.x - dx * back;
          enemy.z = player.position.z - dz * back;
          this.heading = toPlayer;
          break;
        }
        this.turn(toPlayer, SPEC.turnRate * dt);
        // Er blickt zur Spielfigur, bevor er angreift: Wer hinter ihm läuft, hat Zeit.
        const facing = Math.cos(wrap(toPlayer - this.heading));
        if (this.rufIn <= 0) {
          this.startRuf();
          break;
        }
        if (this.welleIn <= 0 && distance >= SPEC.welle.minDistance && distance <= SPEC.welle.maxDistance && facing > 0.96) {
          // Die Bahn zeigt genau auf die Spielfigur: Wer ausweichen will, muss sich bewegen, statt auf einen Fehlwurf zu hoffen.
          this.heading = toPlayer;
          this.startWelle(enemy, threats);
          break;
        }
        if (distance < SPEC.klaue.reach * 0.85 && facing > 0.7) {
          this.startKlaue(enemy, threats);
          break;
        }
        // Er geht dorthin, wohin er blickt; steht die Spielfigur seitlich, dreht er sich erst. Nah genug, bleibt er stehen.
        const speed = TYPE.speed * slowFactor(enemy.status, CONFIG.boss.slowFloor) * Math.max(0, facing);
        if (distance > SPEC.stand && speed > 0.3) {
          enemy.x += Math.sin(this.heading) * speed * dt;
          enemy.z += Math.cos(this.heading) * speed * dt;
          world.resolve(enemy, TYPE.radius * 0.7);
          this.play('walk', CROSSFADE, true, (speed * this.clipSeconds('walk')) / TYPE.model.stride);
        } else {
          this.play('idle');
        }
        break;
      }

      case 'klaue': {
        // Die Kralle fährt durch die angekündigte Fläche; wer jetzt noch darin steht, wird getroffen.
        if (!this.struck && this.elapsed >= KLAUE_HIT) this.strike(enemy, player, distance, toPlayer, threats);
        if (this.timer <= 0) this.mode = 'walk';
        break;
      }

      case 'welle': {
        // Die Bahn steht seit dem Beginn fest; wenn die Animation die Arme nach vorn wirft, fliegt der Schwarm los.
        if (!this.released && this.elapsed >= this.welleRelease) {
          this.released = true;
          this.lane.active = false;
          this.kraehen.launch(enemy, enemy.x, enemy.z, this.heading, this.random);
          audio.play('kraehenkoenig.welle', enemy.x, enemy.z);
        }
        if (this.timer <= 0) this.mode = 'walk';
        break;
      }

      case 'ruf': {
        // Er blickt weiter zur Spielfigur, aber langsam: Er ist ganz bei seinem Ruf.
        this.turn(toPlayer, SPEC.turnRate * 0.4 * dt);
        if (!this.called && this.elapsed >= this.rufCall) this.call(enemy, enemies, threats);
        if (this.timer <= 0) this.mode = 'walk';
        break;
      }

      case 'dying':
        break;
    }

    // Wie jeder Gegner bleibt er am Rand der Spielfigur stehen, statt in ihr.
    const reach = TYPE.radius + CONFIG.player.radius;
    const away = Math.hypot(enemy.x - player.position.x, enemy.z - player.position.z);
    if (away < reach && away > 1e-4) {
      const push = (reach - away) / away;
      enemy.x += (enemy.x - player.position.x) * push;
      enemy.z += (enemy.z - player.position.z) * push;
    }
  }

  /** Sekunden seit dem Beginn der Welle bzw. des Rufs, in denen der Schwarm startet bzw. der Ruf erschallt (die Animationen laufen auf `seconds` Sekunden). */
  private get welleRelease(): number {
    return SPEC.welle.releaseAt / this.pace('welle', SPEC.welle.seconds);
  }

  private get rufCall(): number {
    return SPEC.ruf.callAt / this.pace('ruf', SPEC.ruf.seconds);
  }

  /** Tempo, mit dem der Clip läuft, damit er `seconds` Sekunden dauert; ohne den Clip (Platzhalter) läuft die Zeit nach der Uhr. */
  private pace(name: ClipName, seconds: number): number {
    const action = this.actions.get(name);
    return action ? action.getClip().duration / seconds : 1;
  }

  /** Beginnt den Hieb: Der Boden kündigt die Fläche an, und die Blickrichtung steht fest, bis die Kralle trifft. */
  private startKlaue(enemy: Enemy, threats: Threats): void {
    const { klaue } = SPEC;
    this.mode = 'klaue';
    this.struck = false;
    this.elapsed = 0;
    this.timer = klaue.interval;
    this.play('klaue', 0.08, false, KLAUE_PACE, klaue.clipFrom);
    threats.arc(enemy.x, enemy.z, this.heading, klaue.arc, klaue.reach, KLAUE_HIT);
  }

  /** Die Kralle ist vorn: Wer jetzt in der angekündigten Fläche steht, wird getroffen. */
  private strike(enemy: Enemy, player: Player, distance: number, toPlayer: number, threats: Threats): void {
    const { reach, arc, damage } = SPEC.klaue;
    this.struck = true;
    const off = Math.abs(wrap(toPlayer - this.heading));
    // Der halbe Radius der Spielfigur ist Nachsicht, wie beim Hieb des Verschlingers.
    if (distance <= reach + CONFIG.player.radius * 0.5 && off <= arc / 2) {
      this.clawHits++;
      player.hurt(damage, false, true, enemy);
    }
    audio.play('kraehenkoenig.klaue', enemy.x, enemy.z);
    threats.thud(enemy.x + Math.sin(this.heading) * reach * 0.6, enemy.z + Math.cos(this.heading) * reach * 0.6, 1.2);
  }

  /** Beginnt die Welle: Die Bahn wird angekündigt, bis die Arme nach vorn fliegen und der Schwarm startet. */
  private startWelle(enemy: Enemy, threats: Threats): void {
    const { welle } = SPEC;
    this.mode = 'welle';
    this.released = false;
    this.elapsed = 0;
    this.timer = welle.seconds;
    this.welleIn = welle.cooldown;
    this.play('welle', 0.1, false, this.pace('welle', welle.seconds));
    this.lane.active = true;
    this.lane.x = enemy.x;
    this.lane.z = enemy.z;
    this.lane.heading = this.heading;
    threats.lane(enemy.x, enemy.z, this.heading, welle.length, welle.width, this.welleRelease);
  }

  /** Beginnt den Ruf: Er holt aus, die Arme gehen auf; in der Sekunde `callAt` erschallt er. */
  private startRuf(): void {
    const { ruf } = SPEC;
    this.mode = 'ruf';
    this.called = false;
    this.elapsed = 0;
    this.timer = ruf.seconds;
    this.rufIn = ruf.cooldown;
    this.play('ruf', 0.15, false, this.pace('ruf', ruf.seconds));
  }

  /** Der Ruf erschallt: Jeder andere Gegner im Umkreis wird für einige Sekunden schneller. */
  private call(enemy: Enemy, enemies: Enemies, threats: Threats): void {
    const { ruf } = SPEC;
    this.called = true;
    this.calls++;
    this.callX = enemy.x;
    this.callZ = enemy.z;
    this.callSelf = enemy;
    enemies.queryRadius(enemy.x, enemy.z, ruf.radius, this.hasten);
    this.callSelf = null;
    threats.call(enemy.x, enemy.z, ruf.radius, 0.7);
    threats.thud(enemy.x, enemy.z, 2.2);
    audio.play('kraehenkoenig.ruf', enemy.x, enemy.z);
    // Gemeldet wird nur der erste Ruf der Nacht; die Anzeige soll nicht alle 8 Sekunden das Bild füllen.
    if (this.calls === 1) this.event = 'ruf';
  }

  private readonly hasten = (other: Enemy): void => {
    if (other === this.callSelf || other.hp <= 0) return;
    if (Math.hypot(other.x - this.callX, other.z - this.callZ) > SPEC.ruf.radius) return;
    other.haste = SPEC.ruf.duration;
  };

  private updateDying(dt: number): void {
    this.timer -= dt;
    this.dissolve.value = Math.min(1, Math.max(0, 1 - this.timer / DISSOLVE_SECONDS));
    if (this.timer > 0) return;
    this.group.visible = false;
    this.mode = 'walk';
  }

  private turn(target: number, maxStep: number): void {
    const delta = wrap(target - this.heading);
    this.heading += Math.min(maxStep, Math.max(-maxStep, delta));
  }

  private clipSeconds(name: ClipName): number {
    return this.actions.get(name)?.getClip().duration ?? 1;
  }

  /**
   * Blendet zu einer Animation über; läuft sie schon, wird nur ihr Tempo nachgeführt. `from` ist die Sekunde im Clip, bei der sie beginnt
   * (der Krallenhieb spielt nur einen Abschnitt).
   */
  private play(name: ClipName, fade = CROSSFADE, loop = true, timeScale = 1, from = 0): void {
    const next = this.actions.get(name);
    if (!next) return;
    if (this.playing === name && loop) {
      next.setEffectiveTimeScale(timeScale);
      return;
    }
    const before = this.playing ? this.actions.get(this.playing) : undefined;
    next.reset();
    next.time = from;
    next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    next.clampWhenFinished = !loop;
    next.setEffectiveTimeScale(timeScale);
    next.setEffectiveWeight(1);
    next.fadeIn(fade).play();
    if (before && before !== next) before.fadeOut(fade);
    this.playing = name;
  }

  /** Wie stark er beim Ruf aufglüht: Es schwillt an, erreicht den Höhepunkt mit dem Ruf und klingt ab. */
  private callGlow(): number {
    if (this.mode !== 'ruf') return 0;
    return Math.sin(Math.PI * Math.min(1, this.elapsed / SPEC.ruf.seconds));
  }

  /** Ein Treffer lässt ihn kurz aufleuchten, wie die Horde; beim Ruf glüht er dazu rötlich. */
  private setGlow(flash: number, call: number): void {
    const hit = flash * 0.3;
    const red = CALL_GLOW * call;
    const materials = this.model ? this.model.materials : [this.placeholder.material as THREE.MeshStandardMaterial];
    for (const material of materials) material.emissive.setRGB(hit + red, hit + red * 0.28, hit + red * 0.12);
  }
}
