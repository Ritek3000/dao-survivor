"""
Bereitet die Truhe fuer das Spiel auf: trennt den Deckel vom Korpus, verkleinert die Texturen und bringt sie auf Meter.

Die Meshy-Truhe ist ein einziges, geschlossenes Netz (ein Material, vier 2048er-Texturen, gut 10 MB). Zum Oeffnen braucht das
Spiel den Deckel einzeln. Dieses Skript schneidet das Netz an einer waagerechten Ebene (--schnitt, Hoehe in Metern der Quelle)
in Korpus und Deckel; Dreiecke, die die Ebene kreuzen, werden dabei sauber geteilt (Texturkoordinaten und Normalen werden
mitgenommen). Der Deckel bekommt seinen Drehpunkt am hinteren Rand der Schnittebene, sodass das Spiel ihn nur um die X-Achse
drehen muss. Die Truhe steht danach mit den Fuessen auf Hoehe 0, mittig auf X und Z, der Vorderseite (Schloss) nach +Z.

Es braucht kein Blender, nur Python 3 mit Pillow und NumPy:

  python tools/truhe-aufbereiten.py quelle.glb public/models/welt/truhe.glb
  python tools/truhe-aufbereiten.py quelle.glb ziel.glb --schnitt 0.09 --breite 1.5 --textur 1024

--schnitt: Hoehe der Schnittebene in der Quelle (Vorgabe 0.09, unter dem Messingband am Deckelrand).
--breite: Breite der Truhe in Metern nach dem Skalieren (Vorgabe 1.5).
--textur: Kantenlaenge der Texturen in Pixeln (Vorgabe 1024).
--saphir: Mitte des Saphirs am Deckel in den Massen der Quelle (X Y Z); das Spiel setzt dort sein Leuchten hin.

Die Datei enthaelt die Knoten "Truhe" (Wurzel) mit den Kindern "Korpus" und "Deckel"; "Saphir" ist ein leerer Knoten im Deckel.
Die Leuchtkarte der Quelle ist praktisch schwarz und faellt weg; Metall braucht das Spiel nicht (es hat keine Umgebung zum Spiegeln),
die Metall/Rauheit-Karte dient ihm nur fuer die Rauheit.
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
COMPONENT = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
WIDTH = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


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


def read_accessor(document, binary, index):
    accessor = document['accessors'][index]
    view = document['bufferViews'][accessor['bufferView']]
    width = WIDTH[accessor['type']]
    dtype = COMPONENT[accessor['componentType']]
    start = view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
    return np.frombuffer(binary, dtype=dtype, count=accessor['count'] * width, offset=start).reshape(-1, width)


class Teil:
    """Eines der beiden Netze (Korpus oder Deckel), das beim Schneiden waechst."""

    def __init__(self):
        self.verts = []  # (pos[3], normal[3], uv[2])
        self.kept = {}  # Index im Original -> Index hier
        self.cut = {}  # (i, j) Kante im Original -> Index hier
        self.tris = []

    def vertex(self, source, index):
        if index not in self.kept:
            self.kept[index] = len(self.verts)
            self.verts.append(tuple(a[index].copy() for a in source))
        return self.kept[index]

    def crossing(self, source, i, j, t):
        key = (min(i, j), max(i, j))
        if key not in self.cut:
            pos, normal, uv = (a[i] + (a[j] - a[i]) * t for a in source)
            length = np.linalg.norm(normal)
            self.cut[key] = len(self.verts)
            self.verts.append((pos, normal / length if length else normal, uv))
        return self.cut[key]


def split(pos, normal, uv, idx, height):
    """Teilt das Netz an y = height in (korpus, deckel). Die Wicklung der Dreiecke bleibt erhalten."""
    source = (pos, normal, uv)
    body, lid = Teil(), Teil()
    for a, b, c in idx:
        corner = (a, b, c)
        d = [pos[k][1] - height for k in corner]
        if all(x >= 0 for x in d):
            lid.tris.append([lid.vertex(source, k) for k in corner])
            continue
        if all(x <= 0 for x in d):
            body.tris.append([body.vertex(source, k) for k in corner])
            continue
        for part, above in ((lid, True), (body, False)):
            polygon = []
            for n in range(3):
                i, j = corner[n], corner[(n + 1) % 3]
                di, dj = d[n], d[(n + 1) % 3]
                inside_i = di >= 0 if above else di <= 0
                inside_j = dj >= 0 if above else dj <= 0
                if inside_i:
                    polygon.append(part.vertex(source, i))
                if inside_i != inside_j:
                    t = di / (di - dj)
                    polygon.append(part.crossing(source, i, j, t))
            for n in range(1, len(polygon) - 1):
                part.tris.append([polygon[0], polygon[n], polygon[n + 1]])
    return body, lid


def pack(parts):
    """Gibt (positionen, normalen, uvs, indizes) als Arrays zurueck."""
    verts = parts.verts
    return (
        np.array([v[0] for v in verts], dtype='<f4'),
        np.array([v[1] for v in verts], dtype='<f4'),
        np.array([v[2] for v in verts], dtype='<f4'),
        np.array(parts.tris, dtype='<u4').reshape(-1),
    )


def shrink_image(raw, size, role, quality):
    picture = Image.open(io.BytesIO(raw))
    picture.load()
    if size and max(picture.size) > size:
        picture = picture.resize((size, size * picture.height // picture.width), Image.LANCZOS)
    out = io.BytesIO()
    # Die Normalenkarte bekommt eine hoehere Qualitaet: JPEG-Rauschen darin faellt als Falten auf.
    picture.convert('RGB').save(out, 'JPEG', quality=92 if role == 'normal' else quality, optimize=True, subsampling=0)
    return out.getvalue(), picture.size


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('quelle')
    parser.add_argument('ziel')
    parser.add_argument('--schnitt', type=float, default=0.09)
    parser.add_argument('--breite', type=float, default=1.5)
    parser.add_argument('--textur', type=int, default=1024)
    parser.add_argument('--qualitaet', type=int, default=85)
    parser.add_argument('--saphir', type=float, nargs=3, default=(0.0, 0.365, 0.53), metavar=('X', 'Y', 'Z'))
    args = parser.parse_args()

    document, binary = read_glb(args.quelle)
    primitive = document['meshes'][0]['primitives'][0]
    pos = read_accessor(document, binary, primitive['attributes']['POSITION']).astype(np.float64)
    normal = read_accessor(document, binary, primitive['attributes']['NORMAL']).astype(np.float64)
    uv = read_accessor(document, binary, primitive['attributes']['TEXCOORD_0']).astype(np.float64)
    idx = read_accessor(document, binary, primitive['indices']).reshape(-1, 3).astype(np.int64)

    # Auf Meter bringen, Fuesse auf 0, mittig auf X und Z.
    scale = args.breite / (pos[:, 0].max() - pos[:, 0].min())
    origin = np.array([(pos[:, 0].max() + pos[:, 0].min()) / 2, pos[:, 1].min(), (pos[:, 2].max() + pos[:, 2].min()) / 2])
    pos = (pos - origin) * scale
    height = (args.schnitt - origin[1]) * scale
    gem = (np.array(args.saphir) - origin) * scale

    body, lid = split(pos, normal, uv, idx, height)
    # Drehpunkt des Deckels: Mitte der Schnittebene, knapp vor dem hinteren Rand.
    back = min(v[0][2] for v in lid.verts if abs(v[0][1] - height) < 1e-6)
    pivot = np.array([0.0, height, back + 0.02 * args.breite])
    for v in lid.verts:
        v[0][:] = v[0] - pivot
    gem -= pivot

    views = []
    nodes = []
    meshes = []
    accessors = []
    buffer_views = []

    def add_view(data, target=None):
        views.append(bytes(data))
        view = {'buffer': 0, 'byteOffset': 0, 'byteLength': len(data)}
        if target:
            view['target'] = target
        buffer_views.append(view)
        return len(buffer_views) - 1

    def add_mesh(name, part, translation, children=None):
        p, n, t, i = pack(part)
        attrs = {}
        for key, array, kind in (('POSITION', p, 'VEC3'), ('NORMAL', n, 'VEC3'), ('TEXCOORD_0', t, 'VEC2')):
            accessor = {'bufferView': add_view(array.tobytes(), 34962), 'componentType': 5126, 'count': int(array.shape[0]), 'type': kind}
            if key == 'POSITION':
                accessor['min'] = [float(x) for x in array.min(0)]
                accessor['max'] = [float(x) for x in array.max(0)]
            accessors.append(accessor)
            attrs[key] = len(accessors) - 1
        wide = len(p) > 65535
        data = i.astype('<u4' if wide else '<u2')
        accessors.append({'bufferView': add_view(data.tobytes(), 34963), 'componentType': 5125 if wide else 5123, 'count': int(data.shape[0]), 'type': 'SCALAR'})
        meshes.append({'name': name, 'primitives': [{'attributes': attrs, 'indices': len(accessors) - 1, 'material': 0}]})
        node = {'name': name, 'mesh': len(meshes) - 1}
        if translation is not None:
            node['translation'] = [float(x) for x in translation]
        if children:
            node['children'] = children
        nodes.append(node)
        return len(nodes) - 1

    nodes.append({'name': 'Saphir', 'translation': [float(x) for x in gem]})
    saphir = len(nodes) - 1
    korpus = add_mesh('Korpus', body, None)
    deckel = add_mesh('Deckel', lid, pivot, [saphir])
    nodes.append({'name': 'Truhe', 'children': [korpus, deckel]})

    # Texturen: Farbe, Normalen und Metall/Rauheit bleiben (verkleinert), die Leuchtkarte faellt weg.
    material = document['materials'][0]
    pbr = material['pbrMetallicRoughness']
    wanted = (('baseColorTexture', pbr, 'farbe'), ('metallicRoughnessTexture', pbr, 'rauheit'), ('normalTexture', material, 'normal'))
    images = []
    textures = []
    new_pbr = {'metallicFactor': 1.0, 'roughnessFactor': 1.0}
    new_material = {'name': 'Truhe', 'pbrMetallicRoughness': new_pbr, 'alphaMode': 'OPAQUE', 'doubleSided': True}
    for key, holder, role in wanted:
        reference = holder.get(key)
        if reference is None:
            continue
        image = document['images'][document['textures'][reference['index']]['source']]
        view = document['bufferViews'][image['bufferView']]
        start = view.get('byteOffset', 0)
        raw = binary[start:start + view['byteLength']]
        data, size = shrink_image(raw, args.textur, role, args.qualitaet)
        print('  %s: %.2f MB -> %d x %d, %.2f MB' % (role, len(raw) / 1048576, size[0], size[1], len(data) / 1048576))
        images.append({'mimeType': 'image/jpeg', 'bufferView': add_view(data)})
        textures.append({'sampler': 0, 'source': len(images) - 1})
        target = new_material if key == 'normalTexture' else new_pbr
        target[key] = {'index': len(textures) - 1}

    out = {
        'asset': {'version': '2.0', 'generator': 'tools/truhe-aufbereiten.py'},
        'scene': 0,
        'scenes': [{'nodes': [len(nodes) - 1]}],
        'nodes': nodes,
        'meshes': meshes,
        'materials': [new_material],
        'textures': textures,
        'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}],
        'images': images,
        'accessors': accessors,
        'bufferViews': buffer_views,
    }
    blob = bytearray()
    for view, data in zip(buffer_views, views):
        while len(blob) % 4:
            blob.append(0)
        view['byteOffset'] = len(blob)
        blob.extend(data)
    while len(blob) % 4:
        blob.append(0)
    out['buffers'] = [{'byteLength': len(blob)}]
    text = json.dumps(out, separators=(',', ':')).encode('utf-8')
    text += b' ' * (-len(text) % 4)
    with open(args.ziel, 'wb') as handle:
        handle.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(text) + 8 + len(blob)))
        handle.write(struct.pack('<II', len(text), JSON_CHUNK))
        handle.write(text)
        handle.write(struct.pack('<II', len(blob), BIN_CHUNK))
        handle.write(blob)
    print('Korpus: %d Dreiecke, Deckel: %d Dreiecke (Quelle: %d)' % (len(body.tris), len(lid.tris), len(idx)))
    print('Schnitt %.3f m ueber den Fuessen, Drehpunkt (0, %.3f, %.3f), Datei %.2f MB' % (height, pivot[1], pivot[2], (12 + 16 + len(text) + len(blob)) / 1048576))


if __name__ == '__main__':
    sys.exit(main())
