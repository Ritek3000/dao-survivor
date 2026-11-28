/**
 * Der Schwarm des Krähenkönigs (Krähenwelle): ein fester Vorrat von Krähen in einem Instanznetz, im Kampf entsteht nichts Neues.
 *
 * Eine Welle fliegt in einer Bahn (`Threats.lane`), die der Boden vorher ankündigt: Die Krähen starten gestaffelt in mehreren Reihen, die mittleren
 * zuerst, die äußeren etwas später (die Front wölbt sich wie eine Welle), und schlängeln sich seitlich und auf und ab durch die Bahn. Wen eine Krähe
 * im Flug streift, der erleidet einmal je Welle Schaden; wer die Bahn rechtzeitig verlässt, bleibt heil. Die Zahlen stehen in `CONFIG.kraehenkoenig.welle`.
 *
 * Das Flattern ist nicht im Netz, sondern im Shader: Die Flügelspitzen (Eckpunkte mit weitem Abstand von der Mitte) schlagen auf und ab, jede Krähe
 * in ihrem eigenen Takt (`gl_InstanceID`).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CONFIG } from '../config';
import type { Random } from '../core/random';
import { extendShader, swallowedByFinsternis } from './darkness';
import type { Enemy } from './enemies';
import type { Player } from './player';

const SPEC = CONFIG.kraehenkoenig.welle;
/** So viele Krähen gibt es höchstens zugleich; bei Überlauf fällt eine neue aus. Reicht für zwei Wellen übereinander. */
const CAPACITY = 64;
/** So viele Wellen laufen höchstens zugleich (jede merkt sich, ob sie die Figur schon getroffen hat). */
const WAVES = 4;
/** Höhe, in der die Krähen die Hand des Königs verlassen, und Meter, auf denen sie auf ihre Flughöhe sinken. */
const START_HEIGHT = 2.2;
const SETTLE = 4;
/** Krähen fliegen zwischen diesen Höhen über dem Boden (Meter); die Figur wird bis `HIT_HEIGHT` getroffen. */
const FLY_HEIGHT = [0.8, 1.7] as const;
const HIT_HEIGHT = 2.3;
/** Seitliches Schlängeln: Ausschlag in Metern und Meter je Wellenlänge-Radiant. */
const SWAY = 0.4;
const SWAY_RATE = 0.55;
/** Auf und ab: Ausschlag in Metern. */
const BOB = 0.25;
/** Abstand der Reihen in Sekunden, und wie viel später die äußersten einer Reihe starten als die mittleren. */
const ROW_GAP = 0.17;
const EDGE_LAG = 0.3;
/** Seitlicher Abstand zum Rand der Bahn, damit auch die äußeren Krähen mit ihrem Ausschlag noch darin bleiben. */
const EDGE_MARGIN = 0.9;
const FLAP_RATE = 24;

interface Wave {
  /** Wie viele Krähen dieser Welle noch fliegen; 0 = der Platz ist frei. */
  live: number;
  /** Hat sie die Figur schon getroffen? Einmal je Welle. */
  hit: boolean;
  owner: Enemy | null;
}

interface Crow {
  active: boolean;
  /** Sekunden bis zum Start; davor ist die Krähe unsichtbar. */
  delay: number;
  /** Ort des Königs beim Start und Richtung der Bahn (Einheitsvektor) samt ihrer Seite. */
  ox: number;
  oz: number;
  dx: number;
  dz: number;
  /** Seitliche Lage in der Bahn, Flughöhe und Phase von Schlängeln und Flattern. */
  lat: number;
  height: number;
  phase: number;
  /** Geflogene Meter. */
  along: number;
  /** Lage im letzten Bild. */
  x: number;
  y: number;
  z: number;
  yaw: number;
  roll: number;
  wave: Wave | null;
}

/** Eine Krähe aus Körper, Kopf, Schnabel, Schwanz und zwei Flügeln, Blick nach +Z, etwa 0,5 m lang und 1,1 m breit. */
function crowGeometry(): THREE.BufferGeometry {
  const body = new THREE.SphereGeometry(0.11, 8, 6);
  body.scale(1, 0.9, 2.2);
  const head = new THREE.SphereGeometry(0.07, 6, 5);
  head.translate(0, 0.05, 0.27);
  const beak = new THREE.ConeGeometry(0.035, 0.16, 5);
  beak.rotateX(Math.PI / 2);
  beak.translate(0, 0.045, 0.4);
  const tail = new THREE.BoxGeometry(0.13, 0.015, 0.24);
  tail.translate(0, 0, -0.34);
  const parts: THREE.BufferGeometry[] = [body, head, beak, tail];
  for (const side of [-1, 1]) {
    // Flach in der Waagerechten, von der Schulter nach außen: vier Streifen, damit der Schlag den Flügel biegt.
    const wing = new THREE.PlaneGeometry(0.5, 0.3, 4, 1);
    wing.rotateX(-Math.PI / 2);
    wing.translate(side * 0.33, 0, -0.04);
    parts.push(wing);
  }
  const merged = mergeGeometries(parts.map((part) => part.toNonIndexed()));
  for (const part of parts) part.dispose();
  return merged;
}

export class Kraehen {
  readonly group = new THREE.Group();
  /** Wie oft der Schwarm die Figur seit dem Start dieser Nacht getroffen hat; der Messlauf liest es. */
  hits = 0;
  private readonly pool: Crow[] = [];
  private readonly waves: Wave[] = [];
  private readonly mesh: THREE.InstancedMesh;
  private readonly pose = new THREE.Object3D();
  private readonly time = { value: 0 };
  /** Wie viele Instanzen im letzten Bild gezeichnet wurden; reicht für das Aufräumen, wenn nichts mehr fliegt. */
  private drawn = 0;

  constructor() {
    // Fast schwarz mit einem Hauch Violett im Eigenlicht: Im Dunkel der Nacht sind sie als Schwarm zu sehen und doch kein Licht.
    const material = swallowedByFinsternis(
      new THREE.MeshStandardMaterial({ color: 0x17151f, roughness: 0.65, emissive: 0x2a2146, emissiveIntensity: 0.9, side: THREE.DoubleSide }),
      true,
    );
    extendShader(material, 'kraehen', (shader) => {
      shader.uniforms.uCrowTime = this.time;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uCrowTime;')
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `#include <begin_vertex>
          // Nur die Flügel schlagen: je weiter von der Mitte, desto höher der Ausschlag; jede Krähe hat ihren eigenen Takt.
          float wingReach = max(0.0, abs(position.x) - 0.08);
          transformed.y += wingReach * 1.5 * sin(uCrowTime * ${FLAP_RATE.toFixed(1)} + float(gl_InstanceID) * 1.7);`,
        );
    });
    this.mesh = new THREE.InstancedMesh(crowGeometry(), material, CAPACITY);
    this.mesh.count = 0;
    // Die Instanzen bewegen sich, die einmal berechnete Hüllkugel wäre falsch.
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.pose.rotation.order = 'YXZ';
    this.group.add(this.mesh);
    for (let i = 0; i < CAPACITY; i++) {
      this.pool.push({
        active: false,
        delay: 0,
        ox: 0,
        oz: 0,
        dx: 0,
        dz: 1,
        lat: 0,
        height: 1,
        phase: 0,
        along: 0,
        x: 0,
        y: 0,
        z: 0,
        yaw: 0,
        roll: 0,
        wave: null,
      });
    }
    for (let i = 0; i < WAVES; i++) this.waves.push({ live: 0, hit: false, owner: null });
  }

  reset(): void {
    for (const crow of this.pool) {
      crow.active = false;
      crow.wave = null;
    }
    for (const wave of this.waves) {
      wave.live = 0;
      wave.owner = null;
    }
    this.hits = 0;
    this.mesh.count = 0;
    this.drawn = 0;
  }

  /** Wie viele Krähen fliegen gerade (auch die noch wartenden). */
  get live(): number {
    let n = 0;
    for (const crow of this.pool) if (crow.active) n++;
    return n;
  }

  /**
   * Schickt eine Welle von (x, z) aus in Richtung `heading` (0 zeigt nach +Z): `SPEC.crows` Krähen in `SPEC.rows` Reihen. `random` würfelt Höhe und
   * Takt der einzelnen Krähe; die Bahn selbst steht fest.
   */
  launch(owner: Enemy | null, x: number, z: number, heading: number, random: Random): void {
    const wave = this.waves.find((candidate) => candidate.live === 0);
    if (!wave) return;
    wave.hit = false;
    wave.owner = owner;
    const dx = Math.sin(heading);
    const dz = Math.cos(heading);
    // Die Seite der Bahn: nach rechts, vom König aus gesehen.
    const sx = dz;
    const sz = -dx;
    const perRow = Math.ceil(SPEC.crows / SPEC.rows);
    const half = SPEC.width / 2 - EDGE_MARGIN;
    for (let i = 0; i < SPEC.crows; i++) {
      const crow = this.take();
      if (!crow) break;
      const row = Math.floor(i / perRow);
      const column = i % perRow;
      const lat = ((column + 0.5) / perRow - 0.5) * 2 * half + (random() - 0.5) * 0.3;
      // Die Front wölbt sich: Die mittleren Krähen starten zuerst, die äußeren etwas später.
      const edge = Math.min(1, Math.abs(lat) / (SPEC.width / 2));
      crow.delay = row * ROW_GAP + (1 - Math.cos((Math.PI / 2) * edge)) * EDGE_LAG + random() * 0.05;
      crow.ox = x + dx * 1.2;
      crow.oz = z + dz * 1.2;
      crow.dx = dx;
      crow.dz = dz;
      crow.lat = lat;
      crow.height = FLY_HEIGHT[0] + random() * (FLY_HEIGHT[1] - FLY_HEIGHT[0]);
      crow.phase = random() * Math.PI * 2;
      crow.along = 0;
      crow.yaw = heading;
      crow.roll = 0;
      crow.wave = wave;
      wave.live++;
      // Bis zum Start sitzt sie beim König; sichtbar wird sie erst, wenn `delay` abgelaufen ist.
      crow.x = crow.ox + sx * lat;
      crow.y = START_HEIGHT;
      crow.z = crow.oz + sz * lat;
    }
  }

  update(dt: number, player: Player): void {
    this.time.value += dt;
    let any = false;
    const p = player.position;
    for (const crow of this.pool) {
      if (!crow.active) continue;
      any = true;
      if (crow.delay > 0) {
        crow.delay -= dt;
        continue;
      }
      crow.along += SPEC.speed * dt;
      if (crow.along > SPEC.length) {
        this.retire(crow);
        continue;
      }
      // Die Bahn steht, die Krähe schlängelt sich darin: Sie weicht auf und ab und nach beiden Seiten aus.
      const wiggle = crow.along * SWAY_RATE + crow.phase;
      const side = crow.lat + Math.sin(wiggle) * SWAY;
      const settle = Math.max(0, 1 - crow.along / SETTLE);
      crow.x = crow.ox + crow.dx * crow.along + crow.dz * side;
      crow.z = crow.oz + crow.dz * crow.along - crow.dx * side;
      crow.y = crow.height + Math.sin(crow.along * 0.9 + crow.phase) * BOB + (START_HEIGHT - crow.height) * settle * settle;
      // Sie blickt in Flugrichtung, ein wenig zur Seite geneigt, wohin sie gerade schlängelt.
      const slope = Math.cos(wiggle) * SWAY * SWAY_RATE;
      crow.yaw = Math.atan2(crow.dx + crow.dz * slope, crow.dz - crow.dx * slope);
      crow.roll = -Math.cos(wiggle) * 0.35;
      const wave = crow.wave;
      if (wave && !wave.hit && crow.y < HIT_HEIGHT && Math.hypot(p.x - crow.x, p.z - crow.z) <= SPEC.radius) {
        wave.hit = true;
        this.hits++;
        // Angekündigt (die Bahn lag am Boden) und ein Fernangriff.
        player.hurt(SPEC.damage, false, true, wave.owner, true);
      }
    }
    if (any || this.drawn > 0) this.write();
  }

  private take(): Crow | null {
    for (const crow of this.pool) {
      if (crow.active) continue;
      crow.active = true;
      return crow;
    }
    return null;
  }

  private retire(crow: Crow): void {
    crow.active = false;
    if (crow.wave) crow.wave.live--;
    crow.wave = null;
  }

  /** Schreibt die Lage aller sichtbaren Krähen ins Instanznetz. */
  private write(): void {
    const pose = this.pose;
    let count = 0;
    for (const crow of this.pool) {
      if (!crow.active || crow.delay > 0) continue;
      pose.position.set(crow.x, crow.y, crow.z);
      pose.rotation.set(0, crow.yaw, crow.roll);
      pose.scale.setScalar(1);
      pose.updateMatrix();
      this.mesh.setMatrixAt(count++, pose.matrix);
    }
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.drawn = count;
  }
}
