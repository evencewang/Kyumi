import {HEAD_CLEARANCE} from './marks.js';

// Pin heads avoiding each other, and the count bubble (card PN2; DECISIONS "New requests before the cards", Pin extras 4
// and 6; plan review gap 15). Pure: no DOM. pin-view.js runs it only when the view settles (the 90 ms timer that also
// runs occlusion), never during an orbit or a drag; between runs each head keeps its last nudge and each bubble its
// members, so a moving view costs a map lookup per pin.
//
// - Heads that overlap each other, a Measure tag or the Measure card are nudged apart, each by at most MAX_NUDGE_PX.
//   Their leaders follow (the foot never moves).
// - Three or more heads overlapping within one head size merge into one bubble at once; so do heads that nudging could
//   not separate. A bubble is an ink disc with the count, ringed in the worst severity among its pins (Critical over
//   Major over Minor), and fades only when every pin in it is faded (pin-visibility.js).
// - Heads are also kept clear of the viewer chrome (the side card, the cube, the pill, the tree, the Measure card):
//   moved out the shortest way, not limited to MAX_NUDGE_PX, when the pin's foot is itself clear of that cover (PN1
//   review 10: a dragged head could sit under the side card or the cube after an orbit).
// - Pins that must stay plain heads never merge: the draft, the open pin, the pin lit by its menu, and a head being
//   dragged (the last three of those and the draft are not moved either; the open pin may be nudged).

// Half a head with its halo (17.5 px): two heads overlap when their centres are closer than one head size.
export const HEAD_RADIUS = HEAD_CLEARANCE;
export const HEAD_SIZE = HEAD_RADIUS * 2;
// The bubble is a touch larger than a head (the chosen design draws it 14 against a head's 13).
export const BUBBLE_RADIUS = 18.5;
// A nudge never moves a head further than this from where it would sit (gap 15).
export const MAX_NUDGE_PX = 24;
// Space kept between two heads once nudged apart, and between a head and a tag.
export const HEAD_GAP_PX = 2;
// Nudging failed when a pair still overlaps by more than this.
export const OVERLAP_TOLERANCE_PX = 1;
// Three or more heads overlapping within one head size merge without trying to nudge them.
export const MERGE_AT = 3;
// Hysteresis (code review 5): heads that were in one bubble stay merged until they are this much further apart than
// one head size, so a bubble does not flicker at the threshold.
export const SPLIT_SLACK_PX = 4;
const ITERATIONS = 24;
const ROUNDS = 4;

const SEVERITY_RANK = Object.freeze({critical: 3, major: 2, minor: 1});
const isNumber = value => typeof value === 'number' && Number.isFinite(value);

// The ring of a bubble: the worst severity among its pins (Critical over Major over Minor). A pin without a known
// severity reads as Major, as its head does.
export function bubbleSeverity(severities = []) {
  let best = null, rank = 0;
  for (const value of severities) {
    const key = SEVERITY_RANK[value] ? value : 'major';
    if (SEVERITY_RANK[key] > rank) { best = key; rank = SEVERITY_RANK[key]; }
  }
  return best || 'major';
}

// A bubble fades only when every pin in it is faded.
export const bubbleFaded = (faded = []) => faded.length > 0 && faded.every(Boolean);

// A bubble's key: its pins' ids, sorted, so the same group keeps the same key from one layout to the next.
export const bubbleKey = ids => [...ids].sort().join('|');

// Every pair of points closer than `reach`, found through a grid of `reach`-sized cells (code review 10: the layout
// stays near linear for many spread heads). Calls visit(i, j) with i < j.
export function nearPairs(points, reach, visit) {
  if (points.length < 2) return;
  const size = Math.max(reach, 1);
  const cells = new Map();
  points.forEach((point, index) => {
    const key = `${Math.floor(point.x / size)},${Math.floor(point.y / size)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(index);
  });
  points.forEach((point, i) => {
    const cx = Math.floor(point.x / size), cy = Math.floor(point.y / size);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const j of cells.get(`${cx + dx},${cy + dy}`) || []) {
        if (j <= i) continue;
        if (Math.hypot(points[j].x - point.x, points[j].y - point.y) < reach) visit(i, j);
      }
    }
  });
}

// The crowds that merge at once (code review 3): a head with at least two neighbours within one head size, with those
// neighbours, never chained further: the most crowded head takes its free neighbours first, then the next. Heads that
// shared a bubble last time count as neighbours up to SPLIT_SLACK_PX further (code review 5). Returns groups of ids.
function crowds(heads, previous) {
  const neighbours = heads.map(() => []);
  const together = (a, b) => previous && previous.get(a.id) && previous.get(a.id) === previous.get(b.id);
  nearPairs(heads, HEAD_SIZE + SPLIT_SLACK_PX, (i, j) => {
    const d = Math.hypot(heads[j].x - heads[i].x, heads[j].y - heads[i].y);
    if (d < HEAD_SIZE || together(heads[i], heads[j])) { neighbours[i].push(j); neighbours[j].push(i); }
  });
  const order = heads.map((_, index) => index).filter(index => neighbours[index].length >= MERGE_AT - 1)
    .sort((a, b) => neighbours[b].length - neighbours[a].length || (heads[a].id < heads[b].id ? -1 : 1));
  const taken = new Set();
  const groups = [];
  for (const seed of order) {
    if (taken.has(seed)) continue;
    const group = [seed, ...neighbours[seed].filter(index => !taken.has(index))];
    if (group.length < MERGE_AT) continue;
    for (const index of group) taken.add(index);
    groups.push(group.map(index => heads[index].id));
  }
  return groups;
}

// A stable push direction for two items at the same point: from their feet when those differ, else by their order.
function splitDirection(a, b, index) {
  const fx = (b.anchor?.x ?? 0) - (a.anchor?.x ?? 0), fy = (b.anchor?.y ?? 0) - (a.anchor?.y ?? 0);
  const length = Math.hypot(fx, fy);
  if (length > 1e-6) return {x: fx / length, y: fy / length};
  const angle = index * 2.399963; // the golden angle: distinct directions for any number of coincident heads
  return {x: Math.cos(angle), y: Math.sin(angle)};
}

// Push a circle out of a rectangle the shortest way; null when they do not overlap.
export function outOfRect(circle, rect, gap = HEAD_GAP_PX) {
  const r = circle.r + gap;
  const left = rect.x - r, right = rect.x + rect.width + r, top = rect.y - r, bottom = rect.y + rect.height + r;
  if (circle.x <= left || circle.x >= right || circle.y <= top || circle.y >= bottom) return null;
  // Inside the grown box: a corner region only counts when the circle actually reaches the corner.
  const nx = Math.min(rect.x + rect.width, Math.max(rect.x, circle.x)), ny = Math.min(rect.y + rect.height, Math.max(rect.y, circle.y));
  const insideRect = nx === circle.x && ny === circle.y;
  if (!insideRect) {
    const dx = circle.x - nx, dy = circle.y - ny, distance = Math.hypot(dx, dy);
    if (distance >= r) return null;
    return {x: dx / distance * (r - distance), y: dy / distance * (r - distance)};
  }
  const moves = [{x: left - circle.x, y: 0}, {x: right - circle.x, y: 0}, {x: 0, y: top - circle.y}, {x: 0, y: bottom - circle.y}];
  return moves.reduce((best, move) => Math.hypot(move.x, move.y) < Math.hypot(best.x, best.y) ? move : best);
}

const insideRect = (point, rect) => point && point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height;
const clampLength = (vector, limit) => {
  const length = Math.hypot(vector.x, vector.y);
  return length > limit ? {x: vector.x / length * limit, y: vector.y / length * limit} : vector;
};

// Nudge items apart (in place: each item's `dx`, `dy`). Items: {x, y (where it would sit), r, anchor, fixed, limit}.
// `tags` are rectangles the heads keep off within the limit. Returns the pairs of movable items still overlapping.
function relax(items, tags, bounds, covers = []) {
  const position = item => ({x: item.x + item.dx, y: item.y + item.dy});
  for (let pass = 0; pass < ITERATIONS; pass++) {
    let moved = false;
    const at = items.map(position);
    const reach = 2 * Math.max(HEAD_RADIUS, BUBBLE_RADIUS, ...items.map(item => item.r)) + HEAD_GAP_PX;
    const pairs = [];
    nearPairs(at, reach, (i, j) => pairs.push([i, j]));
    for (const [i, j] of pairs) {
      {
        const a = items[i], b = items[j];
        if (a.fixed && b.fixed) continue;
        const pa = position(a), pb = position(b);
        const need = a.r + b.r + HEAD_GAP_PX;
        let vx = pb.x - pa.x, vy = pb.y - pa.y;
        let distance = Math.hypot(vx, vy);
        if (distance >= need - 1e-6) continue;
        if (distance < 1e-6) { const split = splitDirection(a, b, i + j); vx = split.x; vy = split.y; distance = 0; }
        else { vx /= distance; vy /= distance; }
        const push = need - distance;
        const shareA = a.fixed ? 0 : b.fixed ? 1 : 0.5, shareB = 1 - shareA;
        if (shareA) { a.dx -= vx * push * shareA; a.dy -= vy * push * shareA; }
        if (shareB) { b.dx += vx * push * shareB; b.dy += vy * push * shareB; }
        moved = true;
      }
    }
    for (const item of items) {
      if (item.fixed) continue;
      for (const rect of tags) {
        const move = outOfRect({...position(item), r: item.r}, rect);
        if (move) { item.dx += move.x; item.dy += move.y; moved = true; }
      }
      // The limit counts from the item's base: where it sits, moved out of the chrome first (code review 4).
      const bx = item.bx || 0, by = item.by || 0;
      const limited = clampLength({x: item.dx - bx, y: item.dy - by}, item.limit);
      item.dx = bx + limited.x; item.dy = by + limited.y;
      if (bounds) {
        const at = position(item);
        const x = Math.min(bounds.width - item.r, Math.max(item.r, at.x)), y = Math.min(bounds.height - item.r, Math.max(item.r, at.y));
        // Keeping inside the canvas never pulls a head further than it would sit anyway.
        if (bounds.width > 2 * item.r && Math.hypot(x - item.x - bx, y - item.y - by) <= item.limit) { item.dx = x - item.x; item.dy = y - item.y; }
      }
      // The chrome stays a wall while heads part: never nudged back under a cover its foot is clear of.
      for (const rect of covers) {
        if (insideRect(item.anchor, rect)) continue;
        const move = outOfRect({...position(item), r: item.r}, rect, 0);
        if (move) { item.dx += move.x; item.dy += move.y; }
      }
      // And the stage edge.
      intoBounds(item, bounds);
    }
    if (!moved) break;
  }
  const failed = [];
  nearPairs(items.map(position), 2 * Math.max(HEAD_RADIUS, BUBBLE_RADIUS), (i, j) => {
    const a = items[i], b = items[j];
    if (!a.mergeable || !b.mergeable) return;
    const pa = position(a), pb = position(b);
    if (Math.hypot(pb.x - pa.x, pb.y - pa.y) < a.r + b.r - OVERLAP_TOLERANCE_PX) failed.push([i, j]);
  });
  return failed;
}

// Move an item out of the chrome covers its foot is not under, the shortest way, inside the canvas.
function clearOfCovers(item, covers, bounds) {
  const before = {dx: item.dx, dy: item.dy};
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const rect of covers) {
      if (insideRect(item.anchor, rect)) continue;
      const at = {x: item.x + item.dx, y: item.y + item.dy};
      const move = outOfRect({...at, r: item.r}, rect, 0);
      if (!move) continue;
      const next = {x: at.x + move.x, y: at.y + move.y};
      if (bounds && (next.x < item.r || next.y < item.r || next.x > bounds.width - item.r || next.y > bounds.height - item.r)) {
        // Out of the canvas that way: try the other ways out of the same cover.
        const r = item.r;
        const ways = [{x: rect.x - r, y: at.y}, {x: rect.x + rect.width + r, y: at.y}, {x: at.x, y: rect.y - r}, {x: at.x, y: rect.y + rect.height + r}]
          .filter(point => point.x >= r && point.y >= r && point.x <= bounds.width - r && point.y <= bounds.height - r)
          .sort((p, q) => Math.hypot(p.x - at.x, p.y - at.y) - Math.hypot(q.x - at.x, q.y - at.y));
        if (!ways.length) continue;
        item.dx = ways[0].x - item.x; item.dy = ways[0].y - item.y;
      } else { item.dx += move.x; item.dy += move.y; }
      moved = true;
    }
    if (!moved) break;
  }
  return item.dx !== before.dx || item.dy !== before.dy;
}

// The stage edge is a wall like the chrome (wave 1 regression f4, coordinator call): a head whose foot is on screen is
// moved fully on screen, however far; when the canvas is too small for it, it stays and fades (see `blocked`).
function intoBounds(item, bounds) {
  if (!bounds || !item.anchor || !insideRect(item.anchor, {x: 0, y: 0, width: bounds.width, height: bounds.height})) return;
  const r = item.r;
  if (bounds.width < 2 * r || bounds.height < 2 * r) return;
  const at = {x: item.x + item.dx, y: item.y + item.dy};
  const x = Math.min(bounds.width - r, Math.max(r, at.x)), y = Math.min(bounds.height - r, Math.max(r, at.y));
  item.dx += x - at.x; item.dy += y - at.y;
}
const outOfBounds = (at, r, bounds) => Boolean(bounds) && (at.x - r < -OVERLAP_TOLERANCE_PX || at.y - r < -OVERLAP_TOLERANCE_PX
  || at.x + r > bounds.width + OVERLAP_TOLERANCE_PX || at.y + r > bounds.height + OVERLAP_TOLERANCE_PX);

// The layout. `heads`: [{id, x, y (the head's own place, canvas px), anchor {x, y} (its foot), severity, faded,
// keep (never merges: draft, open, lit, dragged), fixed (never moves: draft, lit, dragged)}]. `tags`: Measure tags as
// {x, y, width, height}; `covers`: the chrome, the same. `bounds`: {width, height} of the canvas. `groups`: bubble keys
// to keep as they are (a fanned bubble keeps its pins while it is open).
// Returns {nudges: Map id → {dx, dy}, bubbles: [{key, ids, x, y, dx, dy}], memberOf: Map id → key}.
// `previous`: last layout's Map id → bubble key (hysteresis). `hides`: rectangles (the parts tree, the side card, the
// Measure card) a pin whose foot lies under is not drawn at all (wave 1 visual 5 and 6); those ids come back in `covered`.
// A kept group may be {ids, dx, dy, r}: a fanned bubble where it was opened, taking the room of its whole ring (`r`), so
// the heads round it nudge off the ring (wave 1 visual 4).
export function layoutPins(heads = [], {tags = [], covers = [], hides = [], bounds = null, keepGroups = [], previous = null} = {}) {
  const covered = new Set();
  const valid = heads.filter(head => head && head.id && isNumber(head.x) && isNumber(head.y))
    // The draft, the open, lit or dragged pin always draw (call 4 follow-up), even with the foot under a hiding cover.
    .filter(head => { const under = !head.keep && head.anchor && hides.some(rect => insideRect(head.anchor, rect)); if (under) covered.add(head.id); return !under; })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byId = new Map(valid.map(head => [head.id, head]));
  // Groups already decided (a fanned bubble): kept whole.
  const keptSpec = new Map();
  const kept = keepGroups.map(group => {
    const spec = Array.isArray(group) ? {ids: group} : group;
    const ids = (spec.ids || []).filter(id => byId.has(id));
    if (ids.length >= 2) keptSpec.set(ids[0], spec);
    return ids;
  }).filter(ids => ids.length >= 2);
  const inKept = new Set(kept.flat());
  // Every mergeable head starts in its own group; three or more overlapping within one head size merge at once.
  const free = valid.filter(head => !head.keep && !inKept.has(head.id));
  const crowded = crowds(free, previous);
  const inCrowd = new Set(crowded.flat());
  let groups = [...kept, ...crowded, ...free.filter(head => !inCrowd.has(head.id)).map(head => [head.id])];
  const plain = valid.filter(head => head.keep && !inKept.has(head.id));

  let items = [];
  for (let round = 0; round < ROUNDS; round++) {
    items = [
      ...plain.map(head => ({ids: [head.id], x: head.x, y: head.y, dx: 0, dy: 0, r: HEAD_RADIUS, anchor: head.anchor, fixed: Boolean(head.fixed),
        limit: MAX_NUDGE_PX, mergeable: false, plain: true})),
      ...groups.map(ids => {
        const members = ids.map(id => byId.get(id));
        const single = members.length === 1;
        const x = members.reduce((sum, head) => sum + head.x, 0) / members.length, y = members.reduce((sum, head) => sum + head.y, 0) / members.length;
        const anchor = single ? members[0].anchor : {x: members.reduce((sum, head) => sum + (head.anchor?.x ?? head.x), 0) / members.length,
          y: members.reduce((sum, head) => sum + (head.anchor?.y ?? head.y), 0) / members.length};
        // A fanned bubble stays where it was opened until it closes.
        const open = inKept.has(ids[0]);
        const spec = open ? keptSpec.get(ids[0]) : null;
        return {ids, x, y, dx: spec?.dx || 0, dy: spec?.dy || 0, r: spec?.r || (single ? HEAD_RADIUS : BUBBLE_RADIUS), anchor, fixed: open,
          limit: MAX_NUDGE_PX, mergeable: !open, kept: open};
      }),
    ];
    // Out of the chrome first, as each item's base; the nudges then work from there, so a head moved out from under a
    // cover is parted from the heads it lands among, or merged with them (code review 4).
    for (const item of items) {
      if (item.fixed) continue;
      clearOfCovers(item, covers, bounds);
      intoBounds(item, bounds);
      item.bx = item.dx; item.by = item.dy;
    }
    const failed = relax(items, tags, bounds, covers);
    if (!failed.length) break;
    // Nudging could not separate them: merge each failing pair's groups, and try again.
    const parent = items.map((_, index) => index);
    const find = index => { while (parent[index] !== index) index = parent[index] = parent[parent[index]]; return index; };
    for (const [i, j] of failed) parent[find(j)] = find(i);
    const merged = new Map();
    items.forEach((item, index) => {
      if (!item.mergeable) return;
      const root = find(index);
      if (!merged.has(root)) merged.set(root, []);
      merged.get(root).push(...item.ids);
    });
    const keptGroups = groups.filter(ids => inKept.has(ids[0]));
    groups = [...keptGroups, ...merged.values()];
  }

  // Stack-top visual call 4 (the wave 1 ruling: a head clears the chrome or hides): a head or bubble that could not get
  // out of a cover its foot is clear of (no room between two walls, such as the open view pill and the side card) is not
  // drawn, as a foot under a hiding cover is not; it is tried again at the next layout. The draft, the open, lit or
  // dragged pin and an open fan always draw.
  items = items.filter(item => {
    if (item.plain || item.kept || item.fixed) return true;
    const at = {x: item.x + item.dx, y: item.y + item.dy, r: item.r - OVERLAP_TOLERANCE_PX};
    if (!covers.some(rect => !insideRect(item.anchor, rect) && outOfRect(at, rect, 0))) return true;
    for (const id of item.ids) covered.add(id);
    return false;
  });

  const nudges = new Map(), bubbles = [], memberOf = new Map();
  // Tags are walls (wave 1 visual 2): a head or bubble still over a Measure tag after nudging, within its 24 px, fades.
  const blocked = new Set();
  // So does a head the ring of an open fan still covers after its 24 px (wave 1 visual 4).
  const rings = items.filter(item => item.kept).map(item => ({x: item.x + item.dx, y: item.y + item.dy, r: item.r}));
  const ringBlocked = new Set();
  for (const item of items) {
    if (item.kept || item.fixed) continue;
    const at = {x: item.x + item.dx, y: item.y + item.dy, r: item.r - OVERLAP_TOLERANCE_PX};
    const underRing = rings.some(ring => Math.hypot(ring.x - at.x, ring.y - at.y) < ring.r + at.r);
    // A head whose foot is on screen that still does not fit inside the canvas fades too.
    const offEdge = Boolean(item.anchor) && Boolean(bounds) && insideRect(item.anchor, {x: 0, y: 0, width: bounds.width, height: bounds.height})
      && outOfBounds({x: item.x + item.dx, y: item.y + item.dy}, item.r, bounds);
    const id = item.ids.length === 1 ? item.ids[0] : bubbleKey(item.ids);
    if (underRing || offEdge) ringBlocked.add(id);
    if (underRing || offEdge || tags.some(rect => outOfRect(at, rect, 0))) blocked.add(id);
  }
  for (const item of items) {
    if (item.ids.length === 1) {
      if (Math.abs(item.dx) > 1e-6 || Math.abs(item.dy) > 1e-6) nudges.set(item.ids[0], {dx: item.dx, dy: item.dy});
      continue;
    }
    const key = bubbleKey(item.ids);
    const ids = [...item.ids].sort();
    for (const id of ids) memberOf.set(id, key);
    bubbles.push({key, ids, x: item.x + item.dx, y: item.y + item.dy, dx: item.dx, dy: item.dy});
  }
  return {nudges, bubbles, memberOf, blocked, ringBlocked, covered};
}

// Which heads and bubbles of a layout lie over a tag, where they are drawn (`heads` as given to layoutPins): the tags move
// once more after the last layout pass, so the fading is settled against where they end (wave 1 visual 2).
export function blockedByTags(layout, heads, tags) {
  const over = circle => tags.some(rect => outOfRect({...circle, r: circle.r - OVERLAP_TOLERANCE_PX}, rect, 0));
  const drawn = new Set(heads.map(head => head.id));
  const next = new Set();
  for (const head of heads) {
    if (layout.memberOf.has(head.id) || layout.covered?.has(head.id) || head.fixed) continue;
    const nudge = layout.nudges.get(head.id);
    if (over({x: head.x + (nudge?.dx || 0), y: head.y + (nudge?.dy || 0), r: HEAD_RADIUS})) next.add(head.id);
  }
  for (const bubble of layout.bubbles) if (bubble.ids.every(id => drawn.has(id)) && over({x: bubble.x, y: bubble.y, r: BUBBLE_RADIUS})) next.add(bubble.key);
  return next;
}

// The room a fanned ring takes round its bubble's centre, for the layout (wave 1 visual 4).
export const fanReach = count => fanRing(count).radius + HEAD_RADIUS;

// The fan (a bubble clicked open): its pins on a ring round the bubble, the first at the top, going clockwise, far
// enough apart that no two heads touch and clear of the bubble in the middle. Offsets from the bubble's centre, in
// the order given. Moved as a whole to stay inside the canvas (`shift`).
export function fanRing(count, {centre = null, bounds = null, covers = []} = {}) {
  if (!(count > 0)) return {radius: 0, offsets: [], shift: {x: 0, y: 0}};
  const chord = HEAD_SIZE + HEAD_GAP_PX * 2;
  const radius = Math.max(BUBBLE_RADIUS + HEAD_RADIUS + HEAD_GAP_PX * 2, count > 1 ? chord / (2 * Math.sin(Math.PI / count)) : 0);
  const offsets = Array.from({length: count}, (_, index) => {
    const angle = -Math.PI / 2 + index * 2 * Math.PI / count;
    return {x: Math.cos(angle) * radius, y: Math.sin(angle) * radius};
  });
  let shift = {x: 0, y: 0};
  if (centre && bounds) {
    const reach = radius + HEAD_RADIUS;
    const fit = (value, size) => size < 2 * reach ? size / 2 - value : Math.min(size - reach, Math.max(reach, value)) - value;
    shift = {x: fit(centre.x, bounds.width), y: fit(centre.y, bounds.height)};
    // Out from under the chrome (code review 8): the whole ring the shortest way, staying inside the canvas.
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (const rect of covers || []) {
        const at = {x: centre.x + shift.x, y: centre.y + shift.y};
        const move = outOfRect({...at, r: reach}, rect, HEAD_GAP_PX);
        if (!move) continue;
        const next = {x: at.x + move.x, y: at.y + move.y};
        if (next.x < reach || next.y < reach || next.x > bounds.width - reach || next.y > bounds.height - reach) continue;
        shift = {x: shift.x + move.x, y: shift.y + move.y};
        moved = true;
      }
      if (!moved) break;
    }
  }
  return {radius, offsets, shift};
}
