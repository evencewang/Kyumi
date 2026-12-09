import {capEligible, offsetFacePlane} from './face-tools.js';

// Adapter for the pinned three-cad-viewer 5.0.7 animation and clipping APIs.
// Component helper solids share a trajectory; the retained CAD stays assembled.
const clamp = (value, low, high) => Math.min(high, Math.max(low, Number(value) || 0));

export function componentTrajectories(parts) {
  const groups = new Map();
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    const id = part.componentId || part.id;
    if (!groups.has(id)) groups.set(id, {ids: [], min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity]});
    const component = groups.get(id);
    component.ids.push(part.id);
    const vertices = part.shape?.vertices || [];
    for (let i = 0; i < vertices.length; i++) {
      const axis = i % 3, value = vertices[i];
      component.min[axis] = Math.min(component.min[axis], value);
      component.max[axis] = Math.max(component.max[axis], value);
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
    }
  }
  if (!min.every(Number.isFinite)) return {tracks: [], bounds: null, componentCount: 0};
  const centre = min.map((v, i) => (v + max[i]) / 2);
  const diagonal = Math.hypot(...max.map((v, i) => v - min[i]));
  const components = [...groups.values()].filter(c => c.min.every(Number.isFinite));
  const tracks = [];
  components.forEach((component, index) => {
    let vector = component.min.map((v, i) => ((v + component.max[i]) / 2 - centre[i]) * 1.5);
    // At the assembly centre there is no radial direction. Keep the first central
    // component anchored and separate later central components deterministically.
    if (Math.hypot(...vector) < diagonal * 1e-8 && index > 0) {
      const angle = index * 2.399963229728653;
      vector = [Math.cos(angle) * diagonal * .2, Math.sin(angle) * diagonal * .2, 0];
    }
    for (const id of component.ids) tracks.push({id, vector});
  });
  return {tracks, bounds: {min, max, centre, diagonal}, componentCount: components.length};
}

export function sectionPlane(bounds, axis = 'X', fraction = .5, flip = false) {
  const index = {X: 0, Y: 1, Z: 2}[axis] ?? 0;
  const coordinate = bounds.min[index] + clamp(fraction, 0, 1) * (bounds.max[index] - bounds.min[index]);
  return sectionPlaneAtCoordinate(bounds, axis, coordinate, flip);
}

export function sectionPlaneAtCoordinate(bounds, axis = 'X', coordinate = 0, flip = false) {
  const index = {X: 0, Y: 1, Z: 2}[axis] ?? 0;
  const boundedCoordinate = clamp(coordinate, bounds.min[index], bounds.max[index]);
  const normal = [0, 0, 0]; normal[index] = flip ? 1 : -1;
  return {normal, coordinate: boundedCoordinate, constant: -normal[index] * (boundedCoordinate - bounds.centre[index])};
}

export function disabledSectionPlane(bounds, axis = 'X', flip = false, mode = 'independent') {
  const index = {X: 0, Y: 1, Z: 2}[axis] ?? 0;
  const margin = Math.max(1, bounds.diagonal || 0);
  const cutEverywhere = mode === 'overlap';
  const low = bounds.min[index] - margin;
  const high = bounds.max[index] + margin;
  const coordinate = flip
    ? (cutEverywhere ? high : low)
    : (cutEverywhere ? low : high);
  const normal = [0, 0, 0]; normal[index] = flip ? 1 : -1;
  return {normal, coordinate, constant: -normal[index] * (coordinate - bounds.centre[index])};
}

function setMaterialVisible(object, visible) {
  const materials = Array.isArray(object?.material) ? object.material : object?.material ? [object.material] : [];
  for (const material of materials) material.visible = visible;
}

function frontIsVisible(group) {
  const materials = Array.isArray(group?.front?.material) ? group.front.material : group?.front?.material ? [group.front.material] : [];
  return materials.some(material => material.visible !== false);
}

function removeSectionHelpers(viewer) {
  if (!viewer.ready || !viewer.rendered?.scene) return;
  const helperGroup = viewer.rendered.scene.children.find(child => child.name === 'LabSectionHelpers');
  if (!helperGroup) return;
  viewer.rendered.scene.remove(helperGroup);
  helperGroup.traverse(object => {
    object.geometry?.dispose?.();
    const materials = Array.isArray(object.material) ? object.material : object.material ? [object.material] : [];
    materials.forEach(material => material.dispose?.());
  });
}

function updateSectionHelpers(viewer, settings, bounds) {
  const existing = viewer.rendered.scene.children.find(child => child.name === 'LabSectionHelpers');
  if (!settings.showHelpers && !existing) return;
  const THREE = globalThis.window?.THREE;
  if (!THREE) throw new Error('three-cad-viewer did not expose its Three.js runtime');
  let helperGroup = existing;
  const size = Math.max(bounds.diagonal * 1.2, 1);
  if (!helperGroup) {
    helperGroup = new THREE.Group();
    helperGroup.name = 'LabSectionHelpers';
    for (const axis of ['X', 'Y', 'Z', 'Face']) {
      const geometry = new THREE.PlaneGeometry(size, size);
      const material = new THREE.MeshBasicMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = `LabSectionPlane-${axis}`;
      const outline = new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry),
        new THREE.LineBasicMaterial({transparent: true, depthWrite: false}),
      );
      outline.name = `LabSectionOutline-${axis}`;
      mesh.add(outline);
      helperGroup.add(mesh);
    }
    viewer.rendered.scene.add(helperGroup);
  }
  helperGroup.visible = Boolean(settings.showHelpers);
  for (const axis of ['X', 'Y', 'Z', 'Face']) {
    const plane = axis === 'Face' ? settings.face : settings.planes[axis];
    if (!plane?.enabled) continue;
    const index = {X: 0, Y: 1, Z: 2}[axis];
    const normal = axis === 'Face' ? new THREE.Vector3(...plane.normal) : new THREE.Vector3(0, 0, 0);
    if (axis !== 'Face') normal.setComponent(index, 1);
    const mesh = helperGroup.children.find(child => child.name === `LabSectionPlane-${axis}`);
    mesh.visible = plane.enabled;
    mesh.material.color.set(plane.color || '#2f6fed');
    mesh.material.opacity = axis === settings.activeAxis ? .14 : .09;
    mesh.position.fromArray(axis === 'Face' ? offsetFacePlane(plane, plane.offsetMm).point : bounds.centre);
    if (axis !== 'Face') mesh.position.setComponent(index, plane.coordinate);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    const outline = mesh.children.find(child => child.name === `LabSectionOutline-${axis}`);
    outline.material.color.set(plane.color || '#2f6fed');
    outline.material.opacity = axis === settings.activeAxis ? 1 : .72;
  }
  for (const mesh of helperGroup.children) {
    const axis = mesh.name.slice('LabSectionPlane-'.length);
    mesh.visible = axis === 'Face' ? Boolean(settings.sourceMode === 'face' && settings.face?.enabled)
      : Boolean(settings.sourceMode !== 'face' && settings.planes[axis]?.enabled);
  }
}

// The cut hatch (card L2; turn 4 1D-b and cad-kit.js's cut scene): 45 degree ink lines over every cap, 0.8 px thin at 70%,
// 15.5 px apart along the screen's x (L2 correction: 1D-b's pitch and weight), so a cut surface never reads as a real
// face. Screen-space, drawn in the cap's shader.
export const CUT_HATCH = Object.freeze({ink: '#143642', spacingPx: 15.5, widthPx: 0.8, strength: 0.7});
const hatchUniforms = {labHatchInk: null, labHatchScale: {value: 1}};
export function hatchFragment(source) {
  const anchor = '#include <tonemapping_fragment>';
  if (!source.includes(anchor)) return null;
  const hatch = `{
    float labHatchStep = ${CUT_HATCH.spacingPx.toFixed(1)} * labHatchScale;
    float labHatchAt = mod(gl_FragCoord.x + gl_FragCoord.y, labHatchStep);
    float labHatchOff = min(labHatchAt, labHatchStep - labHatchAt) / 1.41421356;
    float labHatchLine = 1.0 - smoothstep(${(CUT_HATCH.widthPx / 2).toFixed(2)} * labHatchScale, ${(CUT_HATCH.widthPx / 2 + 0.75).toFixed(2)} * labHatchScale, labHatchOff);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, labHatchInk, labHatchLine * ${CUT_HATCH.strength.toFixed(2)});
  }
  `;
  return `uniform vec3 labHatchInk;\nuniform float labHatchScale;\n${source.replace(anchor, hatch + anchor)}`;
}
function hatchCap(material) {
  if (!material || material.userData?.labHatch || !material.color?.constructor) return;
  hatchUniforms.labHatchInk ||= {value: new material.color.constructor(CUT_HATCH.ink)};
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey;
  material.onBeforeCompile = function (shader, renderer) {
    previous?.call(this, shader, renderer);
    const fragment = hatchFragment(shader.fragmentShader);
    if (!fragment) return;
    shader.fragmentShader = fragment;
    shader.uniforms.labHatchInk = hatchUniforms.labHatchInk;
    shader.uniforms.labHatchScale = hatchUniforms.labHatchScale;
  };
  material.customProgramCacheKey = function () { return `${previousKey ? previousKey.call(this) : ''}:lab-hatch`; };
  material.userData = {...material.userData, labHatch: true};
  material.needsUpdate = true;
}

// `noCaps` (card F2b correction): part ids drawn see-through, whose cut surfaces are not drawn, so the model stays
// visible and clickable through them. Caps of solid parts stay as they are.
export function styleNativeSection(viewer, settings, parts = [], noCaps = new Set()) {
  const axes = ['X', 'Y', 'Z'];
  const clipMode = settings.sourceMode === 'face' ? 'independent' : settings.mode;
  const enabled = settings.sourceMode === 'face'
    ? [Boolean(settings.face?.enabled),false,false]
    : axes.map(axis => Boolean(settings.planes[axis]?.enabled));
  const clipPlanes = clipMode === 'overlap'
    ? viewer.clipping.reverseClipPlanes
    : viewer.clipping.clipPlanes;
  const eligibleIds = new Set(parts.filter(capEligible).map(part => part.id).filter(id => !noCaps.has(id)));
  const idByGroup = new Map(Object.entries(viewer.nestedGroup.groups).map(([id,group]) => [group,id]));

  for (const [partId, group] of Object.entries(viewer.nestedGroup.groups)) {
    group?.traverse?.(object => {
      const match = /^clipping-([0-2])$/.exec(object.name || '');
      if (!match) return;
      for (const child of object.children) setMaterialVisible(child, eligibleIds.has(partId) && enabled[Number(match[1])] && frontIsVisible(group));
    });
  }

  const capGroup = viewer.nestedGroup.rootGroup.children.find(child => child.name === 'PlaneMeshes');
  for (const cap of capGroup?.children || []) {
    const index = Number(cap.index);
    if (cap.material) cap.material.clippingPlanes = clipPlanes.filter((_, other) => other !== index && enabled[other]);
  }

  const capUnits = viewer.clipping._capUnits || [];
  hatchUniforms.labHatchScale.value = Number(globalThis.devicePixelRatio) || 1;
  for (const cap of [...(capGroup?.children || []), ...capUnits.flatMap(unit => unit.capMeshes || [])]) hatchCap(cap.material);
  if (capUnits.length) {
    for (const unit of capUnits) {
      const allowed = eligibleIds.has(idByGroup.get(unit.solid)) && frontIsVisible(unit.solid);
      for (const stencil of unit.stencilGroups || []) for (const child of stencil.children || [])
        setMaterialVisible(child, allowed && enabled[Number(/^clipping-([0-2])$/.exec(stencil.name)?.[1])]);
      for (const cap of unit.capMeshes || []) setMaterialVisible(cap, enabled[Number(cap.index)] && allowed);
    }
  } else {
    for (const cap of capGroup?.children || []) setMaterialVisible(cap, false);
  }
}

// Card L25 (port 2.14; E3A, lab TODO 17's port note "consider renderer.compile at load"): every look's shaders are
// prepared at load, so a first use does not wait for them to be built. three's compile() builds the program of every
// material in the scene as it is drawn, hidden ones included (the cut caps and their stencils, the edges, the vertices),
// without drawing anything. The Section's clipped variants are not among them: three reads the clipping state only while
// drawing, so they are built at the first cut (a few ms against the Drone's 2 to 3 s cut; CC75, 2.14 review A). A compile
// that throws (a lost context, a bad material) is reported and the load goes on. Returns the time it took (ms), or null
// with no model on screen or after a throw.
// Measured on the Drone at the freeze (port/build/2.14): about 0.05 to 0.1 s at load; drawing every look instead cost
// 8.8 s at load and slowed the toggles after it, so it is not used.
export function prepareLooks(viewer, {now = () => globalThis.performance?.now?.() ?? Date.now(), report = error => (globalThis.reportError || console.error)(error)} = {}) {
  const renderer = viewer?.renderer, scene = viewer?.rendered?.scene, camera = viewer?.rendered?.camera?.getCamera?.();
  if (!viewer?.ready || typeof renderer?.compile !== 'function' || !scene || !camera) return null;
  const started = now();
  try {
    renderer.compile(scene, camera);
  } catch (error) {
    report(error);
    return null;
  }
  return now() - started;
}

export function createViewEffects(viewer) {
  let model = {tracks: [], bounds: null, componentCount: 0};
  let parts = [];
  let baselines = new Map(), amount = 0, section = null, animation = false;
  // Parts whose caps are not drawn while they are see-through (card F2b correction).
  let noCaps = new Set();
  const groups = () => viewer.ready ? viewer.nestedGroup.groups : {};
  function disableNativeSection() {
    if (!viewer.ready) {section = null; return;}
    removeSectionHelpers(viewer);
    if (section || viewer.state.get('activeTab') === 'clip') {
      viewer.setActiveTab('tree', false);
      viewer.setLocalClipping(false);
      viewer.clipping.setVisible(false);
      viewer.setClipPlaneHelpers(false, false);
      viewer.resetClip();
      viewer.update(true, false);
    }
  }
  function clearSection() {
    disableNativeSection();
    section = null;
  }
  function assembled() {
    if (!viewer.ready) {animation = false; amount = 0; return;}
    if (!animation && amount === 0) return;
    if (animation) {
      viewer.setRelativeTime(0);
      viewer.animation.mixer?.update(0);
      viewer.clearAnimation();
      animation = false;
    }
    for (const [id, position] of baselines) groups()[id]?.position.fromArray(position);
    amount = 0;
    viewer.nestedGroup.rootGroup.updateMatrixWorld(true);
    viewer.idPicker?.setDirty();
    viewer.update(true, false);
  }
  function reset() {assembled(); clearSection();}
  return {
    setModel(payload) {
      // Caller resets the old model before render, so never restore old group
      // positions onto a newly loaded model that happens to reuse /solid-1 IDs.
      amount = 0; section = null; animation = false; noCaps = new Set();
      removeSectionHelpers(viewer);
      model = componentTrajectories(payload.shapes.parts);
      parts = payload.shapes.parts;
      baselines = new Map(model.tracks.filter(t => groups()[t.id]).map(t => [t.id, groups()[t.id].position.toArray()]));
    },
    setExplode(value) {
      if (!viewer.ready) return;
      const next = clamp(value, 0, 100);
      if (!next || model.componentCount < 2) {assembled(); if (section) this.setSection(section); return;}
      if (animation && viewer.hasAnimation?.() === false) {
        // Native tool deactivation can dispose the clip without notifying this
        // adapter. Rebuild from the captured assembled positions, not the last
        // exploded pose, so the next slider value never accumulates an offset.
        for (const [id, position] of baselines) groups()[id]?.position.fromArray(position);
        viewer.nestedGroup.rootGroup.updateMatrixWorld(true);
        animation = false;
      }
      if (!animation) {
        const active = viewer.state.get('activeTool');
        if (active) viewer.display.setTool(active, false);
        viewer.clearAnimation();
        for (const {id, vector} of model.tracks) {
          const start = baselines.get(id);
          // Public tracks accept offsets and add the group's existing position.
          if (start) viewer.addPositionTrack(id, [0, 1], [[0, 0, 0], vector]);
        }
        viewer.initAnimation(1, 1, 'E', false);
        animation = true;
      }
      viewer.setRelativeTime(next / 100);
      viewer.animation.mixer?.update(0);
      // A slider sets a static pose. Keep orbit event-driven rather than leaving
      // an idle animation loop consuming GPU while the slider is stationary.
      if (viewer.hasAnimationLoop) viewer.toggleAnimationLoop(false);
      amount = next;
      viewer.nestedGroup.rootGroup.updateMatrixWorld(true);
      viewer.idPicker?.setDirty();
      viewer.update(true, false);
      if (section) this.setSection(section);
    },
    setSection(settings) {
      if (!settings) {clearSection(); return;}
      if (!viewer.ready || !model.bounds) return;
      section = structuredClone(settings);
      const axes = ['X', 'Y', 'Z'];
      const enabledAxes = settings.sourceMode === 'face'
        ? settings.face?.enabled ? ['Face'] : []
        : axes.filter(axis => settings.planes[axis]?.enabled);
      if (enabledAxes.length === 0) {
        disableNativeSection();
        section = structuredClone(settings);
        return section;
      }
      const active = viewer.state.get('activeTool');
      if (active) viewer.display.setTool(active, false);
      // Native planes use the CAD payload's centre, which need not be identical
      // to the mesh bounds centre (especially with conservative curved bounds).
      const clipBounds = {...model.bounds, centre: viewer.clipping.center};
      const clipMode = settings.sourceMode === 'face' ? 'independent' : settings.mode;
      const previousSuppression = viewer._suppressUpdate;
      viewer._suppressUpdate = true;
      try {
        viewer.setClipIntersection(clipMode === 'overlap', false);
        axes.forEach((axis, index) => {
          const plane = settings.planes[axis];
          const nativePlane = settings.sourceMode === 'face' && index === 0
            ? offsetFacePlane(settings.face, settings.face.offsetMm, settings.face.flip, clipBounds.centre)
            : settings.sourceMode !== 'face' && plane.enabled
            ? sectionPlaneAtCoordinate(clipBounds, axis, plane.coordinate, plane.flip)
            : disabledSectionPlane(clipBounds, axis, plane.flip, clipMode);
          viewer.setClipNormal(index, nativePlane.normal, nativePlane.constant, false);
          // The library treats exactly -1 as a sentinel in setClipSlider.
          if (nativePlane.constant === -1) viewer.clipping.setConstant(index, nativePlane.constant);
        });
        viewer.setClipObjectColorCaps(true, false);
        viewer.setActiveTab('clip', false);
        viewer.setLocalClipping(true);
        viewer.clipping.setVisible(true);
        viewer.setClipPlaneHelpers(false, false);
        styleNativeSection(viewer, settings, parts, noCaps);
        updateSectionHelpers(viewer, settings, model.bounds);
      } finally {
        viewer._suppressUpdate = previousSuppression;
      }
      if (!previousSuppression) viewer.update(true, false);
      return section;
    },
    clearSection, reset,
    refreshCapEligibility() {if (viewer.ready && section && (section.sourceMode === 'face' ? section.face?.enabled : ['X','Y','Z'].some(axis => section.planes[axis]?.enabled))) styleNativeSection(viewer, section, parts, noCaps);},
    // See-through parts draw no caps (card F2b correction). Returns whether the set changed.
    setNoCaps(ids = []) {
      const next = new Set(ids);
      if (next.size === noCaps.size && [...next].every(id => noCaps.has(id))) return false;
      noCaps = next;
      this.refreshCapEligibility();
      return true;
    },
    get canExplode() {return model.componentCount > 1;},
    get explodeAmount() {return amount;},
    get section() {return section;},
    get sectionBounds() {return model.bounds ? structuredClone(model.bounds) : null;},
  };
}
