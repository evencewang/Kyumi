// Card 2.33 and 2.44: three's orbit controls take their capture keydown listener off `domElement.getRootNode()`, which is
// the detached tree, not the page, when the host removed the root first (React's cleanup order); the page's copy stayed.
// It is taken off the page itself too (a no-op when it is already gone). three-cad-viewer's `controls` getter throws until
// the first render (2.44), so every read is inside the guard: that refusal is quiet (2.45), any other failure is reported
// and dispose goes on.
export function releaseOrbitKeys(viewer, report = console.error) {
  try {
    const orbit = viewer?.controls?.controls;
    const page = orbit?.domElement?.ownerDocument;
    if (page && typeof orbit._interceptControlDown === 'function') page.removeEventListener('keydown', orbit._interceptControlDown, {capture: true});
  } catch (error) {
    // Card 2.45 (CC119): before the first render there are no orbit controls and no listener to take off, so the
    // library's "render() must be called" refusal is expected and stays quiet; anything else is reported.
    if (!/render\(\) must be called/.test(String(error?.message))) report(error);
  }
}
