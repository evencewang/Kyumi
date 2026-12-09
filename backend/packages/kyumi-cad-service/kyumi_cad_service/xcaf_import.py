"""STEP/XCAF occurrence metadata and source appearance, independent of display meshes.

OCCT normalises source units during transfer. Shapes here retain assembled world
placements; serialisation later establishes the canonical measurement identity.
"""
from OCC.Core.APIHeaderSection import APIHeaderSection_MakeHeader
from OCC.Core.STEPCAFControl import STEPCAFControl_Reader
from OCC.Core.TDocStd import TDocStd_Document
from OCC.Core.XCAFDoc import XCAFDoc_DocumentTool
from OCC.Core.XCAFPrs import xcafprs, XCAFPrs_IndexedDataMapOfShapeStyle
from OCC.Core.TDF import TDF_LabelSequence, TDF_Label, TDF_Tool
from OCC.Core.TCollection import TCollection_AsciiString
from OCC.Core.TColStd import TColStd_SequenceOfAsciiString
from OCC.Core.TopLoc import TopLoc_Location
from OCC.Core.TopoDS import TopoDS_Compound, TopoDS_Iterator
from OCC.Core.BRep import BRep_Builder
from OCC.Core.TopAbs import TopAbs_SOLID, TopAbs_FACE
from OCC.Core.TopTools import TopTools_IndexedMapOfShape
from OCC.Core.TopExp import topexp
from OCC.Core.IFSelect import IFSelect_RetDone
from OCC.Core.Quantity import Quantity_TOC_sRGB
from .geometry import OCCT_FAILURES, entities

HELPER_NAMES = {'SOLID', 'COMPOUND', 'COMPSOLID', 'SHELL', 'FACE', 'WIRE', 'EDGE', 'VERTEX'}
# The model's name in the display and its assembly-tree root: fixed, never the upload's file name, so identical bytes
# give identical output (per-definition-work-units design Decision 11, Q1). The app labels the model with its own file
# name, which the engine writes over this one.
MODEL_NAME = 'Model'
GENERIC_NAMES = {'part', 'assembly', 'деталь', 'сборка', *[s.lower() for s in HELPER_NAMES]}


def compound(shapes):
    result = TopoDS_Compound()
    builder = BRep_Builder()
    builder.MakeCompound(result)
    for shape in shapes:
        builder.Add(result, shape)
    return result


def display_groups(shape):
    """Solids plus otherwise-unrepresented faces; never discard open surfaces."""
    solids = entities(shape, TopAbs_SOLID)
    groups = [(solid, False) for solid in solids]
    covered = TopTools_IndexedMapOfShape()
    for solid in solids:
        topexp.MapShapes(solid, TopAbs_FACE, covered)
    loose = [face for face in entities(shape, TopAbs_FACE) if not covered.Contains(face)]
    if loose:
        groups.append((compound(loose), True))
    return groups


def label_name(label):
    return label.GetLabelName() or ''


def preferred_name(instance, definition):
    first, second = label_name(instance), label_name(definition)
    if second and (not first or first.startswith('=>[') or first.casefold() in GENERIC_NAMES):
        return second
    return first or second or 'Unnamed component'


def matrix(location):
    transform = location.Transformation()
    return [[transform.Value(row, col) for col in range(1, 5)] for row in range(1, 4)]


def author_system(model):
    """The STEP header's originating system (FILE_NAME.originating_system), or None when the header has none (L39)."""
    header = APIHeaderSection_MakeHeader(model)
    if not header.HasFn():
        return None
    # The binding can give no originating system (a FILE_NAME with `authorisation` $; harden-cad-conversion).
    system = header.OriginatingSystem()
    text = system.ToCString().strip() if system is not None else ''
    return text or None


def read_step(source):
    """(shape, groups, tree, units, author system) of a STEP file; units are the file's length unit names."""
    reader = STEPCAFControl_Reader()
    reader.SetColorMode(True)
    reader.SetNameMode(True)
    if reader.ReadFile(str(source)) != IFSelect_RetDone:
        raise ValueError('Not a readable STEP file')
    unit_names = [TColStd_SequenceOfAsciiString() for _ in range(3)]
    reader.ChangeReader().FileUnits(*unit_names)
    units = [unit_names[0].Value(i).ToCString() for i in range(1, unit_names[0].Length()+1)]
    system = author_system(reader.ChangeReader().StepModel())
    reader.ChangeReader().SetSystemLengthUnit(1.0)
    document = TDocStd_Document('cad-viewer-lab')
    if not reader.Transfer(document):
        raise ValueError('No transferable STEP geometry')
    shape_tool = XCAFDoc_DocumentTool.ShapeTool(document.Main())
    roots = TDF_LabelSequence()
    shape_tool.GetFreeShapes(roots)
    if not roots.Length():
        raise ValueError('STEP contains no shape')
    styles = XCAFPrs_IndexedDataMapOfShapeStyle()
    for index in range(1, roots.Length()+1):
        xcafprs.CollectStyleSettings(roots.Value(index), TopLoc_Location(), styles)

    def style(shape, fallback=None):
        index = styles.FindIndex(shape)
        if index:
            setting = styles.FindFromIndex(index)
            if setting.IsSetColorSurf():
                rgba = setting.GetColorSurfRGBA()
                rgb = rgba.GetRGB().Values(Quantity_TOC_sRGB)
                return {'color': '#' + ''.join(f'{max(0,min(255,round(c*255))):02x}' for c in rgb),
                        'alpha': rgba.Alpha()}
        return fallback

    def face_styles(shape, inherited):
        faces = TopTools_IndexedMapOfShape()
        topexp.MapShapes(shape, TopAbs_FACE, faces)
        result = [None] * faces.Size()
        def visit(item, fallback):
            current = style(item, fallback)
            if item.ShapeType() == TopAbs_FACE:
                result[faces.FindIndex(item)-1] = current
                return
            iterator = TopoDS_Iterator(item)
            while iterator.More():
                visit(iterator.Value(), current)
                iterator.Next()
        visit(shape, inherited)
        return faces, result

    groups = []
    tree = {'id': '/assembly', 'name': MODEL_NAME, 'children': [], 'partIds': []}
    def visit(label, parent_location, path, parent, inherited=None, depth=0):
        if depth > 128:
            raise ValueError('Assembly nesting exceeds supported depth')
        definition = TDF_Label()
        reference = shape_tool.GetReferredShape(label, definition)
        if not reference:
            definition = label
        local_location = shape_tool.GetLocation(label) if reference else TopLoc_Location()
        world_location = parent_location.Multiplied(local_location)
        local_shape = shape_tool.GetShape(definition)
        world_shape = local_shape.Moved(world_location)
        source_name = preferred_name(label, definition)
        # Exporter-created topology wrappers are grouped into their semantic parent.
        helper = source_name.upper() in HELPER_NAMES and parent is not tree
        node = parent if helper else {
            'id': path, 'name': source_name, 'children': [], 'partIds': [],
            'sourceName': label_name(label), 'definitionName': label_name(definition),
            'placement': matrix(world_shape.Location()),
        }
        if not helper:
            parent['children'].append(node)
        inherited = style(world_shape, inherited)
        children = TDF_LabelSequence()
        shape_tool.GetComponents(definition, children, False)
        if children.Length():
            for index in range(1, children.Length()+1):
                visit(children.Value(index), world_shape.Location(), f'{path}/{index}', node, inherited, depth+1)
        else:
            styled_faces, appearances = face_styles(world_shape, inherited)
            # Occurrences of one XCAF definition are candidate repeats of each other (card G4): the same group of
            # the same definition, placed by `location`. The converter confirms each by a rigid fit of the meshes.
            entry = TCollection_AsciiString()
            TDF_Tool.Entry(definition, entry)
            for number, (group, renderback) in enumerate(display_groups(world_shape)):
                part_id = f'/model/solid-{len(groups)+1}'
                node['partIds'].append(part_id)
                groups.append({'shape': group, 'name': node['name'], 'renderback': renderback,
                               'componentId': node['id'],
                               'definition': f'{entry.ToCString()}#{number}',
                               'placement': [value for row in matrix(world_shape.Location()) for value in row],
                               'appearance': [appearances[styled_faces.FindIndex(face)-1]
                                              for face in entities(group, TopAbs_FACE)]})
        if not helper:
            parent['partIds'].extend(node['partIds'])
    for index in range(1, roots.Length()+1):
        visit(roots.Value(index), TopLoc_Location(), f'/assembly/{index}', tree)
    # Every group shape has its occurrence placement baked before tessellation.
    shape = compound([shape_tool.GetShape(roots.Value(i)) for i in range(1, roots.Length()+1)])
    return shape, groups, tree, units, system


def face_signatures(shape):
    """Intrinsic/trim invariants for source appearance order across BRep serialisation.

    Conservative bounding boxes are unsuitable here: serialising a placed trimmed
    surface can change the box calculation without changing its surface or trim.
    Canonical file integrity still uses the stricter retained-file digest/topology.
    """
    from OCC.Core.BRepGProp import brepgprop
    from OCC.Core.GProp import GProp_GProps
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
    from OCC.Core.BRep import BRep_Tool
    from OCC.Core.TopoDS import topods
    from OCC.Core.TopAbs import TopAbs_VERTEX, TopAbs_EDGE
    result = []
    for face in entities(shape, TopAbs_FACE):
        properties = GProp_GProps()
        brepgprop.SurfaceProperties(face, properties)
        center = properties.CentreOfMass()
        points = []
        for vertex in entities(face, TopAbs_VERTEX):
            point = BRep_Tool.Pnt(topods.Vertex(vertex))
            points.append([point.X(), point.Y(), point.Z()])
        result.append({'type': int(BRepAdaptor_Surface(topods.Face(face)).GetType()),
                       'orientation': int(face.Orientation()),
                       'edgeCount': len(entities(face, TopAbs_EDGE)),
                       'area': properties.Mass(),
                       'center': [center.X(), center.Y(), center.Z()],
                       'vertices': points})
    return result


def same_face_order(source, retained):
    from math import isclose
    if len(source) != len(retained):
        return False
    for first, second in zip(source, retained):
        if any(first[key] != second[key] for key in ('type', 'orientation', 'edgeCount')):
            return False
        if not isclose(first['area'], second['area'], rel_tol=1e-8, abs_tol=1e-8):
            return False
        if len(first['vertices']) != len(second['vertices']):
            return False
        for a, b in zip([first['center'], *first['vertices']], [second['center'], *second['vertices']]):
            if any(not isclose(x,y,rel_tol=1e-10,abs_tol=1e-7) for x,y in zip(a,b)):
                return False
    return True


def face_order_invariant(shape):
    """The cheap face-order invariant (per-definition-work-units design Decision 7), computed on an unmeshed shape: per
    face its surface type, orientation and edge count, its ordered vertex points, and the surface point at the centre
    of its UV bounds (NaN when it cannot be evaluated). No area or centroid integral. Arrays, for a unit record."""
    import numpy as np
    from OCC.Core.BRep import BRep_Tool
    from OCC.Core.BRepAdaptor import BRepAdaptor_Surface
    from OCC.Core.BRepTools import breptools
    from OCC.Core.TopAbs import TopAbs_EDGE, TopAbs_VERTEX
    from OCC.Core.TopoDS import topods
    numbers, counts, points, centres = [], [], [], []
    for item in entities(shape, TopAbs_FACE):
        face = topods.Face(item)
        surface = BRepAdaptor_Surface(face)
        vertices = entities(item, TopAbs_VERTEX)
        numbers.append([int(surface.GetType()), int(item.Orientation()), len(entities(item, TopAbs_EDGE))])
        counts.append(len(vertices))
        for vertex in vertices:
            point = BRep_Tool.Pnt(topods.Vertex(vertex))
            points.append([point.X(), point.Y(), point.Z()])
        try:
            umin, umax, vmin, vmax = breptools.UVBounds(face)
            centre = surface.Value((umin + umax) / 2, (vmin + vmax) / 2)
            centres.append([centre.X(), centre.Y(), centre.Z()])
        except OCCT_FAILURES:
            centres.append([float('nan')] * 3)
    return {'faces': np.array(numbers, dtype=np.int64).reshape(-1, 3), 'vertexCounts': np.array(counts, dtype=np.int64),
            'points': np.array(points, dtype=np.float64).reshape(-1, 3),
            'centres': np.array(centres, dtype=np.float64).reshape(-1, 3)}


def same_face_invariant(source, retained):
    """Two face_order_invariant results agree: types, orientations, edge and vertex counts exactly, points and UV
    centres within same_face_order's tolerances (relative 1e-10, absolute 1e-7); a NaN centre only matches a NaN."""
    import numpy as np
    if not (np.array_equal(source['faces'], retained['faces'])
            and np.array_equal(source['vertexCounts'], retained['vertexCounts'])):
        return False
    for a, b in ((source['points'], retained['points']), (source['centres'], retained['centres'])):
        if a.shape != b.shape:
            return False
        limit = np.maximum(1e-10 * np.maximum(np.abs(a), np.abs(b)), 1e-7)
        both_nan = np.isnan(a) & np.isnan(b)
        if not (both_nan | (np.abs(a - b) <= limit)).all():
            return False
    return True
