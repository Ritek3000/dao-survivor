"""
Bereitet das Meshy-Modell des Kraehenkoenigs (Zwischenboss) fuer das Spiel auf: kleinere Texturen und zwei neue Animationen.

Die Meshy-Datei (Autorig "SmartRig", 75 Knochen) ist 18 MB gross, fast alles davon sind drei 2048er-PNG-Texturen. Sie bringt fuenf Clips
mit: Walking, Running, Charged_Upward_Slash (der Krallenhieb), Skill_03 (die Kraehenwelle) und Dead. Es fehlen:

  Stehen       eine ruhige Schleife zum Stehen (3,2 s): Atmen, Schultern, und der Kopf zuckt ab und zu zur Seite, wie bei einem Raben.
               Das Spiel misst die Hoehe der Figur in dieser Haltung; ohne den Clip wuerde sie in der Laufhaltung gemessen.
  Kraehenruf   der Ruf (1,8 s): Er holt aus, wirft den Kopf in den Nacken, reisst die Arme wie Fluegel nach oben und aussen
               und zittert, dann faellt er zurueck. Der Ruf erschallt bei RUF_ZEITPUNKT (siehe unten und `CONFIG.kraehenkoenig`).

Beide Clips entstehen hier aus Zahlen, nicht in Blender: Fuer jeden Zeitpunkt steht eine Drehung je Knochen um eine Achse der Welt
(x = zur linken Seite der Figur, y = nach oben, z = nach vorn) auf der Ruhepose der Datei. Die Knochen darunter in der Hierarchie machen
die Bewegung ihrer Eltern mit. Es braucht nur Python 3 mit Pillow und NumPy:

  python tools/kraehenkoenig-aufbereiten.py quelle.glb public/models/kraehenkoenig.glb
  python tools/kraehenkoenig-aufbereiten.py quelle.glb ziel.glb --textur 1024 --qualitaet 88

--textur: Kantenlaenge der Texturen in Pixeln (Vorgabe 1024; 0 laesst sie unveraendert). Farbe und Metall/Rauheit werden JPEG,
          die Normalenkarte bleibt PNG, weil JPEG-Rauschen in Normalen als Falten sichtbar wird.
--qualitaet: JPEG-Qualitaet (Vorgabe 88).

Die vorhandenen Clips bleiben unveraendert; ihre Zeiten (Augenblick des Hiebs, der Welle) stehen in `CONFIG.kraehenkoenig`.
Die Datei darf nur einmal bearbeitet werden: Hat sie schon einen Clip "Stehen" oder "Kraehenruf", bricht das Skript ab.
"""
import argparse
import io
import json
import math
import struct
import sys

import numpy as np
from PIL import Image

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942
FLOAT = 5126
FPS = 30

# Sekunden im Clip "Kraehenruf", in denen der Ruf erschallt (die Arme sind oben, der Kopf im Nacken). Das Spiel wirkt den Zauber dann.
RUF_ZEITPUNKT = 0.72
RUF_DAUER = 1.8
STEHEN_DAUER = 3.2


def read_glb(path):
    with open(path, 'rb') as handle:
        data = handle.read()
    magic, _version, _length = struct.unpack_from('<4sII', data, 0)
    if magic != b'glTF':
        raise SystemExit(path + ': keine GLB-Datei')
    offset = 12
    document = None
    binary = b''
    while offset < len(data):
        size, kind = struct.unpack_from('<II', data, offset)
        offset += 8
        chunk = data[offset:offset + size]
        offset += size
        if kind == JSON_CHUNK:
            document = json.loads(chunk)
        elif kind == BIN_CHUNK:
            binary = chunk
    if document is None:
        raise SystemExit(path + ': kein JSON-Teil')
    return document, binary


def write_glb(path, document, views):
    """views: die neuen Inhalte aller bufferViews in ihrer Reihenfolge; die Offsets werden hier gesetzt."""
    blob = bytearray()
    for view, data in zip(document['bufferViews'], views):
        while len(blob) % 4:
            blob.append(0)
        view['buffer'] = 0
        view['byteOffset'] = len(blob)
        view['byteLength'] = len(data)
        blob.extend(data)
    while len(blob) % 4:
        blob.append(0)
    document['buffers'] = [{'byteLength': len(blob)}]
    text = json.dumps(document, separators=(',', ':')).encode('utf-8')
    text += b' ' * (-len(text) % 4)
    total = 12 + 8 + len(text) + 8 + len(blob)
    with open(path, 'wb') as handle:
        handle.write(struct.pack('<4sII', b'glTF', 2, total))
        handle.write(struct.pack('<II', len(text), JSON_CHUNK))
        handle.write(text)
        handle.write(struct.pack('<II', len(blob), BIN_CHUNK))
        handle.write(blob)


def view_bytes(document, binary, index):
    view = document['bufferViews'][index]
    start = view.get('byteOffset', 0)
    return binary[start:start + view['byteLength']]


def image_roles(document):
    """Welche Rolle jedes Bild im Material spielt: 'farbe', 'normal' oder 'metall' (Metall und Rauheit)."""
    textures = document.get('textures', [])
    roles = {}
    for material in document.get('materials', []):
        pbr = material.get('pbrMetallicRoughness', {})
        for key, role in (
            (pbr.get('baseColorTexture'), 'farbe'),
            (material.get('normalTexture'), 'normal'),
            (pbr.get('metallicRoughnessTexture'), 'metall'),
        ):
            if key is not None:
                roles[textures[key['index']]['source']] = role
    return roles


def shrink_textures(document, binary, views, size, quality):
    roles = image_roles(document)
    for index, image in enumerate(document.get('images', [])):
        original = view_bytes(document, binary, image['bufferView'])
        picture = Image.open(io.BytesIO(original))
        picture.load()
        if size and max(picture.size) > size:
            picture = picture.resize((size, size * picture.height // picture.width), Image.LANCZOS)
        role = roles.get(index, 'farbe')
        out = io.BytesIO()
        if role == 'normal':
            picture.convert('RGB').save(out, 'PNG', optimize=True)
            image['mimeType'] = 'image/png'
        else:
            picture.convert('RGB').save(out, 'JPEG', quality=quality, optimize=True, subsampling=0)
            image['mimeType'] = 'image/jpeg'
        views[image['bufferView']] = out.getvalue()
        print('  Bild %d (%s): %d x %d, %.2f MB -> %.2f MB' % (
            index, role, picture.width, picture.height, len(original) / 1048576, len(out.getvalue()) / 1048576))


# --- Quaternionen als Zeilen (x, y, z, w) ---------------------------------------------------------------------------

def q_mul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return np.array([
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ])


def q_inverse(q):
    return q * np.array([-1.0, -1.0, -1.0, 1.0])


def q_axis(axis, degrees):
    half = math.radians(degrees) / 2
    x, y, z = axis
    s = math.sin(half)
    return np.array([x * s, y * s, z * s, math.cos(half)])


X, Y, Z = (1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)
IDENTITY = np.array([0.0, 0.0, 0.0, 1.0])


def smooth(x):
    """0 bis 1 weich (langsam an, schnell, langsam aus); ausserhalb von 0 bis 1 geklemmt."""
    x = min(1.0, max(0.0, x))
    return x * x * (3 - 2 * x)


def ramp(t, start, end):
    return smooth((t - start) / (end - start))


# --- Die Haltung ----------------------------------------------------------------------------------------------------

class Rig:
    """Knochen der Datei: Eltern, Ruhedrehung und die Haltung als Drehung um Achsen der Welt."""

    def __init__(self, document):
        self.document = document
        self.nodes = document['nodes']
        self.parent = {}
        for index, node in enumerate(self.nodes):
            for child in node.get('children', []):
                self.parent[child] = index
        self.index = {node['name']: i for i, node in enumerate(self.nodes) if 'name' in node}

    def rest(self, i):
        return np.array(self.nodes[i].get('rotation', [0.0, 0.0, 0.0, 1.0]), dtype=np.float64)

    def pose(self, deltas):
        """
        deltas: Knochenname -> Liste von (Achse, Grad), nacheinander um Achsen der Welt gedreht. Gibt Knochenname -> Drehung
        im Raum des Elternknochens (x, y, z, w) fuer jeden Knochen zurueck, den die Haltung beruehrt.
        Die Drehung kommt nach der Drehung der Eltern: W' = D * Eltern' * Ruhe, im Raum des Elternknochens also
        Eltern'^-1 * D * Eltern' * Ruhe.
        """
        world = {}

        def world_rotation(i):
            if i in world:
                return world[i]
            parent_world = world_rotation(self.parent[i]) if i in self.parent else IDENTITY
            name = self.nodes[i].get('name')
            local = self.rest(i)
            if name in deltas:
                d = IDENTITY
                for axis, degrees in deltas[name]:
                    d = q_mul(q_axis(axis, degrees), d)
                local = q_mul(q_mul(q_inverse(parent_world), q_mul(d, parent_world)), local)
                result[name] = local
            world[i] = q_mul(parent_world, local)
            return world[i]

        result = {}
        for name in deltas:
            world_rotation(self.index[name])
        return result


def keyframes(rig, duration, deltas_at, loop):
    """Tastet die Haltung mit FPS Bildern je Sekunde ab. Gibt (Zeiten, {Knochen: Drehungen}) zurueck."""
    frames = int(round(duration * FPS))
    times = np.arange(frames + 1) / FPS
    tracks = {}
    for t in times:
        for name, q in rig.pose(deltas_at(t)).items():
            tracks.setdefault(name, []).append(q)
    # Jeder Knochen, den irgendein Bild beruehrt, bekommt in allen Bildern eine Drehung.
    for name, values in list(tracks.items()):
        if len(values) != len(times):
            raise SystemExit('Knochen %s ist nicht in jedem Bild bewegt.' % name)
        array = np.array(values)
        for i in range(1, len(array)):
            if np.dot(array[i], array[i - 1]) < 0:
                array[i] = -array[i]
        if loop:
            array[-1] = array[0]
        tracks[name] = array
    return times, tracks


# Die Arme wie Fluegel: Die Ruhepose hat die Arme im A (etwa 54 Grad unter der Waagerechten); 72 Grad um die Achse nach vorn heben sie
# auf etwa 18 Grad ueber die Waagerechte, der Unterarm streckt sich noch ein Stueck weiter hinauf. Die linke Seite der Figur liegt bei +x, die rechte spiegelt.
KOPF = 'headfront'
RUECKEN = ['spine.001', 'spine.002', 'spine.003', 'spine.004', 'spine.005']
ARME = (('L', 1.0), ('R', -1.0))


def stehen(t):
    atem = math.sin(2 * math.pi * t / STEHEN_DAUER)
    deltas = {}
    for name in ('spine.002', 'spine.003', 'spine.004'):
        deltas[name] = [(X, -0.8 * atem)]
    for side, sign in ARME:
        deltas['shoulder.' + side] = [(Z, sign * 1.2 * atem)]
        deltas['upper_arm.' + side] = [(Z, sign * (1.5 + 1.5 * atem)), (X, 1.2 * atem)]
        deltas['forearm.' + side] = [(X, 2.0 * atem)]
    # Der Kopf zuckt wie bei einem Raben: ein schneller Ruck zur Seite, Pause, ein Ruck zur anderen, zurueck.
    drehung = 17.0 * ramp(t, 0.95, 1.1) - 28.0 * ramp(t, 1.95, 2.1) + 11.0 * ramp(t, 2.85, 3.0)
    neigung = 6.0 * ramp(t, 0.95, 1.1) - 10.0 * ramp(t, 1.95, 2.1) + 4.0 * ramp(t, 2.85, 3.0)
    deltas[KOPF] = [(Y, drehung), (Z, neigung), (X, 1.5 * atem)]
    return deltas


def ruf(t):
    # Ausholen (0 bis 0,5 s), Ruf (0,5 bis 1,15 s), Zurueck (1,15 bis 1,8 s).
    hole = ramp(t, 0.0, 0.5)
    ruft = ramp(t, 0.5, RUF_ZEITPUNKT)
    zurueck = ramp(t, 1.15, RUF_DAUER)
    ruf_stark = ruft * (1 - zurueck)
    hole_stark = hole * (1 - ruft)
    bis_ruf = hole * (1 - zurueck)
    zittern = math.sin(2 * math.pi * 11 * t) * ruf_stark
    deltas = {}
    # Der Rumpf biegt sich zurueck, die Brust geht nach vorn und oben.
    for name in RUECKEN:
        deltas[name] = [(X, -(1.8 * bis_ruf + 4.4 * ruf_stark)), (Z, 0.7 * zittern)]
    # Der Kopf geht in den Nacken: Der Schnabel zeigt nach oben.
    deltas[KOPF] = [(X, -(10.0 * hole_stark + 58.0 * ruf_stark)), (Y, 3.0 * zittern)]
    for side, sign in ARME:
        deltas['shoulder.' + side] = [(Z, sign * (4.0 * hole_stark + 11.0 * ruf_stark))]
        deltas['upper_arm.' + side] = [
            (Z, sign * (18.0 * hole_stark + 72.0 * ruf_stark + 7.0 * zittern)),
            (X, -18.0 * hole_stark + 6.0 * ruf_stark),
        ]
        deltas['forearm.' + side] = [(Z, sign * (8.0 * ruf_stark + 10.0 * zittern))]
        deltas['hand.' + side] = [(Z, sign * (10.0 * ruf_stark + 14.0 * zittern))]
    return deltas


def add_accessor(document, views, values, kind):
    data = np.asarray(values, dtype='<f4')
    views.append(data.tobytes())
    document['bufferViews'].append({'buffer': 0, 'byteOffset': 0, 'byteLength': len(views[-1])})
    accessor = {
        'bufferView': len(document['bufferViews']) - 1,
        'componentType': FLOAT,
        'count': int(data.shape[0]),
        'type': kind,
    }
    if kind == 'SCALAR':
        accessor['min'] = [float(data.min())]
        accessor['max'] = [float(data.max())]
    document['accessors'].append(accessor)
    return len(document['accessors']) - 1


def add_clip(document, views, rig, name, duration, deltas_at, loop):
    if any(a.get('name') == name for a in document.get('animations', [])):
        raise SystemExit('Die Datei hat den Clip "%s" schon.' % name)
    times, tracks = keyframes(rig, duration, deltas_at, loop)
    time_accessor = add_accessor(document, views, times, 'SCALAR')
    samplers = []
    channels = []
    for bone, rotations in tracks.items():
        samplers.append({'input': time_accessor, 'output': add_accessor(document, views, rotations, 'VEC4'), 'interpolation': 'LINEAR'})
        channels.append({'sampler': len(samplers) - 1, 'target': {'node': rig.index[bone], 'path': 'rotation'}})
    document.setdefault('animations', []).append({'name': name, 'samplers': samplers, 'channels': channels})
    print('  Clip %s: %d Knochen, %d Bilder, %.2f s' % (name, len(channels), len(times), times[-1]))


def main():
    parser = argparse.ArgumentParser(description='Kraehenkoenig: Texturen verkleinern, Stehen und Kraehenruf anlegen')
    parser.add_argument('quelle')
    parser.add_argument('ziel')
    parser.add_argument('--textur', type=int, default=1024)
    parser.add_argument('--qualitaet', type=int, default=88)
    args = parser.parse_args()

    document, binary = read_glb(args.quelle)
    if document.get('extensionsUsed') or any('sparse' in a for a in document['accessors']):
        raise SystemExit('Das Skript kennt nur Dateien ohne Erweiterungen und ohne Sparse-Zugriffe.')
    views = [view_bytes(document, binary, i) for i in range(len(document['bufferViews']))]
    print(args.quelle)
    shrink_textures(document, binary, views, args.textur, args.qualitaet)
    rig = Rig(document)
    add_clip(document, views, rig, 'Stehen', STEHEN_DAUER, stehen, True)
    add_clip(document, views, rig, 'Kraehenruf', RUF_DAUER, ruf, False)
    write_glb(args.ziel, document, views)
    print('-> %s (%.2f MB)' % (args.ziel, len(open(args.ziel, 'rb').read()) / 1048576))


if __name__ == '__main__':
    sys.exit(main())
