// Live presence (add-live-presence design D12): a part's frame, for the `pointer` event and the remote pointers. The
// display bakes every part into model millimetres (display-format.js), so a part's group starts where the part sits in
// the assembly; explode moves the group (view-effects.js) and isolate only hides parts. So:
//
// - the part's own frame is its group's: a point there (`pointLocalMm`) follows the part through explode, and the
//   group's world matrix puts it back on the part as drawn now;
// - the model point (`pointMm`) is the scene point less the part's offset, the source millimetres every saved spot
//   uses (pins and measurements: main.js partOffset).
//
// `groups()`: the library's part groups by part id (viewer.nestedGroup.groups). `Vector3`: three's, from the viewer.
export function createPartFrames({groups, Vector3}) {
  const finite = point => Array.isArray(point) && point.length === 3 && point.every(Number.isFinite);
  return function frameOf(partId) {
    const group = partId ? groups()?.[partId] : null;
    if (!group?.matrixWorld || !group.position || typeof group.worldToLocal !== 'function') return null;
    group.updateWorldMatrix(true, false);
    return {
      toLocal: point => (finite(point) ? group.worldToLocal(new Vector3(point[0], point[1], point[2])).toArray() : null),
      toWorld: local => (finite(local) ? group.localToWorld(new Vector3(local[0], local[1], local[2])).toArray() : null),
      toModel: point => (finite(point) ? [point[0] - group.position.x, point[1] - group.position.y, point[2] - group.position.z] : null),
    };
  };
}
