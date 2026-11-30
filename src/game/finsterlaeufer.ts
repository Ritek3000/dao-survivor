/**
 * Der Finsterläufer: ein Riesenhundertfüßer, einer der vier Bosse der Nacht (Platz und Leben bestimmt die Bossfolge, siehe `bossfolge.ts`).
 *
 * Für die Angriffe der Spielfigur ist er ein Gegner wie jeder andere (ein Eintrag in der Horde), aber er bewegt sich nach eigenen Regeln und
 * hat kein Gehen aus der Datei: Das Modell (`tools/finsterlaeufer-aufbereiten.py`) ist ein gerader Rumpf an einer Kette von Knochen. Hier
 * geht der **Kopf** voran, und jeder Knochen sitzt auf der Spur, die der Kopf hinterlassen hat (eine Schlange, die ihrem Weg folgt). Die Beine
 * schwingen in einer Welle im Shader. Seine Angriffe:
 *   Gifthauch          Er richtet sich auf und haucht einen Kegel Gift vor dem Kopf; der Kegel folgt der Figur langsam
 *   Peitschender Schwanz  Das hintere Ende holt zur Seite aus und schlägt in einem weiten Bogen durch
 *   Untergraben        Er taucht in den Boden; ein Hügel läuft zur Figur, dann bricht er unter ihr aus
 * Alles kündigt sich am Boden an. Alle Zahlen stehen in `CONFIG.finsterlaeufer`.
 *
 * **Sein Trefferpunkt** (`Enemy.x`, `Enemy.z`) ist nicht der Kopf, sondern die Stelle des Rumpfes, die der Figur am nächsten ist: Wo sie ihn auch
 * angreift, trifft sie ihn, und die Zielhilfe wählt ihn wie jeden Gegner. Unter der Erde (alle Knochen tief unten) liegt der Punkt weit weg; dann
 * lässt er sich nicht treffen. Er berührt die Figur nicht: Boss und Figur gehen durcheinander (wie bei den anderen Bossen), schaden tun nur die Angriffe.
 */
import * as THREE from 'three';
import { audio } from '../audio';
import { CONFIG } from '../config';
import { createRandom, deriveSeed, type Random } from '../core/random';
import type { BossPlan } from './bossfolge';
import { extendShader, swallowedByFinsternis } from './darkness';
import type { Enemies, Enemy } from './enemies';
import type { FinsterlaeuferModel } from './models';
import type { Player } from './player';
import { clearStatus, dealtFactor, slowFactor } from './status';
import type { Cone, Threats } from './threats';
import type { World } from './world';

/**
 * 'jagen' = geht auf die Figur zu und kreist sie ein, 'gift' = richtet sich auf und haucht, 'schwanz' = holt aus und schlägt (der Kopf steht),
 * 'tauchen' = verschwindet im Boden, 'unterirdisch' = ein Hügel läuft zur Figur, 'warnen' = der Boden kündigt den Ausbruch an, 'ausbruch' = fährt
 * aus dem Boden, 'dying' = fällt und zerfällt.
 */
type Mode = 'jagen' | 'gift' | 'schwanz' | 'tauchen' | 'unterirdisch' | 'warnen' | 'ausbruch' | 'dying';
export type FinsterlaeuferEvent = 'erschienen' | 'graben';

const SPEC = CONFIG.finsterlaeufer;
const TYPE = SPEC.type;
const GIFT = SPEC.gift;
const WHIP = SPEC.schwanz;
const DIG = SPEC.graben;
const TAU = Math.PI * 2;

/** Abstand der Punkte der Spur in Metern, und wie viele (CAPACITY * SPACING = 40 m, mehr als der Rumpf lang ist). */
const SPACING = 0.25;
const CAPACITY = 160;
/** Wohin der Trefferpunkt wandert, solange nichts von ihm zu treffen ist; weit außerhalb der Welt. */
const HIDDEN = 3000;
/** Ab dieser Höhe der Achse unter ihrer Ruhelage (Meter) zählt ein Stück des Rumpfes als unter der Erde. */
const BURIED = -1.5;
/** So weit hinter dem Kopf richtet sich der Rumpf beim Gifthauch mit auf (Meter). */
const RISE_LENGTH = 3.4;
/** Sekunden, in denen der Gestürzte aus der Erde auftaucht, bevor er zerfällt, und wie lange der Zerfall dauert. */
const SURFACE_SECONDS = 0.8;
const DISSOLVE_SECONDS = 1.8;
/** Der Gifthauch beginnt nur, wenn die Figur nicht weiter als so viel Radiant (ein Winkel zur Blickrichtung) von seinem Blick entfernt steht. */
const GIFT_MAX_FACING = 2.4;
/** Anteil des Schlags (des Durchfahrens), bei dem er trifft. */
const WHIP_HIT_AT = 0.45;
/** Wartet der Hügel darauf, dass der ganze Rumpf unter der Erde ist, bricht er nach so vielen Sekunden über die Laufzeit hinaus trotzdem aus. */
const EXTRA_BURROW_SECONDS = 2;

function wrap(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function smooth(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

/** Höhe der Achse des Kopfes beim Ausbruch (Meter über der Ruhelage): aus der Tiefe nach oben, am höchsten Punkt `apex`, dann zurück auf den Boden. */
function burstHeight(u: number): number {
  const up = 0.4;
  if (u < up) return -DIG.depth + (DIG.apex + DIG.depth) * Math.sin(((u / up) * Math.PI) / 2);
  const down = (u - up) / (1 - up);
  return DIG.apex * (1 - down * down);
}

/** Maße des Rumpfes im Spiel, aus dem Modell (oder, ohne Modell, aus der Konfiguration) gerechnet. */
interface Layout {
  /** Zahl der Knochen, vom Schwanz (0) zum Kopf (letzter). */
  count: number;
  /** Meter je Einheit der Datei. */
  scale: number;
  /** Abstand jedes Knochens vom Kopfknochen entlang der Kette in Metern; der Kopf ist 0. */
  behind: Float32Array;
  /** Höhe der Achse über den Füßen. */
  axis: number;
  /** Länge der Kette vom Kopfknochen bis zum Schwanz. */
  chain: number;
  /** Abstand vom Kopfknochen bis zur Spitze der Giftklauen. */
  mouth: number;
  /** Der Knochen am Angelpunkt des Schwanzes: Alle mit kleinerem Index schlagen mit. */
  pivot: number;
}

export class Finsterlaeufer {
  /** Steht im Ursprung: Die Knochen tragen die Weltmaße, also darf nichts darüber verschoben werden. */
  readonly group = new THREE.Group();
  /** Sein Eintrag in der Horde, solange er lebt. */
  enemy: Enemy | null = null;
  /** Ist er in dieser Nacht schon erschienen, und wurde er erschlagen? */
  appeared = false;
  slain = false;
  /** Sekunde der Nacht, in der er fiel; für den Messlauf. */
  slainAt = 0;

  private model: FinsterlaeuferModel | null = null;
  private layout: Layout;
  private placeholder: THREE.InstancedMesh | null = null;
  private readonly mound: THREE.Mesh;
  private readonly dissolve = { value: 0 };
  private readonly walkUniform = { value: 0 };
  private readonly gaitUniform = { value: 0 };
  private plan: BossPlan = { from: 0, hp: 1 };
  private hpFactor = 1;
  private random: Random = createRandom(0);
  private mode: Mode = 'jagen';
  private event: FinsterlaeuferEvent | null = null;

  /** Der Kopf: Ort am Boden, Höhe der Achse über der Ruhelage (negativ unter der Erde), Blickrichtung. */
  private hx = 0;
  private hz = 0;
  private hy = 0;
  private heading = 0;
  /** Wie weit er sich aufrichtet (0 bis 1), und wohin er will. */
  private rise = 0;
  private riseTarget = 0;
  /** Drehrichtung beim Einkreisen (1 oder -1) und Sekunden bis zum Wechsel. */
  private spin = 1;
  private flipIn = 0;
  /** Wie schnell er gerade geht (0 bis 1; Beine und Wellen) und wie weit er gegangen ist (Phase der Beine, Phase der Welle). */
  private gait = 0;
  private walk = 0;
  private wavePhase = 0;

  /** Die Spur: Ring aus Punkten, der neueste zuerst bei `trailHead`. */
  private readonly trailX = new Float32Array(CAPACITY);
  private readonly trailY = new Float32Array(CAPACITY);
  private readonly trailZ = new Float32Array(CAPACITY);
  private trailHead = 0;
  private trailCount = 0;
  /** Je Knochen: Ort auf der Spur (sx, sy, sz) und das, was daraus wird (px, py, pz; py ist die Höhe der Achse über dem Boden). */
  private sx = new Float32Array(0);
  private sy = new Float32Array(0);
  private sz = new Float32Array(0);
  private px = new Float32Array(0);
  private py = new Float32Array(0);
  private pz = new Float32Array(0);
  /** Liegt kein Knochen mehr über der Erde? */
  private buried = false;
  /** Index des Knochens, der Trefferpunkt ist; null, solange nichts von ihm zu treffen ist. */
  private hit: number | null = null;
  /** Zwischenspeicher gegen Müll im Kampf. */
  private readonly point = { x: 0, z: 0 };
  private readonly mouth = { x: 0, z: 0 };
  private readonly basis = new THREE.Matrix4();
  private readonly axisX = new THREE.Vector3();
  private readonly axisY = new THREE.Vector3();
  private readonly axisZ = new THREE.Vector3();
  private readonly spot = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly spin4 = new THREE.Quaternion();
  private readonly matrix = new THREE.Matrix4();

  /** Abschnitte und Wartezeiten. */
  private timer = 0;
  private giftIn = 0;
  private schwanzIn = 0;
  private grabenIn = 0;
  private breath = 0;
  /** Gifthauch: der Kegel am Boden, und Sekunden bis zum nächsten Schadenstick. */
  private cone: Cone | null = null;
  private tickIn = 0;
  /** Schwanzschlag: 0 = keiner, 1 = holt aus, 2 = schlägt, 3 = rollt zurück; Zeit im Abschnitt, Richtungen des Bogens. */
  private whipPhase = 0;
  private whipT = 0;
  private whipHit = false;
  private whipBearing = 0;
  private whipStart = 0;
  private whipEnd = 0;
  private whipX = 0;
  private whipZ = 0;
  /** Untergraben: Ort des Ausbruchs, Tauchtiefe des Loches, Wachstum des Hügels. */
  private lockX = 0;
  private lockZ = 0;
  private holeX = 0;
  private holeZ = 0;
  private holeLeft = 0;
  private moundGrow = 0;
  private moundTime = 0;

  constructor() {
    this.layout = this.measure(null);
    this.allocate();
    // Der Hügel: ein flacher, zerklüfteter Erdhaufen (eine Kugel, deren Punkte nach einem festen Muster verschoben sind, kantig schattiert).
    const lump = new THREE.IcosahedronGeometry(1, 2);
    const corners = lump.getAttribute('position');
    for (let i = 0; i < corners.count; i++) {
      const x = corners.getX(i);
      const y = corners.getY(i);
      const z = corners.getZ(i);
      const bump = 1 + 0.2 * Math.sin(x * 7.3 + z * 5.1) * Math.cos(y * 6.1 + x * 3.7);
      corners.setXYZ(i, x * bump, y * bump, z * bump);
    }
    this.mound = new THREE.Mesh(
      lump,
      swallowedByFinsternis(new THREE.MeshStandardMaterial({ color: 0x8c7658, roughness: 1, flatShading: true }), true),
    );
    this.mound.castShadow = true;
    this.mound.visible = false;
    this.group.add(this.mound);
    this.group.visible = false;
    this.buildPlaceholder();
  }

  /** Ersetzt den Platzhalter durch das Modell; ohne Modell bleibt die Kette aus Kugeln stehen. */
  setModel(model: FinsterlaeuferModel | null): void {
    if (!model) return;
    this.model = model;
    if (this.placeholder) {
      this.group.remove(this.placeholder);
      this.placeholder.dispose();
      this.placeholder = null;
    }
    this.group.add(model.root);
    this.layout = this.measure(model);
    this.allocate();
    for (const material of model.materials) {
      // Die Beine schwingen im Shader: Das Netz trägt je Eckpunkt (Gewicht, Phase); das Bein geht nach vorn und hinten und hebt sich beim Vorschwingen.
      extendShader(material, 'finsterlaeufer-beine', (shader) => {
        shader.uniforms.uWalk = this.walkUniform;
        shader.uniforms.uGait = this.gaitUniform;
        shader.uniforms.uLeg = { value: new THREE.Vector2(SPEC.beine.swing, SPEC.beine.lift) };
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float uWalk;\nuniform float uGait;\nuniform vec2 uLeg;\nattribute vec2 _leg;')
          .replace(
            '#include <begin_vertex>',
            /* glsl */ `#include <begin_vertex>
            {
              float legPhase = uWalk - _leg.y;
              transformed.z += _leg.x * uLeg.x * sin(legPhase) * uGait;
              transformed.y += _leg.x * uLeg.y * max(0.0, cos(legPhase)) * uGait;
            }`,
          );
      });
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

  /**
   * Neue Nacht: Er ist noch nicht da. `plan` ist sein Platz in der Bossfolge, `hpFactor` der Faktor der Nacht auf sein Leben (der Grad, siehe `nights.ts`).
   * Der Zufall (Drehrichtung, Seite des Schwanzschlags) kommt aus dem Seed des Laufs.
   */
  reset(plan: BossPlan, hpFactor = 1, seed = 0): void {
    this.plan = plan;
    this.hpFactor = hpFactor;
    this.random = createRandom(deriveSeed(seed, 620));
    this.enemy = null;
    this.appeared = false;
    this.slain = false;
    this.slainAt = 0;
    this.event = null;
    this.group.visible = false;
    this.dissolve.value = 0;
    this.mode = 'jagen';
    this.cone = null;
    this.whipPhase = 0;
    this.rise = 0;
    this.riseTarget = 0;
    this.gait = 0;
    this.hy = 0;
    this.mound.visible = false;
    this.moundGrow = 0;
    this.holeLeft = 0;
    this.setGlow(0);
  }

  /** Anteil seines Lebens von 0 bis 1; 0, wenn er nicht da ist. */
  get hpFraction(): number {
    return this.enemy ? Math.max(0, this.enemy.hp / this.enemy.maxHp) : 0;
  }

  /** Was seit dem letzten Aufruf geschehen ist; jedes Ereignis wird einmal gemeldet. */
  consumeEvent(): FinsterlaeuferEvent | null {
    const event = this.event;
    this.event = null;
    return event;
  }

  update(dt: number, time: number, player: Player, enemies: Enemies, threats: Threats, world: World): void {
    if (!this.appeared && time >= this.plan.from) this.appear(player, enemies, threats);
    const enemy = this.enemy;
    // Seine Aura, der Panzer: Solange er lebt, erleiden alle anderen weniger Schaden. Fällt er (`enemy` ist dann leer), ist es vorbei.
    enemies.auren.set('ruestung', enemy, SPEC.panzer.taken);
    if (enemy) {
      // Ihn hält nichts fest, und ein Stoß rückt nur den Trefferpunkt: Er verlangsamt sich bis `SPEC.jagd.slowFloor` und sonst nicht.
      clearStatus(enemy.status, 'hold');
      enemy.pushX = 0;
      enemy.pushZ = 0;
      this.giftIn -= dt;
      this.schwanzIn -= dt;
      this.grabenIn -= dt;
      this.breath -= dt;
      this.act(dt, enemy, player, enemies, threats, world);
      this.solve(dt, player);
      this.syncEnemy(enemy);
      this.setGlow(enemy.flash);
    } else if (this.mode === 'dying') {
      this.updateDying(dt);
    }
    this.updateMound(dt, threats);
  }

  /** Die Spielfigur hat ihn erschlagen: Er sinkt zusammen (aus der Erde, wenn er darin war) und zerfällt zu Staub. */
  fall(threats: Threats, time: number): void {
    audio.play('finsterlaeufer.faellt', this.hx, this.hz);
    this.enemy = null;
    this.slain = true;
    this.slainAt = time;
    this.mode = 'dying';
    this.timer = 0;
    this.whipPhase = 0;
    this.riseTarget = 0;
    this.releaseCone(threats);
    this.setGlow(0);
  }

  /**
   * Liegt (x, z) in einer Fläche, die er gerade angekündigt hat oder trifft: der Giftkegel, der Bogen des Schwanzes, die Stelle des Ausbruchs? `margin` ist
   * der Spielraum in Metern, den sich jemand zur Sicherheit gibt. Der Messlauf weicht damit aus, wie die Spielerin den Markierungen am Boden ausweicht.
   */
  danger(x: number, z: number, margin: number): boolean {
    if (!this.enemy) return false;
    if (this.mode === 'gift') {
      const mouth = this.mouthAt();
      return this.inCone(x, z, mouth.x, mouth.z, this.heading, GIFT.arc + margin * 0.3, GIFT.reach + margin);
    }
    if (this.whipPhase === 1 || this.whipPhase === 2) {
      return this.inCone(x, z, this.whipX, this.whipZ, this.whipBearing, WHIP.arc + margin * 0.3, WHIP.reach + margin);
    }
    if (this.mode === 'warnen') return Math.hypot(x - this.lockX, z - this.lockZ) < DIG.radius + margin;
    return false;
  }

  /** Stellt den Trefferpunkt eines Gefallenen dorthin, wo sein Kopf ist: Dort fällt die Beute, auch wenn er sich gerade unter der Erde befand. */
  deathPoint(enemy: Enemy): void {
    enemy.x = this.hx;
    enemy.z = this.hz;
  }

  /** Nach dem Ende der Nacht: Er rührt sich nicht mehr vom Fleck, bleibt aber lebendig. */
  animate(dt: number): void {
    if (this.mode === 'dying') this.updateDying(dt);
  }

  // --- Erscheinen und Maße -----------------------------------------------------------------------------------------------

  private appear(player: Player, enemies: Enemies, threats: Threats): void {
    this.appeared = true;
    // Er kommt vom Rand des Sichtfelds, möglichst von innerhalb der Steinmale; der Rumpf liegt gestreckt hinter ihm.
    const distance = CONFIG.enemies.spawnRing.max;
    let x = 0;
    let z = 0;
    for (let attempt = 0; attempt < 12; attempt++) {
      const angle = this.random() * TAU;
      x = player.position.x + Math.cos(angle) * distance;
      z = player.position.z + Math.sin(angle) * distance;
      if (Math.hypot(x, z) < CONFIG.world.radius - 3) break;
    }
    this.enemy = enemies.summon(TYPE, x, z, this.plan.hp * this.hpFactor);
    this.layOut(x, z, Math.atan2(player.position.x - x, player.position.z - z));
    this.mode = 'jagen';
    this.giftIn = SPEC.first.gift;
    this.schwanzIn = SPEC.first.schwanz;
    this.grabenIn = SPEC.first.graben;
    this.breath = 0;
    this.spin = this.random() < 0.5 ? 1 : -1;
    this.flipIn = this.flipSeconds();
    this.dissolve.value = 0;
    this.group.visible = true;
    this.event = 'erschienen';
    audio.play('finsterlaeufer.erscheint', x, z);
    // Mit dem Erscheinen beginnt seine Aura; der Ring ist nur ihr Bild.
    threats.aura(x, z, SPEC.panzer.radius, SPEC.panzer.color);
  }

  /** Stellt Kopf und Spur neu auf: Der Rumpf liegt gerade hinter dem Kopf, entgegen seiner Blickrichtung. */
  private layOut(x: number, z: number, heading: number): void {
    this.hx = x;
    this.hz = z;
    this.hy = 0;
    this.rise = 0;
    this.heading = heading;
    this.trailHead = 0;
    this.trailCount = 0;
    const length = Math.ceil((this.layout.chain + 3) / SPACING);
    for (let k = length; k >= 1; k--) {
      this.pushTrail(x - Math.sin(heading) * k * SPACING, 0, z - Math.cos(heading) * k * SPACING);
    }
  }

  /** Rechnet die Maße des Rumpfes im Spiel aus der Datei; ohne Datei aus der Konfiguration (die Kugelkette des Platzhalters). */
  private measure(model: FinsterlaeuferModel | null): Layout {
    if (!model) {
      const count = 34;
      const mouth = 1.5;
      const chain = SPEC.length - mouth;
      const behind = new Float32Array(count);
      for (let j = 0; j < count; j++) behind[j] = ((count - 1 - j) / (count - 1)) * chain;
      return { count, scale: 1, behind, axis: TYPE.model.height * 0.4, chain, mouth, pivot: this.pivotOf(behind, chain) };
    }
    const count = model.bones.length;
    const scale = TYPE.model.height / model.height;
    const first = model.boneZ[0] ?? 0;
    const last = model.boneZ[count - 1] ?? 1;
    // Von der Schwanzspitze bis zu den Klauen soll er `SPEC.length` lang sein; der Hals samt Kopf hängt starr am letzten Knochen, also dehnt sich die Kette dazwischen.
    const headGap = model.front - last;
    const tailGap = first - (model.front - model.length);
    const stretch = (SPEC.length / scale - headGap - tailGap) / (last - first);
    const behind = new Float32Array(count);
    for (let j = 0; j < count; j++) behind[j] = (last - (model.boneZ[j] ?? last)) * scale * stretch;
    const chain = (last - first) * scale * stretch;
    return { count, scale, behind, axis: model.axis * scale, chain, mouth: headGap * scale, pivot: this.pivotOf(behind, chain) };
  }

  private pivotOf(behind: Float32Array, chain: number): number {
    const at = chain - WHIP.length;
    for (let j = 0; j < behind.length; j++) if ((behind[j] ?? 0) <= at) return j;
    return behind.length - 1;
  }

  private allocate(): void {
    const n = this.layout.count;
    this.sx = new Float32Array(n);
    this.sy = new Float32Array(n);
    this.sz = new Float32Array(n);
    this.px = new Float32Array(n);
    this.py = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.buildPlaceholder();
  }

  /** Ohne Modell steht an jedem Knochen eine Kugel; so ist er auch ohne Datei zu sehen und zu spielen. */
  private buildPlaceholder(): void {
    if (this.model) return;
    if (this.placeholder) {
      this.group.remove(this.placeholder);
      this.placeholder.dispose();
    }
    const radius = TYPE.model.height * 0.28;
    const mesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(radius, 12, 8),
      swallowedByFinsternis(new THREE.MeshStandardMaterial({ color: TYPE.color, roughness: 0.85 }), true),
      this.layout.count,
    );
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    this.placeholder = mesh;
    this.group.add(mesh);
  }

  // --- Verhalten ----------------------------------------------------------------------------------------------------------

  private act(dt: number, enemy: Enemy, player: Player, enemies: Enemies, threats: Threats, world: World): void {
    const dx = player.position.x - this.hx;
    const dz = player.position.z - this.hz;
    const distance = Math.hypot(dx, dz);
    const toPlayer = Math.atan2(dx, dz);
    let moved = 0;

    switch (this.mode) {
      case 'jagen': {
        if (distance > CONFIG.enemies.recycleDistance) {
          // Abgehängt: Wie jeder Gegner taucht er am Rand des Sichtfelds wieder aus dem Dunkel auf, den Rumpf gestreckt hinter sich.
          const back = CONFIG.enemies.spawnRing.max / distance;
          this.layOut(player.position.x - dx * back, player.position.z - dz * back, toPlayer);
          break;
        }
        moved = this.hunt(dt, enemy, distance, toPlayer, enemies.auren.factor('tempo', enemy), world);
        this.decide(player, threats, distance, toPlayer);
        this.advanceWhip(dt, enemy, player, threats);
        break;
      }

      case 'gift':
        this.updateGift(dt, enemy, player, threats, toPlayer);
        break;

      case 'schwanz':
        this.advanceWhip(dt, enemy, player, threats);
        break;

      case 'tauchen': {
        this.timer += dt;
        const u = Math.min(1, this.timer / DIG.dive);
        this.hy = -DIG.depth * smooth(u);
        this.turn(toPlayer, DIG.turnRate * dt);
        moved = this.advance(TYPE.speed * (1 + u) * dt, world);
        // Wo der Kopf den Boden verlässt, bleibt das Loch: Der Rumpf folgt hinein, und dort stäubt die Erde.
        if (this.holeLeft <= 0 && this.hy < -this.layout.axis) {
          this.holeX = this.hx;
          this.holeZ = this.hz;
          this.holeLeft = this.layout.chain / DIG.speed + 0.6;
          threats.earth(this.holeX, this.holeZ, 2.4, 0.7);
        }
        if (u >= 1) {
          this.mode = 'unterirdisch';
          this.timer = 0;
        }
        break;
      }

      case 'unterirdisch': {
        this.timer += dt;
        this.turn(toPlayer, DIG.turnRate * dt);
        moved = this.advance(DIG.speed * dt, world);
        // Er hält an, wenn er nah genug ist oder lange genug gelaufen ist; vorher muss der ganze Rumpf unter der Erde sein.
        const ready = distance < DIG.lock || this.timer >= DIG.track;
        if (ready && (this.buried || this.timer >= DIG.track + EXTRA_BURROW_SECONDS)) this.startWarn(player, threats);
        break;
      }

      case 'warnen': {
        this.timer += dt;
        // Der Kopf gleitet unter der Erde zum gemerkten Ort und kommt dort an, wenn der Boden aufbricht.
        const left = Math.max(dt, DIG.warn - (this.timer - dt));
        const k = Math.min(1, dt / left);
        const toX = this.lockX - this.hx;
        const toZ = this.lockZ - this.hz;
        if (Math.hypot(toX, toZ) > 0.6) this.heading = Math.atan2(toX, toZ);
        const fromX = this.hx;
        const fromZ = this.hz;
        this.hx += toX * k;
        this.hz += toZ * k;
        moved = Math.hypot(this.hx - fromX, this.hz - fromZ);
        this.travelled(moved);
        if (this.timer >= DIG.warn) this.startBurst(player, enemy, threats);
        break;
      }

      case 'ausbruch': {
        this.timer += dt;
        const u = Math.min(1, this.timer / DIG.burst);
        this.hy = burstHeight(u);
        moved = this.advance((DIG.carry / DIG.burst) * dt, world);
        if (u >= 1) {
          this.hy = 0;
          this.mode = 'jagen';
          this.grabenIn = DIG.cooldown;
          this.breath = SPEC.pause;
          threats.thud(this.hx, this.hz, 2.6);
          audio.play('finsterlaeufer.ausbruch', this.hx, this.hz);
        }
        break;
      }

      case 'dying':
        break;
    }

    // Beine und Wellen laufen mit seinem Tempo; steht er, erstarren sie sanft.
    this.gait += ((dt > 0 && moved / dt > 0.5 ? 1 : 0) - this.gait) * Math.min(1, dt * 6);
    this.gaitUniform.value = this.gait;
    this.rise += (this.riseTarget - this.rise) * Math.min(1, dt * 5);
    enemy.heading = this.heading;
  }

  /** Geht auf die Figur zu und kreist sie dann ein: Der Rumpf legt sich dabei in einem Bogen um sie, sodass auch das Ende in ihrer Nähe liegt. */
  private hunt(dt: number, enemy: Enemy, distance: number, toPlayer: number, rush: number, world: World): number {
    this.flipIn -= dt;
    if (this.flipIn <= 0) {
      this.spin = -this.spin;
      this.flipIn = this.flipSeconds();
    }
    const { ring, turnRate, slowFloor } = SPEC.jagd;
    // Weit weg: geradeaus auf sie zu. Am Ring: quer dazu. Näher als der Ring: von ihr fort, bis er wieder auf den Ring kommt.
    const t = Math.min(1, Math.max(-1, (distance - ring) / (ring * 0.8)));
    this.turn(toPlayer + this.spin * (Math.PI / 2) * (1 - t), turnRate * dt);
    const speed = TYPE.speed * slowFactor(enemy.status, slowFloor) * rush;
    return this.advance(speed * dt, world);
  }

  /** Wählt den nächsten Angriff, wenn er bereit ist. */
  private decide(player: Player, threats: Threats, distance: number, toPlayer: number): void {
    if (this.breath > 0 || this.whipPhase !== 0) return;
    const facing = Math.abs(wrap(toPlayer - this.heading));
    const pivot = this.layout.pivot;
    const pivotDistance = Math.hypot(player.position.x - (this.sx[pivot] ?? 0), player.position.z - (this.sz[pivot] ?? 0));
    // Beim Einkreisen blickt er quer zur Figur (rund 90 Grad): Zum Hauchen dreht er sich im Ausholen zu ihr, nur im Rücken darf sie nicht stehen.
    if (this.giftIn <= 0 && distance < GIFT.trigger && facing < GIFT_MAX_FACING) this.startGift(threats);
    else if (this.schwanzIn <= 0 && pivotDistance < WHIP.trigger) this.startWhip(player, threats);
    else if (this.grabenIn <= 0 && distance > DIG.minDistance) this.startDig(threats);
  }

  // Gifthauch ----------------------------------------------------------------------------------------------------------

  private startGift(threats: Threats): void {
    this.mode = 'gift';
    this.timer = 0;
    this.tickIn = 0;
    this.riseTarget = 1;
    const mouth = this.mouthAt();
    this.cone = threats.cone(mouth.x, mouth.z, this.heading, GIFT.arc, GIFT.reach);
    audio.play('finsterlaeufer.gift', this.hx, this.hz);
  }

  private updateGift(dt: number, enemy: Enemy, player: Player, threats: Threats, toPlayer: number): void {
    this.timer += dt;
    const windingUp = this.timer < GIFT.windup;
    // Beim Ausholen dreht er sich rasch zur Figur (auch aus der Quere); danach folgt der Kegel ihr nur noch langsam: Sie muss sich bewegen.
    this.turn(toPlayer, (windingUp ? SPEC.jagd.turnRate * 2 : GIFT.follow) * dt);
    const mouth = this.mouthAt();
    const cone = this.cone;
    if (cone) threats.moveCone(cone, mouth.x, mouth.z, this.heading, windingUp ? 0.45 + 0.4 * (this.timer / GIFT.windup) : 1);
    threats.poisonBreath(mouth.x, mouth.z, this.heading, GIFT.arc, GIFT.reach, dt, windingUp ? 0.15 : 1);
    if (!windingUp) {
      this.tickIn -= dt;
      if (this.tickIn <= 0) {
        this.tickIn += GIFT.tick;
        if (this.inSector(player, mouth.x, mouth.z, this.heading, GIFT.arc, GIFT.reach)) {
          // Das Gift trifft im Takt; jeder Stoß zählt, auch innerhalb der Schonfrist (sie ist für das Gedränge der Horde).
          player.hurt(GIFT.damage * dealtFactor(enemy.status), false, true, enemy, true);
        }
      }
    }
    if (this.timer >= GIFT.windup + GIFT.seconds) {
      this.releaseCone(threats);
      this.riseTarget = 0;
      this.mode = 'jagen';
      this.giftIn = GIFT.cooldown;
      this.breath = SPEC.pause;
    }
  }

  // Peitschender Schwanz -----------------------------------------------------------------------------------------------

  private startWhip(player: Player, threats: Threats): void {
    const pivot = this.layout.pivot;
    this.whipX = this.sx[pivot] ?? this.hx;
    this.whipZ = this.sz[pivot] ?? this.hz;
    this.whipBearing = Math.atan2(player.position.x - this.whipX, player.position.z - this.whipZ);
    // Der Schwanz holt auf der einen Seite aus und schlägt zur anderen durch; welche, entscheidet der Zufall.
    const side = this.random() < 0.5 ? 1 : -1;
    this.whipStart = this.whipBearing - (side * WHIP.arc) / 2;
    this.whipEnd = this.whipBearing + (side * WHIP.arc) / 2;
    this.whipPhase = 1;
    this.whipT = 0;
    this.whipHit = false;
    this.mode = 'schwanz';
    threats.arc(this.whipX, this.whipZ, this.whipBearing, WHIP.arc, WHIP.reach, WHIP.windup);
    audio.play('finsterlaeufer.schwanz-holt-aus', this.whipX, this.whipZ);
  }

  /** Lässt den Schwanzschlag fortschreiten: Ausholen und Schlag mit stehendem Kopf, das Zurückrollen im Gehen. */
  private advanceWhip(dt: number, enemy: Enemy, player: Player, threats: Threats): void {
    if (this.whipPhase === 0) return;
    this.whipT += dt;
    if (this.whipPhase === 1 && this.whipT >= WHIP.windup) {
      this.whipPhase = 2;
      this.whipT = 0;
      audio.play('finsterlaeufer.schwanz', this.whipX, this.whipZ);
    }
    if (this.whipPhase === 2) {
      if (!this.whipHit && this.whipT >= WHIP.sweep * WHIP_HIT_AT) {
        this.whipHit = true;
        if (this.inSector(player, this.whipX, this.whipZ, this.whipBearing, WHIP.arc, WHIP.reach)) {
          player.hurt(WHIP.damage * dealtFactor(enemy.status), false, true, enemy);
        }
        threats.thud(this.whipX + Math.sin(this.whipBearing) * WHIP.reach * 0.7, this.whipZ + Math.cos(this.whipBearing) * WHIP.reach * 0.7, 2.2);
      }
      // Die Spitze eilt dem Rest nach (`lag` Sekunden je Meter): Der Schwanz biegt sich im Schlag.
      const tip = WHIP.length * WHIP.lag;
      if (this.whipT >= WHIP.sweep + tip) {
        this.whipPhase = 3;
        this.whipT = 0;
        this.mode = 'jagen';
        this.schwanzIn = WHIP.cooldown;
        this.breath = Math.max(this.breath, SPEC.pause + WHIP.recover);
      }
    } else if (this.whipPhase === 3 && this.whipT >= WHIP.recover) {
      this.whipPhase = 0;
    }
  }

  // Untergraben --------------------------------------------------------------------------------------------------------

  private startDig(threats: Threats): void {
    this.mode = 'tauchen';
    this.timer = 0;
    this.holeLeft = 0;
    this.event = 'graben';
    this.moundTime = 0;
    audio.play('finsterlaeufer.graben', this.hx, this.hz);
    threats.earth(this.hx, this.hz, 2.2, 0.5);
  }

  /** Der Hügel hält an: Der Ort der Figur gilt, der Boden kündigt den Ausbruch dort an. */
  private startWarn(player: Player, threats: Threats): void {
    this.mode = 'warnen';
    this.timer = 0;
    this.lockX = player.position.x;
    this.lockZ = player.position.z;
    threats.marker(this.lockX, this.lockZ, DIG.radius, DIG.warn);
  }

  private startBurst(player: Player, enemy: Enemy, threats: Threats): void {
    this.mode = 'ausbruch';
    this.timer = 0;
    this.hx = this.lockX;
    this.hz = this.lockZ;
    threats.earth(this.hx, this.hz, DIG.radius);
    audio.play('finsterlaeufer.ausbruch', this.hx, this.hz);
    if (Math.hypot(player.position.x - this.hx, player.position.z - this.hz) <= DIG.radius + CONFIG.player.radius * 0.5) {
      player.hurt(DIG.damage * dealtFactor(enemy.status), false, true, enemy);
    }
  }

  // --- Bewegung des Kopfes und Spur ---------------------------------------------------------------------------------------

  private flipSeconds(): number {
    const [from, to] = SPEC.jagd.flip;
    return from + (to - from) * this.random();
  }

  private turn(target: number, maxStep: number): void {
    const delta = wrap(target - this.heading);
    this.heading += Math.min(maxStep, Math.max(-maxStep, delta));
  }

  /** Schiebt den Kopf `step` Meter in Blickrichtung; über der Erde stoßen Felsen und Bäume ihn zur Seite. Gibt zurück, wie weit er kam. */
  private advance(step: number, world: World): number {
    if (step <= 0) return 0;
    const p = this.point;
    p.x = this.hx + Math.sin(this.heading) * step;
    p.z = this.hz + Math.cos(this.heading) * step;
    if (this.hy > -0.5) {
      world.resolve(p, TYPE.radius * 0.7);
    } else {
      // Unter der Erde stört nichts, nur der Rand der Welt.
      const limit = CONFIG.world.radius - 2;
      const out = Math.hypot(p.x, p.z);
      if (out > limit) {
        p.x *= limit / out;
        p.z *= limit / out;
      }
    }
    const moved = Math.hypot(p.x - this.hx, p.z - this.hz);
    this.hx = p.x;
    this.hz = p.z;
    this.travelled(moved);
    return moved;
  }

  /** Die Beine laufen so weit, wie er kommt, aber nie so schnell, dass es nur noch flimmert (im Hügel rast er mit 12 m/s). */
  private travelled(moved: number): void {
    this.walk = (this.walk + (Math.min(moved, 0.4) / SPEC.beine.stride) * TAU) % (TAU * 64);
    this.walkUniform.value = this.walk;
  }

  private pushTrail(x: number, y: number, z: number): void {
    this.trailHead = (this.trailHead + 1) % CAPACITY;
    this.trailX[this.trailHead] = x;
    this.trailY[this.trailHead] = y;
    this.trailZ[this.trailHead] = z;
    this.trailCount = Math.min(CAPACITY, this.trailCount + 1);
  }

  /** Legt einen neuen Punkt in die Spur, sobald der Kopf `SPACING` Meter von dem letzten fort ist. */
  private record(): void {
    if (this.trailCount > 0) {
      const dx = this.hx - (this.trailX[this.trailHead] ?? 0);
      const dy = this.hy - (this.trailY[this.trailHead] ?? 0);
      const dz = this.hz - (this.trailZ[this.trailHead] ?? 0);
      if (dx * dx + dy * dy + dz * dz < SPACING * SPACING) return;
    }
    this.pushTrail(this.hx, this.hy, this.hz);
  }

  /** Setzt jeden Knochen auf die Spur: den Kopf an den Anfang, jeden weiteren `behind` Meter weiter zurück. */
  private sampleChain(): void {
    const { count, behind } = this.layout;
    let ax = this.hx;
    let ay = this.hy;
    let az = this.hz;
    let bx = ax;
    let by = ay;
    let bz = az;
    let next = 0;
    let covered = 0;
    let segment = 0;
    for (let j = count - 1; j >= 0; j--) {
      const d = behind[j] ?? 0;
      while (covered + segment < d && next < this.trailCount) {
        covered += segment;
        ax = bx;
        ay = by;
        az = bz;
        const index = (this.trailHead - next + CAPACITY) % CAPACITY;
        bx = this.trailX[index] ?? 0;
        by = this.trailY[index] ?? 0;
        bz = this.trailZ[index] ?? 0;
        next++;
        segment = Math.hypot(bx - ax, by - ay, bz - az);
      }
      const t = segment > 1e-6 ? Math.min(1, Math.max(0, (d - covered) / segment)) : 1;
      this.sx[j] = ax + (bx - ax) * t;
      this.sy[j] = ay + (by - ay) * t;
      this.sz[j] = az + (bz - az) * t;
    }
  }

  // --- Haltung und Zeichnen -----------------------------------------------------------------------------------------------

  /** Rechnet die Haltung aller Knochen: Spur, Schlängeln, aufgerichteter Hals, Schwanzschlag; dann setzt es Knochen oder Kugeln. */
  private solve(dt: number, player: Player | null): void {
    const L = this.layout;
    const n = L.count;
    const { sx, sy, sz, px, py, pz } = this;
    const { behind } = L;
    this.record();
    this.sampleChain();

    const wave = SPEC.schlaengeln;
    this.wavePhase = (this.wavePhase + dt * TAU * wave.waveSpeed * this.gait) % (TAU * 64);
    const amplitude = wave.wave * this.gait;
    // Wer erschlagen wurde, taucht aus der Erde auf und liegt am Boden.
    const surface = this.mode === 'dying' ? 1 - smooth(this.timer / SURFACE_SECONDS) : 1;

    for (let j = 0; j < n; j++) {
      const d = behind[j] ?? 0;
      let x = sx[j] ?? 0;
      let z = sz[j] ?? 0;
      if (amplitude > 0.001) {
        // Quer zur Spur, am Kopf null, nach hinten stärker.
        const a = Math.min(n - 1, j + 1);
        const b = Math.max(0, j - 1);
        const tx = (sx[a] ?? 0) - (sx[b] ?? 0);
        const tz = (sz[a] ?? 0) - (sz[b] ?? 0);
        const length = Math.hypot(tx, tz);
        if (length > 1e-4) {
          const side = amplitude * smooth(d / 4) * Math.sin((TAU * d) / wave.waveLength - this.wavePhase);
          x += (tz / length) * side;
          z -= (tx / length) * side;
        }
      }
      // Beim Gifthauch richtet sich der Kopf samt Hals auf; der Rumpf dahinter bleibt am Boden.
      const lift = this.rise * GIFT.lift * Math.max(0, 1 - d / RISE_LENGTH) ** 2;
      px[j] = x;
      pz[j] = z;
      py[j] = L.axis + (sy[j] ?? 0) * surface + lift;
    }
    if (this.whipPhase !== 0) this.bendTail();
    this.pose();
    if (player && this.enemy) this.findHitPoint(player);
  }

  /**
   * Der Schwanzschlag: Die Knochen hinter dem Angelpunkt verlassen die Spur und stehen auf Strahlen um den Angelpunkt (gerade, wie eine Peitsche): Beim
   * Ausholen drehen sie sich zur Startseite des Bogens, im Schlag fährt jeder mit etwas Verzug durch, danach rollen sie zur Spur zurück.
   */
  private bendTail(): void {
    const L = this.layout;
    const { sx, sz, px, py, pz } = this;
    const { behind, pivot } = L;
    const cx = sx[pivot] ?? 0;
    const cz = sz[pivot] ?? 0;
    const base = behind[pivot] ?? 0;
    let blend = 1;
    let lift = 1;
    if (this.whipPhase === 1) {
      blend = smooth(this.whipT / WHIP.windup);
      lift = blend;
    } else if (this.whipPhase === 2) {
      // Im Schlag schlägt der Schwanz auf den Boden: Er hebt sich nur zu Beginn.
      lift = 1 - 0.65 * smooth(this.whipT / WHIP.sweep);
    } else {
      blend = 1 - smooth(this.whipT / WHIP.recover);
      lift = 0.35 * blend;
    }
    for (let j = 0; j < pivot; j++) {
      const r = (behind[j] ?? 0) - base;
      let angle = this.whipEnd;
      if (this.whipPhase === 1) {
        const rest = Math.atan2((sx[j] ?? 0) - cx, (sz[j] ?? 0) - cz);
        angle = rest + wrap(this.whipStart - rest) * blend;
      } else if (this.whipPhase === 2) {
        const s = smooth((this.whipT - WHIP.lag * r) / WHIP.sweep);
        angle = this.whipStart + (this.whipEnd - this.whipStart) * s;
      }
      const x = cx + Math.sin(angle) * r;
      const z = cz + Math.cos(angle) * r;
      px[j] = (px[j] ?? 0) + (x - (px[j] ?? 0)) * blend;
      pz[j] = (pz[j] ?? 0) + (z - (pz[j] ?? 0)) * blend;
      py[j] = (py[j] ?? 0) + WHIP.lift * lift * (r / WHIP.length) ** 2;
    }
  }

  /** Setzt jeden Knochen (oder jede Kugel) auf seinen Ort und dreht ihn in Richtung des Rumpfes; oben bleibt oben. */
  private pose(): void {
    const L = this.layout;
    const n = L.count;
    const { px, py, pz } = this;
    for (let j = 0; j < n; j++) {
      // Richtung des Rumpfes an diesem Knochen aus seinen Nachbarn.
      const a = Math.min(n - 1, j + 1);
      const b = Math.max(0, j - 1);
      let fx = (px[a] ?? 0) - (px[b] ?? 0);
      let fy = (py[a] ?? 0) - (py[b] ?? 0);
      let fz = (pz[a] ?? 0) - (pz[b] ?? 0);
      if (j === n - 1) {
        // Der Kopf blickt dorthin, wohin er sich gedreht hat; nur die Neigung (aufgerichtet, tauchend, springend) stammt vom Rumpf.
        const horizontal = Math.max(Math.hypot(fx, fz), 0.05);
        const pitch = Math.atan2(fy, horizontal);
        fx = Math.sin(this.heading) * Math.cos(pitch);
        fz = Math.cos(this.heading) * Math.cos(pitch);
        fy = Math.sin(pitch);
      }
      const length = Math.hypot(fx, fy, fz) || 1;
      fx /= length;
      fy /= length;
      fz /= length;
      // Quer = oben × vorn (waagerecht); ist er fast senkrecht, gilt die Blickrichtung des Kopfes.
      let rx = fz;
      let rz = -fx;
      let rl = Math.hypot(rx, rz);
      if (rl < 1e-3) {
        rx = Math.cos(this.heading);
        rz = -Math.sin(this.heading);
        rl = 1;
      }
      rx /= rl;
      rz /= rl;
      this.axisX.set(rx, 0, rz);
      this.axisZ.set(fx, fy, fz);
      this.axisY.crossVectors(this.axisZ, this.axisX);
      this.basis.makeBasis(this.axisX, this.axisY, this.axisZ);
      this.spin4.setFromRotationMatrix(this.basis);
      this.spot.set(px[j] ?? 0, py[j] ?? 0, pz[j] ?? 0);
      const bone = this.model?.bones[j];
      if (bone) {
        // Die Achse des Rumpfes liegt in der Datei auf y = 0: Der Knochen sitzt genau auf ihr.
        bone.position.copy(this.spot);
        bone.quaternion.copy(this.spin4);
        bone.scale.setScalar(L.scale);
      } else if (this.placeholder) {
        this.placeholder.setMatrixAt(j, this.matrix.compose(this.spot, this.spin4, this.one));
      }
    }
    if (this.placeholder) this.placeholder.instanceMatrix.needsUpdate = true;
  }

  /** Der Trefferpunkt: das Stück des Rumpfes über der Erde, das der Figur am nächsten ist; ist keins zu sehen, liegt er außer Reichweite. */
  private findHitPoint(player: Player): void {
    const L = this.layout;
    let best = -1;
    let bestDistance = Infinity;
    for (let j = 0; j < L.count; j++) {
      if ((this.py[j] ?? 0) - L.axis < BURIED) continue;
      const distance = Math.hypot((this.px[j] ?? 0) - player.position.x, (this.pz[j] ?? 0) - player.position.z);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = j;
      }
    }
    this.buried = best < 0;
    this.hit = best < 0 ? null : best;
  }

  /** Überträgt den Trefferpunkt auf den Eintrag in der Horde. */
  private syncEnemy(enemy: Enemy): void {
    const j = this.hit;
    if (j === null) {
      enemy.x = HIDDEN;
      enemy.z = HIDDEN;
    } else {
      enemy.x = this.px[j] ?? this.hx;
      enemy.z = this.pz[j] ?? this.hz;
    }
  }

  // --- Hügel, Zerfall, Hilfen ---------------------------------------------------------------------------------------------

  /** Der Hügel über dem Kopf, solange er unter der Erde läuft, und die Erde, die am Loch stäubt. */
  private updateMound(dt: number, threats: Threats): void {
    const underground = this.mode === 'unterirdisch' || this.mode === 'warnen' || (this.mode === 'tauchen' && this.hy < -1);
    this.moundGrow += ((underground ? 1 : 0) - this.moundGrow) * Math.min(1, dt * 7);
    const visible = this.moundGrow > 0.02 && this.enemy !== null;
    this.mound.visible = visible;
    if (visible) {
      this.moundTime += dt;
      const wobble = 1 + 0.1 * Math.sin(this.moundTime * 15);
      this.mound.position.set(this.hx, -0.1, this.hz);
      this.mound.scale.set(1.8 * this.moundGrow, 0.8 * this.moundGrow * wobble, 1.8 * this.moundGrow);
      if (this.mode === 'unterirdisch' || this.mode === 'tauchen') threats.mound(this.hx, this.hz, dt);
    }
    if (this.holeLeft > 0) {
      this.holeLeft -= dt;
      threats.mound(this.holeX, this.holeZ, dt, 16);
    }
  }

  private updateDying(dt: number): void {
    this.timer += dt;
    this.gait = Math.max(0, this.gait - dt * 4);
    this.gaitUniform.value = this.gait;
    this.rise = Math.max(0, this.rise - dt * 4);
    this.hy = 0;
    this.solve(dt, null);
    this.dissolve.value = Math.min(1, Math.max(0, (this.timer - SURFACE_SECONDS) / DISSOLVE_SECONDS));
    if (this.timer < SURFACE_SECONDS + DISSOLVE_SECONDS) return;
    this.group.visible = false;
    this.mode = 'jagen';
  }

  private releaseCone(threats: Threats): void {
    if (!this.cone) return;
    threats.releaseCone(this.cone);
    this.cone = null;
  }

  /** Das Maul: die Spitze der Klauen am Boden, vor dem Kopf. */
  private mouthAt(): { x: number; z: number } {
    const reach = this.layout.mouth;
    this.mouth.x = this.hx + Math.sin(this.heading) * reach;
    this.mouth.z = this.hz + Math.cos(this.heading) * reach;
    return this.mouth;
  }

  /** Steht die Figur im Kegel (oder Bogen) um (x, z) in Richtung `angle`, `width` Radiant weit und `reach` Meter tief? Die halbe Breite der Figur ist Nachsicht. */
  private inSector(player: Player, x: number, z: number, angle: number, width: number, reach: number): boolean {
    return this.inCone(player.position.x, player.position.z, x, z, angle, width, reach);
  }

  /** Dasselbe für einen beliebigen Punkt (px, pz). */
  private inCone(px: number, pz: number, x: number, z: number, angle: number, width: number, reach: number): boolean {
    const dx = px - x;
    const dz = pz - z;
    const distance = Math.hypot(dx, dz);
    const slack = CONFIG.player.radius * 0.5;
    if (distance > reach + slack) return false;
    if (distance < slack) return true;
    return Math.abs(wrap(Math.atan2(dx, dz) - angle)) <= width / 2 + Math.atan2(slack, distance);
  }

  /** Ein Treffer lässt ihn kurz aufleuchten, wie die Horde. */
  private setGlow(amount: number): void {
    const glow = amount * 0.3;
    if (this.model) for (const material of this.model.materials) material.emissive.setScalar(glow);
    else if (this.placeholder) (this.placeholder.material as THREE.MeshStandardMaterial).emissive.setScalar(glow);
  }
}
