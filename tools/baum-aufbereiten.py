"""
Bereitet den toten Baum fuer das Spiel auf: bringt ihn auf Meter, setzt den Fuss des Stamms in den Ursprung und verkleinert die Texturen.

Der Meshy-Baum ("Twin Trunk Gnarled Tree") ist ein einziges Netz mit knapp 2900 Dreiecken, aber vier 2048er-PNG-Texturen (gut 16 MB).
Das Skript behaelt das Netz, wie es ist, und macht nur drei Dinge:

  1. Es skaliert auf eine feste Hoehe (--hoehe, Vorgabe 3 Meter) und stellt den Baum mit den Wurzeln auf Hoehe 0.
  2. Es setzt den Ursprung auf X/Z unter den Stamm (Mitte der Eckpunkte in den untersten Prozent, --fuss) und nicht in die Mitte der
     Krone. Das Spiel stellt ihn mit diesem Fusspunkt auf seinen Platz, und der Kreis, der ihm im Weg steht, liegt damit am Stamm.
  3. Es verkleinert die Texturen auf --textur Pixel (Farbe und Normalen als JPEG). Die Leuchtkarte der Quelle ist praktisch schwarz und
     faellt weg; die Metall/Rauheit-Karte faellt ebenfalls weg, denn totes Holz ist mattes Holz: das Material bekommt eine feste Rauheit
     (--rauheit) und kein Metall (das Spiel hat keine Umgebung, in der sich Metall spiegeln koennte).

Es braucht kein Blender, nur Python 3 mit Pillow und NumPy:

  python tools/baum-aufbereiten.py baum-original.glb public/models/welt/baum-tot.glb
  python tools/baum-aufbereiten.py baum-original.glb ziel.glb --hoehe 3 --textur 1024 --qualitaet 85

--hoehe: Hoehe des Baums in Metern nach dem Skalieren (Vorgabe 3.0). Das Spiel bringt ihn ohnehin auf die Hoehen aus
         CONFIG.scenery.trees; die Datei ist darum in Metern, damit sie sich im Modell-Pruefer (modell.html) richtig messen laesst.
--textur: Kantenlaenge der Texturen in Pixeln (Vorgabe 1024).
--qualitaet: JPEG-Qualitaet der Farbkarte (Vorgabe 85); die Normalenkarte bekommt immer 92, JPEG-Rauschen darin faellt als Falten auf.
--rauheit: feste Rauheit des Materials (Vorgabe 0.9).
--fuss: Anteil der Hoehe, aus dem der Fusspunkt des Stamms bestimmt wird (Vorgabe 0.03).

Die Datei enthaelt einen Knoten "Baum" mit einem Netz und einem Material.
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


def shrink_image(raw, size, quality):
    picture = Image.open(io.BytesIO(raw))
    picture.load()
    # Ein paar Bildpunkte am Rand der Inseln haben nicht ganz volle Deckkraft; das ist Rauschen. Erst eine Spur Durchsichtiges warnt.
    if picture.mode == 'RGBA' and (np.asarray(picture.getchannel('A')) < 128).mean() > 0.001:
        print('  Achtung: die Textur hat durchsichtige Stellen; sie fallen weg (das Material ist undurchsichtig).')
    if size and max(picture.size) > size:
        picture = picture.resize((size, size * picture.height // picture.width), Image.LANCZOS)
    out = io.BytesIO()
    picture.convert('RGB').save(out, 'JPEG', quality=quality, optimize=True, subsampling=0)
    return out.getvalue(), picture.size


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('quelle')
    parser.add_argument('ziel')
    parser.add_argument('--hoehe', type=float, default=3.0)
    parser.add_argument('--textur', type=int, default=1024)
    parser.add_argument('--qualitaet', type=int, default=85)
    parser.add_argument('--rauheit', type=float, default=0.9)
    parser.add_argument('--fuss', type=float, default=0.03)
    args = parser.parse_args()

    document, binary = read_glb(args.quelle)
    if len(document['meshes']) != 1 or len(document['meshes'][0]['primitives']) != 1:
        raise SystemExit('Erwartet wird genau ein Netz mit einem Primitiv.')
    primitive = document['meshes'][0]['primitives'][0]
    pos = read_accessor(document, binary, primitive['attributes']['POSITION']).astype(np.float64)
    normal = read_accessor(document, binary, primitive['attributes']['NORMAL']).astype(np.float32)
    uv = read_accessor(document, binary, primitive['attributes']['TEXCOORD_0']).astype(np.float32)
    index = read_accessor(document, binary, primitive['indices']).reshape(-1).astype(np.uint32)
    for node in document['nodes']:
        if any(key in node for key in ('translation', 'rotation', 'scale', 'matrix')):
            raise SystemExit('Der Knoten "%s" ist verschoben oder gedreht; das Skript erwartet die Eckpunkte im Weltmass.' % node.get('name'))

    # Auf Meter bringen: Wurzeln auf Hoehe 0, X und Z unter dem Stamm.
    low = pos[:, 1].min()
    height = pos[:, 1].max() - low
    foot = pos[pos[:, 1] < low + args.fuss * height]
    origin = np.array([foot[:, 0].mean(), low, foot[:, 2].mean()])
    scale = args.hoehe / height
    pos = ((pos - origin) * scale).astype('<f4')
    # Gleichmaessiges Skalieren laesst die Normalen unberuehrt.

    views = []
    buffer_views = []
    accessors = []

    def add_view(data, target=None):
        views.append(bytes(data))
        view = {'buffer': 0, 'byteOffset': 0, 'byteLength': len(data)}
        if target:
            view['target'] = target
        buffer_views.append(view)
        return len(buffer_views) - 1

    attributes = {}
    for key, array, kind in (('POSITION', pos, 'VEC3'), ('NORMAL', normal, 'VEC3'), ('TEXCOORD_0', uv, 'VEC2')):
        accessor = {'bufferView': add_view(array.astype('<f4').tobytes(), 34962), 'componentType': 5126, 'count': int(array.shape[0]), 'type': kind}
        if key == 'POSITION':
            accessor['min'] = [float(x) for x in array.min(0)]
            accessor['max'] = [float(x) for x in array.max(0)]
        accessors.append(accessor)
        attributes[key] = len(accessors) - 1
    wide = len(pos) > 65535
    data = index.astype('<u4' if wide else '<u2')
    accessors.append({'bufferView': add_view(data.tobytes(), 34963), 'componentType': 5125 if wide else 5123, 'count': int(data.shape[0]), 'type': 'SCALAR'})
    indices = len(accessors) - 1

    # Texturen: Farbe und Normalen bleiben (verkleinert), Leuchtkarte und Metall/Rauheit fallen weg.
    material = document['materials'][primitive['material']]
    pbr = material['pbrMetallicRoughness']
    new_pbr = {'metallicFactor': 0.0, 'roughnessFactor': args.rauheit}
    new_material = {'name': 'Baum', 'pbrMetallicRoughness': new_pbr, 'alphaMode': 'OPAQUE', 'doubleSided': True}
    images = []
    textures = []
    for key, holder, role, quality in (('baseColorTexture', pbr, 'farbe', args.qualitaet), ('normalTexture', material, 'normal', 92)):
        reference = holder.get(key)
        if reference is None:
            continue
        image = document['images'][document['textures'][reference['index']]['source']]
        view = document['bufferViews'][image['bufferView']]
        start = view.get('byteOffset', 0)
        raw = binary[start:start + view['byteLength']]
        jpeg, size = shrink_image(raw, args.textur, quality)
        print('  %s: %.2f MB -> %d x %d, %.2f MB' % (role, len(raw) / 1048576, size[0], size[1], len(jpeg) / 1048576))
        images.append({'mimeType': 'image/jpeg', 'bufferView': add_view(jpeg)})
        textures.append({'sampler': 0, 'source': len(images) - 1})
        target = new_material if key == 'normalTexture' else new_pbr
        target[key] = {'index': len(textures) - 1}

    out = {
        'asset': {'version': '2.0', 'generator': 'tools/baum-aufbereiten.py'},
        'scene': 0,
        'scenes': [{'nodes': [0]}],
        'nodes': [{'name': 'Baum', 'mesh': 0}],
        'meshes': [{'name': 'Baum', 'primitives': [{'attributes': attributes, 'indices': indices, 'material': 0}]}],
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
    low_corner, high_corner = pos.min(0), pos.max(0)
    print('%d Dreiecke, %d Eckpunkte; Faktor %.3f, Fuss der Quelle bei X %.3f, Z %.3f' % (len(index) // 3, len(pos), scale, origin[0], origin[2]))
    print('Hoehe %.2f m, Breite %.2f x %.2f m (X %.2f bis %.2f, Z %.2f bis %.2f), Datei %.2f MB' % (
        high_corner[1], high_corner[0] - low_corner[0], high_corner[2] - low_corner[2],
        low_corner[0], high_corner[0], low_corner[2], high_corner[2], (12 + 16 + len(text) + len(blob)) / 1048576))


if __name__ == '__main__':
    sys.exit(main())
