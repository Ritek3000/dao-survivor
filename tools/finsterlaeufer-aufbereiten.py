"""
Bereitet das Meshy-Modell des Finsterlaeufers (Boss) fuer das Spiel auf: gerade gerichtet, mit einer Kette aus Knochen,
verlaengert, mit Beinen, die sich im Shader wellenfoermig bewegen, und mit kleineren Texturen.

Die Meshy-Datei ist ein einziges starres Netz ohne Skelett: ein Hundertfuesser, der Rumpf in einer S-Kurve, der Hals zu einem
Bogen aufgerichtet, der Kopf mit den Giftklauen vorn. Das Spiel bewegt ihn aber selbst, Kopf voran, und der Rumpf folgt
der Spur des Kopfes (`src/game/finsterlaeufer.ts`). Dafuer macht dieses Skript:

  Gerade richten   Die Kernlinie des Rumpfs (KERNLINIE, siehe unten) wird zur geraden Achse in +Z, der Kopf liegt vorn. Jeder Eckpunkt
                   wird aus dem Rahmen der Kernlinie an seiner Stelle (Quer-, Hoch- und Laengsrichtung) auf die Achse gelegt. Der Hals
                   bleibt ab HALS_AB so gebogen, wie er ist (starr mit dem Kopf): Der Finsterlaeufer traegt den Kopf aufgerichtet.
  Beine angleichen Die Beine des Originals sind vorn lang (0,45) und hinten kurz (0,1), weil der Rumpf vorn angehoben ist. Auf einer
                   geraden Achse muessten die Fuesse sonst in der Luft haengen oder im Boden stecken: Die Beine werden so gestaucht
                   bzw. gestreckt, dass jedes die Laenge BEIN_LAENGE hat (mit einem Rest der alten Unterschiede, GLEICHUNG).
  Verlaengern      Der Rumpf ist im Original 1,9 Einheiten lang bei 0,19 Dicke. Der Boss soll 15 m lang und 2 m hoch werden; dafuer
                   wird der Abschnitt WIEDERHOLEN (Laenge der Kernlinie von ... bis ...) um VERLAENGERN weitere Male eingesetzt:
                   Platte fuer Platte, wie wachsende Segmente. Das Spiel streckt das Ergebnis dann noch leicht auf die 15 m.
  Skelett          KNOCHEN Knochen in gleichen Abstaenden auf der Achse, flach unter dem Wurzelknoten (keine Eltern-Kind-Kette: Das Spiel
                   setzt jeden Knochen selbst auf die Spur). Je Eckpunkt zwei Gewichte, linear zwischen den Nachbarknochen; der Hals
                   samt Kopf haengt nur am letzten Knochen.
  Beinwelle        Je Eckpunkt `_LEG` = (Gewicht des Beins 0..1, Phase). Das Gewicht waechst vom Rumpf zum Fuss; die Phase laeuft den Rumpf
                   entlang und ist links und rechts gegenlaeufig. Den Rest macht der Shader (`finsterlaeufer.ts`): Er schiebt das Bein
                   nach vorn und hinten und hebt es beim Vorschwingen. So braucht es keine Beinknochen.
  Texturen         Wie bei den anderen Modellen: Farbe und Metall/Rauheit als JPEG, die Normalenkarte als PNG, 1024 Pixel.

Es braucht nur Python 3 mit Pillow und NumPy:

  python tools/finsterlaeufer-aufbereiten.py modelle-original/finsterlaeufer.glb public/models/finsterlaeufer.glb
  python tools/finsterlaeufer-aufbereiten.py quelle.glb ziel.glb --textur 1024 --qualitaet 88

Die Kernlinie (KERNLINIE) wurde einmal am Original gemessen und steht als Zahlen im Skript: Das Netz wurde in Voxel gerastert und gefuellt
(SciPy: `binary_fill_holes`, `distance_transform_edt`; Voxel 0,006), die Entfernung jedes Voxels zur Oberflaeche liegt bei Rumpf und Kopf
deutlich ueber der von Beinen und Dornen, und der gewichtete Mittelpunkt dieser dicksten Voxel in Scheiben von 0,02 ist die Kernlinie.
Das Skript selbst braucht SciPy nicht. Wer das Modell durch ein anderes ersetzt, misst die Kernlinie neu.
Gespeichert wird am Wurzelknoten (`extras`), wie gross das gerade gerichtete Modell ist; das Spiel rechnet seine Masse daraus.
"""
import argparse
import io
import json
import struct
import sys

import numpy as np
from PIL import Image

JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942
FLOAT = 5126
UBYTE = 5121
USHORT = 5123

# --- Masse (Einheiten der Datei; das Original ist 1,9 lang und 0,8 hoch) -------------------------------------------------
# Kernlinie des Rumpfs vom Schwanz zum Hals: x, y, z und der Radius des Rumpfs (ohne Beine und Dornen).
KERNLINIE = [
    (0.2587, -0.1486, -0.8267, 0.032), (0.2749, -0.1880, -0.7690, 0.036), (0.2773, -0.2255, -0.6893, 0.039),
    (0.2636, -0.2434, -0.6091, 0.043), (0.2423, -0.2470, -0.5291, 0.048), (0.2158, -0.2439, -0.4491, 0.055),
    (0.1865, -0.2335, -0.3691, 0.063), (0.1556, -0.2159, -0.2891, 0.071), (0.1228, -0.1955, -0.2091, 0.078),
    (0.0854, -0.1753, -0.1292, 0.086), (0.0450, -0.1538, -0.0492, 0.090), (0.0077, -0.1314, 0.0306, 0.092),
    (-0.0258, -0.1048, 0.1106, 0.093), (-0.0566, -0.0606, 0.1907, 0.089), (-0.0852, 0.0033, 0.2706, 0.087),
    (-0.1079, 0.0808, 0.3507, 0.087), (-0.1241, 0.1627, 0.4306, 0.087), (-0.1335, 0.2307, 0.5105, 0.086),
    (-0.1386, 0.2693, 0.5906, 0.085), (-0.1380, 0.2813, 0.6706, 0.083), (-0.1316, 0.2644, 0.7505, 0.077),
    (-0.1279, 0.2269, 0.8206, 0.065), (-0.1280, 0.2209, 0.8302, 0.062),
]
# Ab dieser Laenge der Kernlinie (vom Schwanz her) beginnt der Hals: Dort ist der Rumpf zu Ende, die Beine sind aus.
HALS_AB = 1.40
# Der Abschnitt des Rumpfs, der wiederholt wird (Laenge der Kernlinie von ... bis ...), und wie oft er zusaetzlich dasteht.
# Er liegt im dicksten, gleichmaessigsten Teil (Radius 0,087 bis 0,089), damit die Naht nicht auffaellt.
WIEDERHOLEN = (0.80, 1.20)
VERLAENGERN = 5
# Der Hals ragt im Original ueber den Rumpf hinaus und haengt im Bogen zum Kopf hinab. Gerade gerichtet stuende der Kopf mit den Giftklauen
# unter dem Boden; darum wird der Hals bis zum Kopf um so viel angehoben (Einheiten der Datei).
HALS_ANHEBEN = 0.20
# So lang sollen alle Beine werden (Abstand der Fussspitze zur Achse), und wie viel von den alten Unterschieden bleibt (0 = alle gleich).
BEIN_LAENGE = 0.30
BEIN_REST = 0.25
# Knochen der Kette (der letzte traegt Hals und Kopf) und Zahl der Beinwellen auf dem Rumpf.
KNOCHEN = 34
WELLEN = 2.6  # Wellen der Beine je HALS_AB Laenge des Rumpfs (also eine Welle etwa alle sieben Platten)


# --- GLB lesen und schreiben (wie in den anderen Werkzeugen) ---------------------------------------------------------------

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


COMPONENT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def read_accessor(document, binary, index):
    accessor = document['accessors'][index]
    view = document['bufferViews'][accessor['bufferView']]
    width = WIDTH[accessor['type']]
    dtype = COMPONENT[accessor['componentType']]
    start = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
    flat = np.frombuffer(binary, dtype=dtype, count=accessor['count'] * width, offset=start)
    return flat.reshape(accessor['count'], width) if width > 1 else flat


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


def shrunk_images(document, binary, size, quality):
    """Die neuen Inhalte der Bild-bufferViews: {Nummer des bufferViews: Bytes}."""
    roles = image_roles(document)
    result = {}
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
        result[image['bufferView']] = out.getvalue()
        print('  Bild %d (%s): %d x %d, %.2f MB -> %.2f MB' % (
            index, role, picture.width, picture.height, len(original) / 1048576, len(out.getvalue()) / 1048576))
    return result


# --- Kernlinie und Rahmen ---------------------------------------------------------------------------------------------------

def smoothstep(edge0, edge1, x):
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def catmull_rom(points, per=40):
    P = np.array(points, dtype=np.float64)
    P = np.vstack([2 * P[0] - P[1], P, 2 * P[-1] - P[-2]])
    out = []
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
        for t in np.linspace(0, 1, per, endpoint=False):
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3))
    out.append(P[-2])
    return np.array(out)


def build_spine(samples=1200):
    """Die Kernlinie, gleichmaessig nach Laenge s abgetastet, mit Tangente T, 'oben' D (Rueckenseite) und Radius."""
    dense = catmull_rom(KERNLINIE)
    points, radius = dense[:, :3], dense[:, 3]
    arc = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))])
    s = np.linspace(0.0, arc[-1], samples)
    P = np.stack([np.interp(s, arc, points[:, c]) for c in range(3)], 1)
    R = np.interp(s, arc, radius)
    T = np.gradient(P, axis=0)
    T /= np.linalg.norm(T, axis=1)[:, None]
    # Rueckenseite: die Senkrechte der Welt, soweit sie auf der Tangente steht. Das Tier steht mit den Beinen auf dem Boden; so liegt der
    # Rahmen ueberall richtig herum, auch im Hals, und rollt nicht (ein Paralleltransport liess ihn ueber die S-Kurve des Rumpfs kippen).
    up = np.array([0.0, 1.0, 0.0])
    D = up - T * (T @ up)[:, None]
    D /= np.linalg.norm(D, axis=1)[:, None]
    X = np.cross(D, T)
    return s, P, T, D, X, R


def project(vertices, s, P, T, D, X):
    """Zu jedem Eckpunkt: Laenge s seiner Projektion auf die Kernlinie und die Abstaende quer (lx), hoch (ly) und laengs (lz)."""
    nearest = np.zeros(len(vertices), dtype=np.int64)
    for start in range(0, len(vertices), 2000):
        chunk = vertices[start:start + 2000]
        nearest[start:start + 2000] = ((chunk[:, None, :] - P[None, :, :]) ** 2).sum(-1).argmin(1)
    off = vertices - P[nearest]
    lx = (off * X[nearest]).sum(1)
    ly = (off * D[nearest]).sum(1)
    lz = (off * T[nearest]).sum(1)
    return nearest, s[nearest] + lz, lx, ly, lz


# --- Gerade richten ----------------------------------------------------------------------------------------------------------

def straighten(vertices, normals, spine):
    """
    Legt die Eckpunkte auf eine gerade Achse in +Z. Rueckgabe: neue Orte und Normalen, s je Eckpunkt (auf den Rumpf begrenzt),
    Abstaende quer/hoch zur Achse und der Radius des Rumpfs an der Stelle.
    """
    s, P, T, D, X, R = spine
    nearest, s_raw, lx, ly, lz = project(vertices, s, P, T, D, X)
    # Der Hals (ab HALS_AB) bleibt, wie er ist: Er nimmt den Rahmen an der Halswurzel und behaelt seine Kruemmung.
    neck = int(np.searchsorted(s, HALS_AB))
    frame = np.minimum(nearest, neck)
    off = vertices - P[frame]
    local = np.stack([(off * X[frame]).sum(1), (off * D[frame]).sum(1), (off * T[frame]).sum(1)], 1)
    n_local = np.stack([(normals * X[frame]).sum(1), (normals * D[frame]).sum(1), (normals * T[frame]).sum(1)], 1)
    along = s[frame]
    out = np.stack([local[:, 0], local[:, 1], along + local[:, 2]], 1)
    # Der Hals steigt von der Wurzel bis zum Kopf sanft um HALS_ANHEBEN; der Kopf selbst sitzt ganz oben.
    progress = np.clip((s_raw - HALS_AB) / (s[-1] - HALS_AB), 0.0, 1.0)
    out[:, 1] += HALS_ANHEBEN * smoothstep(0.0, 1.0, progress)
    return out, n_local, along, local[:, 0], local[:, 1], R[nearest], nearest > neck


def leg_weight(lx, ly, radius, above_neck):
    """0 am Rumpf (und auf dem Ruecken, wo die Dornen sitzen), waechst nach aussen/unten auf 1."""
    rho = np.hypot(lx, ly)
    out = smoothstep(1.15 * radius, 1.15 * radius + 0.12, rho)
    below = smoothstep(0.02, -0.05, ly)
    return out * below * (~above_neck)


def equalize_legs(local, along, lx, ly, weight):
    """Staucht oder streckt die Beine in der Quer-Hoch-Ebene, bis alle etwa gleich lang sind; gibt die neuen (lx, ly) zurueck."""
    new = np.stack([lx, ly], 1)
    legs = weight > 0.15
    bins = np.linspace(along.min(), HALS_AB, 24)
    depth = np.full(len(bins) - 1, np.nan)
    for k in range(len(bins) - 1):
        m = legs & (along >= bins[k]) & (along < bins[k + 1])
        if m.sum() > 20:
            depth[k] = np.percentile(np.hypot(lx[m], ly[m]), 97)
    # Luecken fuellen und glaetten
    centers = 0.5 * (bins[:-1] + bins[1:])
    good = ~np.isnan(depth)
    depth = np.interp(centers, centers[good], depth[good])
    depth = np.convolve(np.pad(depth, 2, mode='edge'), np.ones(5) / 5, mode='valid')
    ratio = BEIN_LAENGE / depth
    ratio = ratio ** (1.0 - BEIN_REST)
    g = np.interp(along, centers, ratio)
    hip = np.array([0.0, 0.0])
    moved = new + (weight * (g - 1.0))[:, None] * (new - hip)
    return moved[:, 0], moved[:, 1]


# --- Abschnitt wiederholen ------------------------------------------------------------------------------------------------------

def lengthen(positions, arrays, along, indices):
    """
    Wiederholt den Abschnitt WIEDERHOLEN: Die Dreiecke dahinter (nach der Mitte der Dreiecke) ruecken um VERLAENGERN Laengen des
    Abschnitts nach vorn, und die Dreiecke des Abschnitts selbst gibt es VERLAENGERN-mal zusaetzlich, jeweils um eine Laenge weiter.
    Jede Gruppe von Dreiecken bekommt eigene Eckpunkte; wo zwei Gruppen aneinanderstossen, sitzen die Raender in einer Fuge des
    Rumpfes, und ein Spalt von einem Dreieck faellt dort nicht auf.
    arrays: weitere Eckpunktdaten (Normalen, UV, Beine ...), die mitkopiert werden.
    """
    a, b = WIEDERHOLEN
    span = b - a
    tri_s = along[indices].mean(1)
    groups = [(tri_s < a, 0.0)]
    groups += [((tri_s >= a) & (tri_s < b), k * span) for k in range(VERLAENGERN + 1)]
    groups.append((tri_s >= b, VERLAENGERN * span))
    pos_out, idx_out = [], []
    other_out = [[] for _ in arrays]
    count = 0
    for mask, shift in groups:
        chosen = indices[mask]
        used, inverse = np.unique(chosen, return_inverse=True)
        moved = positions[used].copy()
        moved[:, 2] += shift
        pos_out.append(moved)
        for i, arr in enumerate(arrays):
            other_out[i].append(arr[used])
        idx_out.append(inverse.reshape(-1, 3) + count)
        count += len(used)
    return np.concatenate(pos_out), [np.concatenate(parts) for parts in other_out], np.concatenate(idx_out)


# --- Skelett und Gewichte -----------------------------------------------------------------------------------------------------

def skin(positions, head_start):
    """Knochen auf der Achse und je Eckpunkt zwei Gewichte; wer ab `head_start` liegt (Hals, Kopf), haengt nur am letzten Knochen."""
    z = positions[:, 2]
    first = float(z.min())
    last = float(head_start)
    bones = np.linspace(first, last, KNOCHEN)
    step = bones[1] - bones[0]
    t = np.clip((z - first) / step, 0, KNOCHEN - 1.000001)
    lower = np.floor(t).astype(np.int64)
    w_upper = t - lower
    joints = np.zeros((len(z), 4), dtype=np.uint8)
    weights = np.zeros((len(z), 4), dtype=np.float32)
    joints[:, 0] = lower
    joints[:, 1] = np.minimum(lower + 1, KNOCHEN - 1)
    weights[:, 0] = 1.0 - w_upper
    weights[:, 1] = w_upper
    head = z >= last
    joints[head, 0] = KNOCHEN - 1
    joints[head, 1] = 0
    weights[head, 0] = 1.0
    weights[head, 1] = 0.0
    return bones, joints, weights


def main():
    parser = argparse.ArgumentParser(description='Finsterlaeufer: gerade richten, verlaengern, Skelett, Texturen')
    parser.add_argument('quelle')
    parser.add_argument('ziel')
    parser.add_argument('--textur', type=int, default=1024)
    parser.add_argument('--qualitaet', type=int, default=88)
    args = parser.parse_args()

    document, binary = read_glb(args.quelle)
    if document.get('skins') or document.get('animations'):
        raise SystemExit('Die Datei hat schon ein Skelett oder Animationen; erwartet wird das starre Meshy-Netz.')
    primitive = document['meshes'][0]['primitives'][0]
    attributes = primitive['attributes']
    vertices = read_accessor(document, binary, attributes['POSITION']).astype(np.float64)
    normals = read_accessor(document, binary, attributes['NORMAL']).astype(np.float64)
    uvs = read_accessor(document, binary, attributes['TEXCOORD_0']).astype(np.float32)
    indices = read_accessor(document, binary, primitive['indices']).astype(np.int64).reshape(-1, 3)
    print(args.quelle)
    print('  %d Eckpunkte, %d Dreiecke' % (len(vertices), len(indices)))

    spine = build_spine()
    straight, n_local, along, lx, ly, radius, above_neck = straighten(vertices, normals, spine)
    weight = leg_weight(lx, ly, radius, above_neck)
    lx2, ly2 = equalize_legs(straight, along, lx, ly, weight)
    straight[:, 0] += lx2 - lx
    straight[:, 1] += ly2 - ly
    # Phase der Beinwelle: links und rechts gegenlaeufig; die Welle selbst kommt erst nach dem Verlaengern dazu (sie laeuft ueber die ganze Laenge).
    leg = np.stack([weight, np.where(lx < 0, np.pi, 0.0)], 1).astype(np.float32)
    extra = [n_local.astype(np.float32), uvs, leg]

    positions, (n_out, uv_out, leg_out), indices_out = lengthen(straight, extra, along, indices)
    span = WIEDERHOLEN[1] - WIEDERHOLEN[0]
    leg_out[:, 1] += (positions[:, 2] * (WELLEN * 2.0 * np.pi / HALS_AB)).astype(np.float32)
    # Ab hier beginnt der Hals samt Kopf: Er haengt nur am letzten Knochen. Das Original hinter dem Abschnitt ist um die Wiederholungen vorgerueckt.
    head_start = HALS_AB + VERLAENGERN * span
    bones, joints, weights = skin(positions, head_start)
    body = positions[:, 2] < head_start
    ground = float(positions[body, 1].min())
    top = float(positions[body, 1].max())
    print('  %d Eckpunkte, %d Dreiecke nach dem Verlaengern' % (len(positions), len(indices_out)))
    print('  Rumpf: Hoehe %.3f (Fuesse bis Dornen), Achse %.3f ueber dem Boden; Gesamtlaenge %.3f; Kopf bis %.3f hoch' % (
        top - ground, -ground, positions[:, 2].max() - positions[:, 2].min(), positions[:, 1].max() - ground))

    # --- Dokument neu aufbauen: ein Netz mit Skelett, die Bilder (verkleinert) bleiben ---
    images = shrunk_images(document, binary, args.textur, args.qualitaet)
    views = []
    document['bufferViews'] = []
    document['accessors'] = []

    def add_view(data):
        views.append(bytes(data))
        document['bufferViews'].append({'buffer': 0, 'byteOffset': 0, 'byteLength': len(views[-1])})
        return len(document['bufferViews']) - 1

    def add_accessor(array, component, kind, bounds=False):
        data = np.ascontiguousarray(array)
        accessor = {'bufferView': add_view(data.tobytes()), 'componentType': component, 'count': int(data.shape[0]), 'type': kind}
        if bounds:
            accessor['min'] = [float(v) for v in data.min(axis=0)]
            accessor['max'] = [float(v) for v in data.max(axis=0)]
        document['accessors'].append(accessor)
        return len(document['accessors']) - 1

    attrs = {
        'POSITION': add_accessor(positions.astype('<f4'), FLOAT, 'VEC3', bounds=True),
        'NORMAL': add_accessor(n_out.astype('<f4'), FLOAT, 'VEC3'),
        'TEXCOORD_0': add_accessor(uv_out.astype('<f4'), FLOAT, 'VEC2'),
        'JOINTS_0': add_accessor(joints, UBYTE, 'VEC4'),
        'WEIGHTS_0': add_accessor(weights.astype('<f4'), FLOAT, 'VEC4'),
        '_LEG': add_accessor(leg_out.astype('<f4'), FLOAT, 'VEC2'),
    }
    flat = indices_out.reshape(-1)
    wide = len(positions) > 65535
    index_accessor = add_accessor(flat.astype('<u4' if wide else '<u2'), 5125 if wide else USHORT, 'SCALAR')
    inverse = np.zeros((KNOCHEN, 16), dtype='<f4')
    for k, z in enumerate(bones):
        inverse[k] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -z, 1]
    ibm = add_accessor(inverse, FLOAT, 'MAT4')
    # Die Bilder behalten ihre Reihenfolge, haengen aber an neuen bufferViews.
    for index, image in enumerate(document['images']):
        old = image['bufferView']
        image['bufferView'] = add_view(images[old])

    material = primitive.get('material', 0)
    document['meshes'] = [{'name': 'Finsterlaeufer', 'primitives': [{'attributes': attrs, 'indices': index_accessor, 'material': material}]}]
    extras = {
        # Masse des gerade gerichteten Modells in den Einheiten der Datei (ohne Hals und Kopf: Hoehe, Achse); das Spiel rechnet daraus die Meter.
        'hoehe': round(top - ground, 4),
        'achse': round(-ground, 4),
        'laenge': round(float(positions[:, 2].max() - positions[:, 2].min()), 4),
        'hinten': round(float(positions[:, 2].min()), 4),
        'knochen': KNOCHEN,
        'abstand': round(float(bones[1] - bones[0]), 5),
        'erster': round(float(bones[0]), 4),
        'wellen': WELLEN,
        'halsAb': round(HALS_AB, 4),
    }
    nodes = [{'name': 'Finsterlaeufer', 'mesh': 0, 'skin': 0, 'extras': extras}]
    for k, z in enumerate(bones):
        nodes.append({'name': 'Knochen_%02d' % k, 'translation': [0.0, 0.0, round(float(z), 6)]})
    document['nodes'] = nodes
    document['skins'] = [{'name': 'Kette', 'joints': list(range(1, KNOCHEN + 1)), 'inverseBindMatrices': ibm}]
    document['scenes'] = [{'name': 'Scene', 'nodes': list(range(0, KNOCHEN + 1))}]
    document['scene'] = 0
    write_glb(args.ziel, document, views)
    print('-> %s (%.2f MB)' % (args.ziel, len(open(args.ziel, 'rb').read()) / 1048576))
    return 0


if __name__ == '__main__':
    sys.exit(main())
