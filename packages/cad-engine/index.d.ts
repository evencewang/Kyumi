// @kyumi-ai/cad-engine · contract v1 (card L7, port 2.7; design.md D2 "The viewer contract", 25.7A, 27.9A).
// This package owns this file (packages/cad-engine, adopt-cad-engine-source); its version is the package version. Every
// type is written out from its named lab source on cad-port/v2 (CC13: never invented); the source is named beside each.
// Where the lab and design.md's D2 text differ, the lab's shape is written and the difference is said in the comment.
//
// Members D2 names that later cards add are declared here with their owner in `@remarks` ("Lands with ..."): they are
// the contract, but the instance does not carry them yet (tests/package.test.js keeps the list, so a card that adds one
// updates it). A host written before the owner card lands must not rely on them.

// ---------------------------------------------------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------------------------------------------------

/** Mounts the viewer in `root` (the module writes its markup there and adds the class `kcv`). `services.theme` is required
 * (2.5 review: the lab's default theme paints `<html>`, which a host viewer never does). Source: main.js `createViewer`. */
export function createViewer(root: HTMLElement, services: ViewerServices): Viewer;

/** The lab reader of a display answer: the binary display file, or JSON (an error answer throws with the service's
 * message; an older service's display JSON is returned as is). A body that is still raw gzip (a signed link to the stored
 * `display.bin.gz` with no Content-Encoding) is decompressed first (card 2.30, CC15). Source: display-format.js
 * `readDisplayResponse`. */
export function readDisplayResponse(response: Response): Promise<DisplayPayload>;

/** IT1 tiles, the "Pinned on rev N" note and the "Not pinned" fold, drawn into `el` in a `.kcv` box of their own (so they
 * are styled outside the viewer too); returns the teardown. `emptyText` shows when no tile has a pin here, before the
 * fold; pass '' for none (PK13). Card 2.9 (L12). Shape per D2 (CC13). */
export function renderIssueList(el: HTMLElement, list: IssueListData, handlers: IssueListHandlers): () => void;

/** A callout's name from the callout as data, as the viewer names it (`commands.annotations.nameOf`): Raise issue's title,
 * a frame's value in `units` (Settings' Length, 'mm' when left out). `null` for anything that is not a callout. For a
 * callout the viewer has not loaded, such as one on another revision (5.13's "Raised from {name} on rev {N}"). Source:
 * annotation-model.js `calloutName` (card 2.47, CC140). */
export function calloutName(item: AnnotationView, options?: { units?: 'mm' | 'cm' | 'm' | 'in' }): string | null;

/** One app toast in the lab's `.x-notice` look, with the app's words and icon, into `slots.toastLane`; returns the teardown
 * (the toast fades out rising 8 px over 150 ms, then goes; calling it twice is harmless). Newest on top, at most 3: a fourth
 * pushes the oldest out. A `warning` or `error` without an icon shows the lab's ring. Source: toast-lane.js (card 2.26, L40). */
export function renderToast(lane: HTMLElement, toast: {
  text: string;
  kind: 'message' | 'warning' | 'error';
  icon?: SVGElement;
  actions?: { label: string; run(): void }[];
  /** CC78: the toast's time on screen in ms (the app's own: sonner's 4000, the archive toast's 6000). Given, the lane holds
   * it as the lab's line holds its own: the time runs only while the lane is drawn, pauses while it waits for an open lab
   * menu, and the toast leaves when it runs out; cancelled by `dispose()`. Left out, the host removes the toast. */
  duration?: number;
}): () => void;

/** Every service with its lab default: the lab API at /api, browser storage, the lab page's own theme and header. The lab
 * page mounts with these (CC54). Source: lab-services.js `createLabServices`. */
export function createLabServices(context?: LabServicesContext): LabServices;

/** A host's services member by member over the lab's defaults: a service the host leaves out, or a member it leaves out
 * of one, gets the lab's. `theme` should always be the host's (the lab's paints `<html>`). Source: lab-services.js
 * `withLabDefaults` (CC54). D2's services, not `LabServices`: a host's own complete theme comes back as it is, without
 * the lab theme's `choice()` and `choose()` (2.28, 2.7 review F2). */
export function withLabDefaults(services?: PartialViewerServices, context?: LabServicesContext): ViewerServices;

/** The indexing wording (attach-cad-index-after-view; import-speed plan §15, contracts Part C, C7): the function that
 * gives both sentences for a label, and the one list of labels the viewer and a host put in them. Declared in
 * indexing-reasons.d.ts and also importable on their own from `@kyumi-ai/cad-engine/indexing-reasons`, a path that loads
 * no other engine code (a screen with no viewer reads the words there). Source: indexing-reasons.js. */
export { indexingReason, INDEXING_TOOLS } from './indexing-reasons';

export interface LabServicesContext {
  storage?: Storage | null;
  fetchImpl?: typeof fetch;
  win?: Window;
  doc?: Document;
  /** createLabServices only: options over `LAB_OPTIONS`. */
  options?: Partial<ViewerOptions>;
}

/** The lab's services: D2's, with the lab theme's own two members for the lab's Theme row (`options.ownThemeRow`). */
export interface LabServices extends ViewerServices {
  theme: ViewerServices['theme'] & {
    /** The stored choice, System included. */
    choice(): 'light' | 'dark' | 'system';
    /** The Theme row's choice: saved (unless `persist` is false), painted on `<html>` and heard by subscribers. */
    choose(next: 'light' | 'dark' | 'system', options?: { persist?: boolean }): void;
  };
}

export type PartialViewerServices = {
  [K in Exclude<keyof ViewerServices, 'options'>]?: Partial<ViewerServices[K]>;
} & { options?: Partial<ViewerOptions> };

// ---------------------------------------------------------------------------------------------------------------------
// The instance
// ---------------------------------------------------------------------------------------------------------------------

export interface Viewer {
  /** Chrome built, settings applied before the first draw (27.7A). Resolved at once today. */
  ready: Promise<void>;
  /** Same instance, next model (E2A, 30.3A). A host's viewer (`labChrome` false) loads nothing on mount: the first
   * `model: loading` is this call's. Card 2.21 (L42). */
  load(request: LoadRequest): Promise<void>;
  /** Converting on the server: spinner, "Preparing 3D view", tools and pill hidden, band kept (34.3A, 39 F2A). Ends a
   * load in flight (its late answer draws nothing). Card 2.21 (L42). */
  showPreparing(): void;
  /** Every listener, observer, frame, timer, the renderer and its WebGL context; safe to call twice (StrictMode). */
  dispose(): void;
  /** Returns the unsubscribe. An unknown name throws. After dispose it subscribes nothing. */
  on<K extends keyof ViewerEvents>(name: K, fn: (event: ViewerEvents[K]) => void): () => void;
  commands: ViewerCommands;
  /** Where the app draws (32.3, 40.1A). `sideCardBody`: card 2.8c (L11); while it holds anything the lab's own list, issue
   * and form step aside. `toastLane` (card 2.26, L40) takes `renderToast`: it sits in the lab line's spot or 8 px under the
   * line and moves with it; while a lab menu is open it waits undrawn, marked `data-wait="true"` and saying so with a
   * `toastwait` event on the lane (`detail.waiting`). A host that times its own toasts (no `duration`) must read
   * `lane.dataset.wait` when it renders one, because `toastwait` fires only on changes.
   * `statusStrip` (show-cad-indexing-progress; contracts Part C, C6): an empty box at the bottom centre, directly above the
   * navigation pill, for one strip of the host's (the app's indexing strip while a model's index of faces and edges is
   * being made). The viewer writes nothing into it and never hides it: no dropdown under the tool row reaches it (each
   * stops 16 px above what it holds), and it stays drawn while one is open. Empty, it has no box, so it takes no room and
   * a host must leave it with no child, and no text, whenever it shows nothing. */
  slots: { sideCardBody: HTMLElement; toastLane: HTMLElement; statusStrip: HTMLElement };
  /** Only when `services.options.test` is true (25 R1A, R2-5A). */
  test?: LabTestHandle;
}

export interface ViewerEvents {
  /** preparing (from `showPreparing()`), loading (the name, or "Sample part"; again with `loadedBytes` and `totalBytes` as
   * the answer arrives, when its length is known: card 2.16c, L29, PK11 A), ready (the payload's name and bundleId),
   * failed (the error's message). After a failed download with no model on screen the module's own Retry (card 2.43)
   * starts the same load again: loading, then ready or failed, as for any load.
   * viewing (attach-cad-index-after-view; plan §15, contracts Part C, C5): a load whose request said `indexing` has drawn
   * its model, the build's view display, where a full load fires ready (the payload's name and bundleId). The model is on
   * screen with its real camera, and `commands.camera.get()` answers; every tool that needs the index of faces and edges
   * is dimmed with one reason (`indexingReason`), and nothing is read, resolved or saved for pins, callouts, drawings or
   * kept measurements. Treat it as "a model is on screen" and wait for ready for anything that needs the index: ready
   * follows, with no loading before it, once `commands.model.attachIndex` has attached the index, or from a later full load. */
  model: {
    state: 'preparing' | 'loading' | 'viewing' | 'ready' | 'failed';
    name: string;
    bundleId?: string;
    loadedBytes?: number;
    totalBytes?: number;
    error?: string;
  };
  /** For tests only; the host hears `host.setMode` (CC14). */
  mode: { tool: string | null; word: string };
  /** 'drawing' (a stroke save in flight) lands with card 2.10 (L16); the lab saves strokes as drawn. */
  dirty: { dirty: boolean; kind: DirtyKind | null };
  /** A placing click: a New issue (39 P1A). `issueId`: an existing issue (the fold's Place Pin, 39 R6A; card 2.9). From GD&T's
   * "Raise issue" (7.3b) the draft's `title` carries the prefilled title for the host's form (card 2.31). `raised`: set,
   * always `true`, only on that GD&T "Raise issue" draft (card 2.39, 56.4 A), also when it replaces a draft already open
   * on the file; absent on every other draft, including a click that moves the raised draft afterwards. `calloutId`: the
   * GD&T callout that "Raise issue" draft came from, on every `pindraft` of that draft, moves included (card 2.46, batch-1
   * R6 13A); keep it and send it back as the published pin's `PinView.calloutId`. Nothing is written to the callout.
   * `headOffset3d`: the draft's head as the person dragged it, in the shape and place the saved pin keeps it
   * (`PinView.headOffset3d`: mm from the spot, the part's frame); absent while the head is at rest (read it as null). A New
   * issue draft fires `pindraft` again when a drag of its head ends or a double-click puts it back at rest (card 2.58,
   * CC146): the same draft, with no `raised`, its `calloutId` kept, `draft.headOffset3d` the same value. Keep the latest
   * and send it as the published pin's `headOffset3d`; `commitDraft` draws the pin with the offset the host sends. A drag
   * that ends where the host was last told fires nothing. A draft for an existing issue (`issueId`) never fires again for
   * its head: its host saves at the click. */
  pindraft: { draft: PinDraft; issueId?: string; raised?: true; calloutId?: string; headOffset3d?: XYZ | null };
  pinopen: { issueId: string };
  /** Also fires when another pin opens, before its `pinopen`. */
  pinclose: Record<string, never>;
  sidecard: { open: boolean };
  /** The lab's line, for 40.1A. Fires on a change of text or kind. */
  notice: { text: string; kind: 'message' | 'warning' | 'error'; shown: boolean };
  /** The Place Pin menu's filters (38.8A; card 2.31): the issues whose heads it hides (leave their tiles out; the open pin
   * and a pin just saved are never in it), and whether "Attached to" has a box unchecked (hide the fold then: a pin-only
   * filter). Fires on a change; none until the first change and no replay, so subscribe when the viewer is created. */
  filters: { filteredOutIds: string[]; attachedToActive: boolean };
  /** The pins whose row 3 changed: the badge or the re-find note `commands.pins.markOf` answers (a cut placed or moved, a
   * part hidden or shown, a pin hidden, a model loaded, a pin found again, pushed or removed). Read `markOf` again and
   * draw the list again. Fires after the change, once per change, for pins drawn in this viewer; none until the first
   * change and no replay, so subscribe when the viewer is created. Card 2.57 (CC146). */
  pinmarks: { issueIds: string[] };
  /** add-live-presence (design D12; spec live-cursors): where the pointer is on the model, for a host that shows it to the
   * others in the room. Read from the GPU id buffer at the pointer, as the hover reads it, and only while a handler is
   * subscribed: with none the viewer reads and schedules nothing. At most one per displayed frame; none while a button is
   * held over the model, the camera moves or the wheel zooms, and one when that ends, read where the pointer then is.
   * `null` once when the pointer leaves the model: at once when it leaves the canvas or moves onto a control drawn over
   * it, and after 150 ms over the background, a hidden part or a point a cut removed (a sweep across an assembly's gaps
   * stays one pointer). The same report never fires twice in a row. While a view is on screen (`model` state
   * `viewing`) only `pointMm` is filled. */
  pointer: PointerReport | null;
}

/** The `pointer` event's report (pointer-report.js). Millimetres, to the micrometre. */
export interface PointerReport {
  /** The part under the pointer; null while a view is on screen. */
  partId: string | null;
  /** The face, edge or vertex the id buffer shows there; null while a view is on screen. */
  entity: { kind: 'face' | 'edge' | 'vertex'; index: number } | null;
  /** The point in the part's own frame (part-frames.js): it stays on the part through explode. Null while a view is on
   * screen. */
  pointLocalMm: Vec3 | null;
  /** The point in the model frame: the scene point less the part's explode offset, the source millimetres every saved
   * spot uses. */
  pointMm: Vec3;
  /** The model generation the part and entity belong to; null while a view is on screen. */
  generation: string | null;
}

/** One of the others' pointers, for `commands.remotePointers.set` (remote-pointers.js): a report another viewer sent,
 * with who sent it. */
export interface RemotePointer {
  /** Stable per sender (a connection), so a marker moves rather than being drawn again. */
  key: string;
  /** The sender's name, drawn beside the marker (at most 64 characters are drawn). */
  label: string;
  /** The sender's colour, `#rgb` or `#rrggbb`; any other value draws the default colour. */
  colour: string;
  generation: string | null;
  partId: string | null;
  entity: { kind: 'face' | 'edge' | 'vertex'; index: number } | null;
  pointLocalMm: Vec3 | null;
  pointMm: Vec3;
}

export type DirtyKind = 'placing' | 'pin-draft' | 'move-spot' | 'drawing' | 'gdt';

export interface ViewerCommands {
  /** One rung of the lab's Escape ladder; false at the bottom (18.2B, 19.2A). Card 03a (KYU-230): Escape never leaves full
   * screen, which is the browser's. */
  escape(): boolean;
  focus(): void;
  /** A host that pushes pins through these passes its own `services.pins` (CC69): the lab then keeps them in memory
   * only, never in browser storage (card 2.27). Pushed with the lab's own pins service, they would be stored in the
   * browser as the lab page's own pins are. */
  pins: {
    /** The file's pins. Lost when no model is open, and every load re-opens the lab's own store: call it again after each
     * `model` event with `state: 'ready'` (2.20 review). A view with no title or spot is left out; one with no lab anchor
     * (`anchor: null`) is kept in the lab's "missing" anchor state, drawn where it was placed (card 2.27, CC51). While a
     * view is on screen (`model` state `viewing`) no pin pushed is kept or drawn, as with no model open: push after `ready`. */
    replace(pins: PinView[]): void;
    upsert(pin: PinView): void;
    /** Quietly: the pin leaves the viewer and nothing is said (the host said it, or the issue only lost its pin). */
    remove(issueId: string): void;
    /** The host deleted the issue by its own UI (its tile's trash, the opened issue's "…" Delete; card 5.12a, 63.36 A,
     * 59.2 A): the lab's own delete path runs, without asking `services.pins.requestDelete` again. The pin goes (a spot
     * move, head drag or the fold's Place Pin armed for it ends; its unsent strokes go) and the lab's line reads "Issue
     * deleted: {title}." (39 M2A, L15), with `options.title`, else the drawn pin's title. Pass the title: with no pin drawn
     * (a fold or "Pinned on rev N" tile, a pin already removed) it is what the line says, and without one nothing is said.
     * Call it once the delete has succeeded, instead of `remove` and any line or toast of the host's. Once per issue: a
     * second call does nothing; after `dispose()` nothing. From then on the issue counts as deleted in this viewer: a late
     * answer or refusal of a write for it (`move`, `saveHead`, `saveDrawings`, `removePin`) says nothing, a write still
     * queued is not sent, a later `upsert`, `replace` entry or `commitDraft` for it draws nothing, a later `stale` for it
     * says nothing and `startPlace({issueId})` for it arms nothing. The lab's own list trash (after `requestDelete` answers
     * true) counts the same way. */
    deleted(issueId: string, options?: { title?: string }): void;
    /** The lab's Move spot for that pin, as its Pin actions start it (card 2.37); refused when `canMove` is false. */
    startMove(issueId: string): void;
    /** The lab's Reset head for that pin (card 2.37); refused when `canMove` is false; saved through `pins.saveHead`. */
    resetHead(issueId: string): void;
    /** The app's list as shown, in its order: a pin it leaves out loses its head, `]` `[` step in this order and skip
     * ids with no pin here (the fold's, "Pinned on rev N"); the Place Pin menu counts these heads (32.2 R10A, 38.6A, R4A).
     * Kept through `replace`; a new model starts with the lab's order until the next call. `null`: the lab's order.
     * Card 2.9 (L13). */
    show(orderedIssueIds: string[] | null): void;
    /** Turns to the pin (13.3). */
    open(issueId: string): void;
    next(): void;
    prev(): void;
    /** Place Pin armed, as C arms it. With `issueId` (the fold's Place Pin, 39 R6A): no form, `pindraft` carries the id,
     * the armed line stays through the save (CC66), and the host commits with `commitDraft`. Card 2.9. */
    startPlace(options?: { issueId?: string }): void;
    /** Re-read the host's issue-creation access; losing access quietly ends placing and its draft. */
    refreshAccess(): void;
    /** The form's live values drive the draft toast and the head ring (39 P1A). Card 2.8b (L10). */
    updateDraft(patch: { severity?: Severity | null; kind?: string | null; title?: string }): void;
    /** After Publish (39 P1A): the pin takes the draft's place, "Pin saved: {title}. Press C for the next pin.", Place Pin
     * disarms and focus returns to the stage. Card 2.8b (L10). With no draft left (Escape and Discard while the save was in
     * flight) nothing is drawn and the line says the save came first (card 2.31). The viewer holds one draft: the host
     * commits only its latest draft (CC72); a commit for an earlier one would take the latest draft's place. */
    commitDraft(pin: PinView): void;
    cancelDraft(): void;
    /** Ends Place Pin, with or without a draft (the draft goes too), as the placing line's "Stop placing" does, but quietly:
     * no line, and no discard question (ask your own first). Use it where the host's form ends placing (Cancel or Discard),
     * instead of `escape()`, whose next rung may be a selection or a kept measurement rather than the tool. A spot move is
     * not Place Pin and is left alone. Returns true when it ended anything; false when Place Pin was off, during a spot
     * move, and after `dispose()`. Card 2.67 (5.28 call 1). */
    stopPlace(): boolean;
    /** Closes the open pin, as the lab's own "‹ Issues" does when no host back is set: the pin closes as Escape's
     * selection rung closes it (the marker and its tile lose their selected look, the part is no longer lit, See inside
     * ends). A spot move in progress is cancelled first and says so; otherwise the line reads "Pin closed.". `pinclose`
     * fires. Unsent strokes are kept and still sent. Call it where the host's own back leaves an opened issue, instead
     * of `escape()`, whose next rung may be something else. Returns true when it closed a pin; false when none was open,
     * and after `dispose()`. Card 2.71 (CC212, 2.19 smoke C19-1). */
    close(): boolean;
    /** Another person moved it first (39 M5A): a move in progress ends and the line says so. */
    stale(issueId: string, byName: string): void;
    /** "Undo skipped: {Name} changed this pin since." said again with `byName`, for a host that learns the mover's name
     * after the line showed (the first moments of a viewer, or a late event), as `stale` renames M5A's line. Only while
     * that line is still the one on screen and only for the pin it was said for; otherwise, and for the same name or a
     * blank one, nothing happens. Returns true when the line changed. The skipped step stays dropped. Nothing after
     * `dispose()`. Card 2.67 item 7 (5.29 call 6, CC184). */
    renameUndoSkipped(issueId: string, byName: string): boolean;
    /** The pin's target text as the lab's own list shows it ("Face 5, Bracket"): the entity re-found in the open model,
     * the kind only when it was not found again; null for an issue with no pin on this file. Card 2.16f (CC83 A, R4-8A
     * fix 1); hand it to `renderIssueList` as `IssueListHandlers.targetOf`. */
    targetOf(issueId: string): string | null;
    /** The pin's row 3 as the lab's own list shows it: its badge ("Hidden by cut", "Part hidden", "Pin hidden") and its
     * re-find note ("The face this pin was on changed. The pin shows where it was placed."); null when it has neither,
     * for an issue with no pin on this file, and for one deleted in this viewer (5.12a). It changes as the view changes:
     * redraw on `pinmarks`. Card 2.57 (CC146); hand it to `renderIssueList` as `IssueListHandlers.markOf`. */
    markOf(issueId: string): PinMark | null;
  };
  sideCard: {
    open(): void;
    close(): void;
    /** 40.7A "‹ Issues" with Back (no chip beside it); 39 X1A the chip is the bucket's count, hidden at 0 or null. The rail
     * keeps the last count given while Back shows (D7). `null` gives the head back to the lab. Card 2.8c (L11). */
    setHead(head: { title: string; back?: () => void; count: number | null }): void;
  };
  /** A host that pushes GD&T items through these passes its own `services.annotations` (CC69): kept in memory only
   * (card 2.27). While a view is on screen (`model` state `viewing`) no item pushed is kept or drawn, and nothing is sent
   * to `services.annotations`: push after `ready`. */
  annotations: {
    replace(items: AnnotationView[]): void;
    /** `changedBy` (card 2.10a, 7.3b, R3-10A): another person's save; the lab's line reads "{Name} changed this GD&T. It
     * now shows their version." (W16, approved as drawn, 59.8). The GD&T the host owns is saved through `services.annotations` after
     * each committed change; what the host pushes here is never sent back. */
    upsert(item: AnnotationView, options?: { changedBy?: string }): void;
    remove(id: string): void;
    /** Lights the callout as the Annotations list does (the model turns to it; a hidden part shows again): the app's
     * "Raised from {name}" line (card 2.46, batch-1 R2 6A; 5.13). An id not on this file does nothing. */
    light(id: string): void;
    /** The callout's name as the lab's "Raised from {name}" line shows it: Raise issue's title with Settings' Length
     * ("Datum A", "Position ⌀0.10 Ⓜ | A | B", 'Text "Deburr all edges"'). `null` when that callout is not loaded in this
     * viewer (another revision's callout: use `calloutName` on the item). Card 2.47 (CC140, batch-1 R4 10A, call 10). */
    nameOf(id: string): string | null;
  };
  /** attach-cad-index-after-view (import-speed plan §15; contracts Part C, C5): the model on screen while its index of
   * faces and edges is still being made (a view: loaded with `LoadRequest.indexing`, `model` state `viewing`). */
  model: {
    /** Attaches the index to the view on screen: fetches the build's final display (`request.fetch`, under a signal of
     * the attach's own; the deviation sidecar beside it), takes its index fields (each part's geometry class, cut-surface
     * flag and topology digest; the snap data, the import notes' skipped geometry and the validity answer) and runs the
     * set-up the view load left out (kept measurements, pins, callouts, Measure, Properties, the face tools). Then
     * `model` fires `ready` once, with the view's name and bundleId, and every dimmed tool works; push pins and callouts
     * from that `ready`, as after any load. The scene is not drawn again and the camera does not move; visibility, the
     * selection, the section planes, the explode amount and Undo stay as they are.
     * Rejects with an `IndexMismatch`, copying nothing, when no view is on screen (no model, a Preparing or failed frame, or
     * a model that is not a view) or `request.bundleId` is not the view's, and when the fetched display's bundle id,
     * generation or part ids in order differ from the view's. A failed fetch or an unreadable file rejects with its own
     * error. After any rejection the view stays as it was, dimmed: answer it with a full `load` (with
     * `LoadRequest.camera` to keep the view). An attach overtaken by a newer `load`, `showPreparing`, `dispose` or
     * `attachIndex`, or whose view left the screen meanwhile, resolves with nothing and fires no `ready`. */
    attachIndex(request: IndexAttachRequest): Promise<void>;
    /** The host learned that indexing failed (the build's read answers `failed` after the view): every dimmed tool's
     * reason changes to "{Tool} needs the index, and indexing failed." and the model stays on screen as it is.
     * `indexingFailed(false)` puts the waiting wording back (a Retry under way: the same view is still the build's).
     * No line is shown and no `model` event fires; without a view on screen it does nothing. `attachIndex` works from
     * either wording. */
    indexingFailed(failed?: boolean): void;
  };
  /** Card 2.56 (CC131; PK9 A, 5.11b): the camera, so a host can bring a person back to the view they left (Onshape and
   * SOLIDWORKS keep it): read it before leaving a model, and load the model again with it as `LoadRequest.camera`. */
  camera: {
    /** The camera on screen now: a plain, serialisable `CameraState` (a fresh copy, the shape a pin's `cameraState` has)
     * with its projection and zoom. `null` with no model on screen (Preparing, or a load with no model shown yet) and after
     * `dispose()`: save nothing then. In the `model` event's `ready` handler it reads the new model's camera. While a load
     * is in flight over a model on screen, that model is the one read. */
    get(): CameraState | null;
  };
  /** view-cube-axes (design.md 2): the file revision's orientation, shared by everyone on the file. The model never moves:
   * the named views (Shift+1 to Shift+7, the view pill, Default view, Reset inspection, Normal to) and the orbit's up follow
   * it. `set` takes the host's read (or a change): Up and Front are cleaned (an unknown pair is +Z / -Y, a Front on Up's
   * axis is Up's default); a new Up or Front moves the camera only (it turns about its target by the old-to-new frame
   * rotation, then up = Up; it glides as the views do, ending a drag in progress) and never draws the model again.
   * Returns whether Up or Front changed. The host applies another person's change when the camera is at rest. `get`
   * answers a fresh copy of what the viewer holds (+Z / -Y, `canEdit` false, until a host sets one). */
  orientation: {
    set(orientation: Orientation): boolean;
    get(): Orientation;
    /** view-cube-axes G2b (design.md 2 "Live change"): another person's change (or this person's in another tab), as
     * `set` takes it, applied once the camera is at rest (no drag, glide, pin flight, wheel or key turn, nor a drawing
     * stroke): the camera turns into the new frame and the viewer's line says "Up and front changed by {name}": the
     * `byName` given (a reset back to the default has no `setBy`), else `setBy.name`, else "Someone". A newer `follow`, a
     * `set` or the person's own change overtakes one still waiting.
     * Resolves whether Up or Front changed (false when overtaken or disposed). The person's own change in this viewer is
     * never followed (no line). `quiet` (review fix 5): this viewer's own save, which the stream settled after someone
     * else's change: the camera turns to it at rest with no line. */
    follow(orientation: Orientation, options?: { byName?: string | null; quiet?: boolean }): Promise<boolean>;
  };
  /** A live push, applied quietly (CC57) and never saved back. `apply` takes every PersonSettings field (card 2.11),
   * `traceColour` accepted as the older name of `lineColour`; `applyFile` takes every FileSettings field the lab has,
   * `modelColour` included (null or 'original' for Original), and `density` (null clears it; card 2.36). */
  settings: {
    apply(patch: Partial<PersonSettings> & { traceColour?: PersonSettings['lineColour'] }): void;
    applyFile(patch: Partial<FileSettings>): void;
  };
  /** add-live-presence (design D12; spec live-cursors): the others' pointers on this model, the latest list each time
   * (`[]` clears them; at most 20 are drawn, the first 20). Each is a marker in its colour with its label, and the name of
   * the part it is on, drawn over the canvas and placed again after every render; the scene is never drawn again for
   * one. With the same generation as the model on screen and a part it has, the marker sits on that part's own point
   * (`pointLocalMm`), so it follows explode; it is solid, and its face is tinted, unless the point is behind other
   * geometry (the pins' depth rule: a see-through part does not hide it) or its part is hidden, when it is hollow. With another generation, an unknown
   * part or no part-local point it is hollow at `pointMm`. A point off the canvas, under the side card or behind the
   * camera gets an arrow at the edge of the canvas the side card leaves, pointing to it. Solid or hollow, and the tint, are worked out about 90 ms after the view or the list
   * last changed and never while the view moves (as the pins fade). A bad entry is left out; a failure to draw is
   * reported once and never affects the viewer. Nothing after `dispose()`. */
  remotePointers: {
    set(pointers: readonly RemotePointer[]): void;
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------------------------------------------------

export interface ViewerServices {
  model: {
    /** The display answer (the signed link's Response); the module decodes it with `readDisplayResponse` (R3 G4, CC15).
     * A host's service gets D2's `LoadRequest` (2.7 review; the lab page's own default takes `LabLoadRequest`, CC54).
     * `onProgress(loaded, total)` may report the download (card 2.16c, L29); the module also counts the answer as it reads it
     * when it carries Content-Length and no Content-Encoding. Rejects with a `ConversionFailed` when the server's conversion failed:
     * the failed frame and line with Retry (CC65, card 2.21); any other rejection (a dropped connection, the display
     * fetch) reads the lab's "Could not load part: {error}". With a model on screen that line is all. With none (card 2.43,
     * 59.3 A, 62.24 A) the failed frame shows under it, the line red with the ring, with Retry for everyone, and Retry calls `load` again with the same request
     * (no reconversion): the host hears `model` loading again, then ready or failed. Card 5.12a (58.10 A, D11, 4.3 note 5):
     * a rejection whose words are exactly "You no longer have access to this file.", marked `ConversionFailed` or not,
     * reads those words alone (no "Could not load part:"), yellow with the ring, a refusal; with no model on screen the
     * failed frame and Retry stay as above. So a host whose refused Retry reads again and finds the file gone rejects that
     * load with these words. */
    load(request: LoadRequest, o: { signal: AbortSignal; onProgress?(loaded: number, total: number): void }): Promise<Response>;
  };
  geometry: {
    /** The measuring service's capability answer. The lab passes a signal. */
    health(o?: { signal?: AbortSignal }): Promise<Capabilities>;
    /** One request. An HTTP refusal resolves with the service's JSON and `ok: false`, never throws (CC54, 2.4 review).
     * The lab's Inspect calls it with no second argument (2.4 review), so `o` may be absent. Card 2.12 (E1A, CC85): answer
     * an HTTP refusal as `{ok: false, status, retryAfter}`, never a throw (a throw reads as a failed fetch); the module
     * retries a 429, 503, 504 or failed fetch quietly and then offers Retry, remembers answers and cancels stale ones. A
     * service carrying `robust: true` does all this itself and is used as it is. Card 2.42 (59.6 A): a refusal with status
     * 401 or code 'unauthenticated' reads "Sign in again to measure." (red); the words "The model changed since it was
     * loaded. Reload it to measure." (red) and "Measuring is not available for this model right now." (yellow) read alone,
     * with no "Could not inspect selection:". Card 5.12a (58.10 A, 39 M3B): "You no longer have access to this file." (the
     * app's 403 and 404 words) reads alone in yellow, a refusal (2.35 drew it red). */
    measure(body: LabMeasureRequest, o?: { signal?: AbortSignal }): Promise<LabMeasureAnswer>;
    /** Card 2.12, honoured since 2.35: this service already retries, remembers and cancels (see `measure`), so the module's
     * busy-server handling is not added on top. */
    robust?: true;
  };
  pins: {
    /** Versions (card 2.10a, 2.10 fix round): the viewer makes the `move`, `saveDrawings` and `saveHead` calls itself, one
     * per pin at a time, each with the version the last answer gave, and keeps the version of every answer. The host
     * records that version in its own copy and never upserts its answers back (an upsert replaces the viewer's pin, so an
     * answer upserted late can drop a stroke still queued or undo a newer move). On a `Stale` from any of the three, the
     * host fetches the pin and upserts it, so Retry and the next save go out on the fresh version.
     *
     * A Move spot's new spot, with the pin's version (card 2.10a, L16). Throw a `Stale` when someone else moved it first:
     * the pin goes back and M5A's yellow line names them; another refusal puts it back with "Could not move the pin:
     * {error}" in red (W3; 59.7 A, 59.8). Either way the move is no Undo step. An undo or redo of a move (card 2.10b) sends the
     * version its own step's save got back (CC114): a move by someone else since is refused as `Stale`, the step is dropped
     * and the line reads "Undo skipped: {Name} changed this pin since."; when only the version moved and the spot did not,
     * resend on the fresh version (CC80). */
    move(issueId: string, spot: PinSpot, expectedVersion: string): Promise<PinView>;
    /** One stroke added or removed (card 2.10a, L16, R3-11A), in order, one at a time, each with the last answer's
     * version. A save still going after 0.8 s shows "Saving…" above the drawing bar; a refusal stops the queue and shows
     * "Not saved" with Retry (39 M6A). On a `Stale`, fetch the pin and upsert it (see `move`): Retry then sends on the
     * fresh version, and the strokes of an undo the viewer skipped stay as they are until the upsert. */
    saveDrawings(issueId: string, change: StrokeChange, expectedVersion: string): Promise<PinView>;
    /** The app's confirm, then delete (R4-3A). */
    requestDelete(issueId: string): Promise<boolean>;
    /** Optional (card 2.32, 47.5): removes the issue's pin, the issue stays (it moves to the host's fold). When present, menu C
     * offers "Remove pin" for pins this person may move; resolve when saved, reject with the words for the line (shown alone,
     * in red; with no words the line reads "Could not remove the pin.": card 2.42, 59.4 A, 59.7 A; "You no longer have
     * access to this file." in yellow: card 5.12a, 58.10 A). The lab page has none, so its menu is unchanged. No event:
     * the host already knows, and the pin leaves the viewer by itself. */
    removePin?(issueId: string): Promise<void>;
    /** Optional (card 2.37, from 5.4): saves a pin's head offset after a head drag, Reset head or Reset all heads, with
     * the version the pin came with (`PinView.version`; `move` carries only the spot, not the head). Resolve with the pin
     * as saved (its new version is kept); throw a `Stale` and the head goes back with M5A's line; any other refusal puts
     * the head back with "Could not save the head: {error}" in red (W4; 59.7 A). Without it the offset stays in the viewer only. One write per
     * pin is in flight at a time (with `move` and `saveDrawings`); a change made meanwhile goes next with the answer's
     * version. Versions as for `move`: the host records the answer's version in its own copy and never upserts it back.
     * Heads save only through this member, never also from the `pinmoved` or `pinheadsreset` events. */
    saveHead?(issueId: string, headOffset3d: XYZ | null, expectedVersion: string): Promise<PinView>;
  };
  annotations: {
    /** After each committed GD&T change (card 2.10a): an added item with no version, an edited one with the version it
     * came with (7.3b: last save wins). A refusal reads "Could not save the GD&T: {error}" in red (W7; 59.7 A, 59.8). */
    save(item: AnnotationView, expectedVersion?: string): Promise<AnnotationView>;
    /** An item gone from the lab (card 2.10a); an item already gone counts as removed. */
    remove(id: string, expectedVersion: string): Promise<void>;
  };
  measurements: {
    /** Once per new model, before any save (card 2.10a, 6.3b). Records made on another bundle (an earlier conversion) are
     * not kept, and the lab's line says so once per viewer (CC81; W9, approved as drawn, 59.8). A refusal is logged, never shown. */
    load(): Promise<KeptMeasurements>;
    /** The whole list after each change the person makes, tagged with the shown model's bundle (the LoadRequest's
     * `bundleId`). A refusal is logged, never shown. */
    save(list: KeptMeasurements): Promise<void>;
  };
  /** Optional (view-cube-axes G2b): the file revision's Up and Front, shared by everyone on the file. Settings' Up axis
   * and Front and Reset to defaults call `save` with the person's new pair after the viewer has shown it; resolve with
   * the orientation as saved (who and when; the viewer shows it) or with nothing (the viewer keeps what it shows); reject
   * and the viewer puts the old value back with "Could not save Up and Front. They are back as they were." in red. A
   * rejection is reported unless its error carries `expected: true` (a failure the host knows; the line says it). A change
   * followed (`commands.orientation.follow`) while the save was on its way stands: the answer or the refusal then changes
   * nothing on screen. With
   * a host's service the rows stay greyed until `commands.orientation.set` (or `LoadRequest.orientation`) brings an
   * orientation with `canEdit` true, and Properties' Orientation row reads "Loading…" until the first one. Left out,
   * the lab's own: kept in memory, editable from the start. */
  orientation?: {
    save(orientation: { up: OrientationAxis; front: OrientationAxis }): Promise<Orientation | void>;
  };
  /** Preloaded, synchronous (27.7A). */
  settings: {
    person(): PersonSettings;
    file(): FileSettings;
    patch(fields: Partial<PersonSettings>): void;
    patchFile(fields: Partial<FileSettings>): void;
  };
  /** Required (2.5 review, CC54): the host owns the theme; the module never writes `dark` on `<html>` (14.4). */
  theme: {
    current(): 'light' | 'dark';
    subscribe(fn: (theme: 'light' | 'dark') => void): () => void;
  };
  host: {
    /** The lab's mode word only ("View", "Measure", "Place Pin", ...); the app writes "Rev N · " + word (39 F1A, CC14). */
    setMode(word: string): void;
    close(): void;
    /** The app's discard question (C8). A host that leaves it out answers false: keep the work (CC54). 'pin-draft' asks the
     * app's own "Discard this issue?" (CC33). 'move-spot' (CC33, L9, 58.10 A) asks "Discard this spot move?" with "Continue
     * keeps the pin where you are moving it. Discard puts it back." (Continue keeps the move, Discard puts the pin back);
     * the lab page's own question is the title alone. 'gdt' (card 2.8e, PK12 A): Escape with an open GD&T bar asks
     * "Discard this change?" (Continue keeps the bar open, Discard closes it without saving); card 01a: only for a new
     * draft or an edit that changed something, so an unchanged edit closes without a question and is not `dirty`. The viewer has no Close of
     * its own: the host's Close or Back asks the same while `dirty.kind` is 'gdt'. Drawings never ask. */
    askDiscard(kind: 'pin-draft' | 'move-spot' | 'gdt'): Promise<boolean>;
    /** Optional (card 2.48, batch-1 R1 10A, call 16; 5.14): Enter over the viewer (the stage, the canvas or the page body,
     * with `keyScope` 'viewer') while a pin draft is open and the host owns the form (`ownPinForm` false) runs the host's
     * New issue form's Publish, as its own Enter does. One call per press; the form owns its checks and its in-flight guard.
     * Left out, Enter does nothing there. A throw or a rejected promise is reported. The lab page has none. */
    submitDraft?(): void;
    /** Optional (card 03a, KYU-230; supersedes 2.60's own mode): the view pill's Full screen and ⌘⇧F or Ctrl+Shift+F run
     * it. It toggles the browser's full screen (the app's covers the whole app). Left out, the lab's default: leave, or
     * enter on the page's root and lock Escape where the browser can. The viewer says "Full screen on." / "Full screen
     * off." and presses its button from `fullscreenchange`, so a refused request shows nothing. A throw is reported. */
    toggleFullScreen?(): void;
    /** Optional (card 01a, KYU-275): whether the person may edit this file, read live at each use. False greys the
     * Annotations list's Edit and Delete, the GD&T bars' and the drawing bar's bin, and the item menu's Delete, with
     * "Only people who can edit this file can do this", and the Delete key does nothing. Left out, true. A throw is
     * reported and reads true. The lab page has none. */
    canEdit?(): boolean;
    /** Whether new issues/pins may be placed. Read live, independent of file editing; absent means true. */
    canCreateIssue?(): boolean;
    user(): { id: string; name: string; initials: string };
    keyScope(event: KeyboardEvent): 'viewer' | 'panel' | 'none';
  };
  options: ViewerOptions;
}

/** Source: lab-services.js `LAB_OPTIONS` (the lab page's values: every `own…` true, `labChrome` true, `test` false). */
export interface ViewerOptions {
  /** False in the app: no Open, Sample or file-name box (34.2B). Read from card 2.8a (L8). */
  labChrome: boolean;
  /** False in the app: the lab's #pin-discard is off (C8). Read from card 2.8b (L9). */
  ownDiscardQuestion: boolean;
  /** False in the app: the draft hands off to the host (39 P1A). Read from card 2.8b (L10). */
  ownPinForm: boolean;
  /** Optional (card 2.65, 5.21 S6, CC175): the word on the host's New issue form's submit button ("Publish" in the app).
   * The draft's line names it ("Draft pin on {target}. Add a title, pick a kind and severity, then Publish"). Read only
   * with `ownPinForm` false; left out or blank, "Save", as the lab page's own form (Save issue). */
  pinSubmitWord?: string;
  /** False in the app: no Theme row in Settings; Dark follows the app (14.4). Read from card 2.8a (L18). */
  ownThemeRow: boolean;
  /** "Issues and tasks" (39 P3A). Read from card 2.8d (L19). */
  extraShortcutGroups?: ShortcutGroup[];
  phone: false;
  test: boolean;
}

/** D2's request (the app's): the signed link through `fetch`. `units` and `standard` are read from card 2.25 (L46);
 * `retry` (writers only) from card 2.21 (L42). `fetch` takes the load's signal (CC39). */
export interface LoadRequest {
  name: string;
  bundleId: string;
  /** The file's length unit and author standard (the STEP header, L39): the starting values where the lab's mm and ASME
   * stood, for each field the person has not set in `settings.person()` (a sparse record); the person's Length and
   * Standard win. Shown for this file only, never saved (card 2.25, L46, R3-6A, 21.1A, PK18 A). */
  units?: 'mm' | 'in';
  standard?: 'ASME' | 'ISO';
  retry?: () => Promise<void>;
  fetch(signal?: AbortSignal): Promise<Response>;
  /** Card 2.56 (CC131): open the model in this camera (from `commands.camera.get()`), in its projection, instead of the
   * new-model camera (PK9 A: iso, fit), with no fit shown first. Read once when the load starts; a newer load's own camera
   * (or none) wins. Missing or unusable (no finite position and target apart, an orthographic camera with no zoom), the
   * new-model camera, quietly. Meant for the same file: another model keeps its numbers, not a fit. The view pill's Reset
   * still returns to the new-model camera. */
  camera?: CameraState | null;
  /** The served bundle's deviation sidecar (use-measured-pick-window design Decision 3; restapi
   * deliver-cad-deviation-sidecar): each non-analytic face's measured drawn-mesh deviation, which widens that face's pin,
   * callout and re-find tolerances (and its part's cut-surface clicks) to the larger of 0.05 mm and the value. The host
   * gives the read's link as a fetch (never the link or a parsed body); null or absent when the read has none. Read once
   * when the load starts and fetched under the load's signal beside `fetch`; the model never waits for it. It applies to
   * this load's model only, and only when it is in by the time the model is shown and is valid for it: at most 1 MiB, one
   * JSON object with `bundleId`, `generation`, `algorithm` and `faces` (extra keys ignored), the displayed model's
   * bundle id and generation, algorithm `kyumi-deviation-v1`, parts that exist, face indexes in range, no face twice,
   * finite values from 0 to 50 mm, and non-analytic faces only. Otherwise the floors apply (0.05 mm on analytic faces,
   * half the non-analytic floor on the others), logged once on the console; nothing is shown and the load never fails.
   * A refused fetch is not retried in that load. */
  deviation?: { fetch(signal?: AbortSignal): Promise<Response> } | null;
  /** attach-cad-index-after-view (plan §15; contracts Part C, C2 and C5): true when `fetch` returns a view display, the
   * build's final drawing with every index field null (its index of faces and edges is still being made). The model is
   * drawn as any model is and `model` fires `viewing` in place of `ready`; the tools that need the index wait, each with
   * one reason, and no kept list, pin, callout or drawing is read, resolved or saved until
   * `commands.model.attachIndex`. Read once when the load starts. A view load reads no `deviation` sidecar (the attach
   * takes its own). Left out or false: a full load, exactly as before. */
  indexing?: boolean;
  /** view-cube-axes (design.md 2): the revision's orientation, read once when the load starts, so the first frame opens
   * in its frame (Default view, iso, about F + R + U); `commands.orientation.set` without the camera turn. Null is the
   * default (+Z / -Y); left out, the orientation the viewer holds stays. A `camera` still opens exactly as saved. */
  orientation?: Orientation | null;
}

/** One of the six axes, as the API writes it. */
export type OrientationAxis = '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z';

/** A file revision's orientation (view-cube-axes; the API's `GET /file-versions/{id}/orientation`): Up, and Front, one of
 * the four axes square to Up; who set it (null: the default, or not known) and when (ISO time); `canEdit`, whether this
 * person may change it (files.write). Default +Z / -Y. */
export interface Orientation {
  up: OrientationAxis;
  front: OrientationAxis;
  canEdit?: boolean;
  setBy?: { id: string | null; name: string } | null;
  setAt?: string | null;
}

/** What `commands.model.attachIndex` takes (attach-cad-index-after-view; contracts Part C, C5): the build's final
 * display, as `LoadRequest` gives a display. `bundleId` is the bundle of the view on screen (its `model` event's
 * `bundleId`); `fetch` the final display's signed link, called with the attach's signal; `deviation` the served bundle's
 * deviation sidecar, as `LoadRequest.deviation` (null or absent when the read has none). No `units` and no `standard`:
 * the view's load applied them. */
export interface IndexAttachRequest {
  bundleId: string;
  fetch(signal?: AbortSignal): Promise<Response>;
  deviation?: { fetch(signal?: AbortSignal): Promise<Response> } | null;
}

/** `commands.model.attachIndex` rejects with this when the index does not belong to the model on screen: no view is
 * there, or the bundle id, the generation or the part ids in order differ. Nothing was copied. */
export type IndexMismatch = Error & { name: 'IndexMismatch'; indexMismatch: true };

/** A failed server conversion, as the host's `model.load` rejects with it (CC65, card 2.21). The message is the line's
 * words ("File processing failed.", 39 M3B). */
export type ConversionFailed = Error & { conversionFailed: true };

/** The lab page's own request (CC54): a STEP file to convert, or none for the sample part. Source: main.js `load(file)`,
 * lab-services.js `createLabModel`. */
export interface LabLoadRequest {
  name: string;
  file?: File;
}

// ---------------------------------------------------------------------------------------------------------------------
// Pins
// ---------------------------------------------------------------------------------------------------------------------

export type Severity = 'critical' | 'major' | 'minor';          // pin-model.js PIN_SEVERITIES
export type PinKind = 'blocker' | 'finding' | 'question' | 'note'; // pin-model.js PIN_KINDS
export type PinTarget = 'face' | 'edge' | 'vertex' | 'centre' | 'part' | 'cap'; // pin-model.js PIN_TARGETS
export type Vec3 = [number, number, number];
export interface XYZ { x: number; y: number; z: number }       // pin-model.js toXYZ
export interface Raiser { name: string; initials: string }     // raiser.js normalizeRaiser

/** Source: pin-model.js `normalizeCapAnchor` (card MX2). */
export interface CapAnchor { kind: 'cap-face'; index: number; cutSignature: string; centroidMm: Vec3 }

/** Source: pin-model.js `buildPinDraft` and `normalizePin` (design D4). */
export interface PinAnchor {
  v: 1;
  frame: 'source-mm';
  target: PinTarget;
  snap: string | null;
  partId: string;
  componentId: string | null;
  occurrenceLabel: string;
  entity: { kind: 'face' | 'edge' | 'vertex'; index: number } | null;
  topology: string | null;
  generation: string | null;
  toleranceMm: number;
  cap?: CapAnchor;
}

/** Source: pin-model.js `normalizeCameraState`. */
export interface CameraState {
  position: XYZ;
  target: XYZ;
  up: XYZ | null;
  zoom: number | null;
  projection: 'orthographic' | 'perspective' | null;
}

/** Source: pin-model.js `normalizeSavedCut` (card F2b). */
export interface SavedCut {
  v: 1;
  sourceMode: 'xyz' | 'face';
  mode: 'independent' | 'overlap';
  planes: Record<'X' | 'Y' | 'Z', { enabled: boolean; coordinate: number; flip: boolean }>;
  face: {
    enabled: true;
    ref: { generation: string | null; partId: string; kind: 'face'; index: number } | null;
    originMm: Vec3;
    anchorMm: Vec3;
    normal: Vec3;
    offsetMm: number;
    flip: boolean;
  } | null;
}

/** The spot of a pin: `finalizePin`'s position, normal and anchor (pin-model.js). */
export interface PinSpot {
  position: XYZ;
  normal: XYZ | null;
  anchor: PinAnchor;
}

/** A placing click's draft before save. Source: pin-model.js `buildPinDraft` (the `pindraft` event's `draft`). */
export interface PinDraft extends PinSpot {
  severity: Severity | null;
  /** Empty, except from GD&T's Raise issue with the host's form: the prefilled title for that form (card 2.31). */
  title: string;
  labelOffset: { x: number; y: number };
  headOffset3d: XYZ | null;
  cameraState: CameraState | null;
  savedCut: SavedCut | null;
}

/** One stroke. Source: drawings.js `normalizeStroke` (card AN1). */
export interface Stroke {
  id: string;
  tool: 'pen' | 'high' | 'arrow' | 'line' | 'dash' | 'box' | 'circle' | 'cloud';
  colour: string;
  width: number;
  head: 'none' | 'open' | 'filled' | 'dot' | 'bar';
  both: boolean;
  plane: { origin: XYZ; normal: XYZ; up: XYZ };
  points: [number, number][];
  createdAt: string;
  by: Raiser | null;
  parentId: string | null;
}

/** A pin's drawings as the lab keeps them: `{v: 1, strokes}` (drawings.js `normalizeDrawings`). D2 wrote `Drawing[]`;
 * the lab's record is written here. */
export interface Drawings { v: 1; strokes: Stroke[] }

/** One stroke added or removed, by stroke id (D2). The lab keeps no change record today (it saves a pin's whole drawings);
 * card 2.10 (L16) wires `saveDrawings` and may refine this shape. */
export type StrokeChange = { add: Stroke } | { remove: string };

/** A host's pin. D2's fields; the lab reads the spot and the words (viewer-surface.js `pinFromView`), `status`,
 * `version`, `revision` and `canMove` from later cards (L13, L16, L43). `description`, `createdAt` and `cameraState` are
 * read by the lab too (pinFromView). Card 2.46: `status` is read for the callouts' issue count (only `'open'` counts). */
export interface PinView extends Omit<PinSpot, 'anchor'> {
  /** Null for a pin with no lab anchor (placed before the port; D7 "object or null", CC51): shown in the lab's "missing"
   * anchor state, where it was placed, with no highlight (card 2.27). */
  anchor: PinAnchor | null;
  issueId: string;
  version: string;
  kind: string;
  severity: Severity;
  title: string;
  raiser: Raiser;
  status: 'open' | 'closed' | 'archived';
  revision: number;
  pinnedOnRevision?: number;
  /** The author or a writer, and the issue open (31.8A); drives Move spot, head drag and Reset head (L43, card 2.22). */
  canMove: boolean;
  drawings?: Drawings;
  headOffset3d?: XYZ | null;
  savedCut?: SavedCut | null;
  description?: string;
  createdAt?: string;
  cameraState?: CameraState | null;
  /** The GD&T callout this issue was raised from (card 2.46, batch-1 R6 13A; 3.11f keeps it in the pin's geometry): the
   * callout counts the open pins that name it, shows its mark, and the opened issue reads "Raised from {name}". */
  calloutId?: string;
}

/** `services.pins.move` rejects with this when another person moved the pin first (39 M5A). */
export type Stale = Error & { byName: string };

/** A tile without a spot (D2, CC13). */
export type IssueTile = Omit<PinView, keyof PinSpot>;

/** D2's shape (CC13). @remarks For `renderIssueList`, card 2.9. */
export interface IssueListData {
  bucket: 'open' | 'closed' | 'archived';
  pinned: PinView[];
  olderRevision: PinView[];
  unpinned: IssueTile[];
  foldOpen: boolean;
  emptyText: string;
  openId: string | null;
  /** Card 2.9b: 'version' for a project file ("Pinned on version N"; W18, approved as drawn, 59.8); 'rev' (the default) for a file's
   * revisions ("Pinned on rev N"). N is the view's `pinnedOnRevision`, else its `revision`. */
  revisionWord?: 'rev' | 'version';
  /** Optional (card 2.41; 47.4 PK5, 49 8A): the bucket's issues pinned on this revision's 2D drawing (58.9 A; the API's
   * `pin_scope=on_drawing`, 3.11e), after search and filters. Drawn as the "On 2D" row below "Not pinned", in the fold's
   * look with its count chip; its tiles have no spot and read "Pinned on the drawing", with no Place Pin. The row hides
   * when this is empty or missing: pass [] with no drawing (8A), on a project file (CC32), on a 2D list, and while "Attached
   * to" is active (58.8 A, the `filters` event's `attachedToActive`, as for `unpinned`). */
  onDrawing?: IssueTile[];
  /** The "On 2D" row's state, as `foldOpen`: closed every time the panel opens (39 R2A); the host keeps it. */
  onDrawingOpen?: boolean;
}

/** D2's shape (CC13). @remarks For `renderIssueList`, card 2.9. */
export interface IssueListHandlers {
  open(issueId: string): void;
  delete(issueId: string): void;
  /** Current issue-write access. False hides deletion and refuses a retained tile callback. */
  canDelete?(issueId: string): boolean;
  placePin(issueId: string): void;
  openRevision(issueId: string, revision: number): void;
  toggleFold(open: boolean): void;
  /** Optional (card 2.41): the "On 2D" row asks to turn, as `toggleFold`; the host keeps `onDrawingOpen` and draws again.
   * A host that passes `onDrawing` brings it. The row's tiles open through `open`. */
  toggleOnDrawing?(open: boolean): void;
  /** Optional (card 2.16f, CC83 A): the tile's full spot in its hover text and accessible name, answered by the viewer
   * (`viewer.commands.pins.targetOf`), so the app's tiles name the re-found entity as the lab's list does; without it, or
   * when it answers null, the tile names the saved entity. */
  targetOf?(issueId: string): string | null;
  /** Optional (card 2.57, CC146): a pinned tile's row 3, answered by the viewer (`viewer.commands.pins.markOf`), so the
   * app's tiles show "Hidden by cut", "Part hidden" or "Pin hidden" and the re-find note as the lab's list does; draw the
   * list again on the viewer's `pinmarks` event. Older-revision, "Not pinned" and "On 2D" tiles never ask. Without it, or
   * when it answers null, row 3 shows only what the tile has of its own. */
  markOf?(issueId: string): PinMark | null;
}

/** A pin's row 3 in the issue list (card 2.57; pin-model.js CUT_HIDDEN_MARKER, PART_HIDDEN_MARKER, USER_HIDDEN_MARKER;
 * pin-anchor.js anchorNote). `marker`: why its head is not drawn, as a badge; `note`: the re-find note, when its entity
 * was not found again in this model. */
export interface PinMark {
  marker: 'Hidden by cut' | 'Part hidden' | 'Pin hidden' | null;
  note: string | null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Annotations and measurements
// ---------------------------------------------------------------------------------------------------------------------

export type AnnotationType = 'gdt' | 'datum' | 'text' | 'finish' | 'weld'; // annotation-model.js ANNOTATION_TYPES

/** One type's content as annotation-model.js checks it (its per-type normalizer); the fields are the lab's. */
export type AnnotationContent = { readonly [field: string]: unknown };

/** One item of annotation-store.js (annotation-model.js `normalizeAnnotation`), plus D2's `version` and `addedBy`. */
export interface AnnotationView {
  id: string;
  v: 1;
  type: AnnotationType;
  anchor: Omit<PinAnchor, 'target' | 'cap'> & { target: 'face' | 'edge' | 'vertex' | 'centre' };
  position: XYZ;
  normal: XYZ | null;
  boxOffset3d: XYZ | null;
  /**
   * The leader's end. A text keeps its Arrow style ('filled' | 'open' | 'dot' | 'bar' | 'none'). A datum's end is its saved
   * Leader end choice, 'auto' | 'dot' | 'arrow' | 'triangle' (card 2.52, batch-1 R3 1B, R4 14A); 'datum' (the old look)
   * stays readable and means 'auto', with no write (R4 16A).
   */
  leader: { enabled: boolean; end: 'filled' | 'open' | 'dot' | 'bar' | 'none' | 'datum' | 'auto' | 'arrow' | 'triangle' };
  standard: 'asme' | 'iso';
  gdt: AnnotationContent | null;
  datum: AnnotationContent | null;
  text: AnnotationContent | null;
  finish: AnnotationContent | null;
  weld: AnnotationContent | null;
  raisedBy: Raiser | null;
  createdAt: string;
  updatedAt: string;
  semantic: null;
  version?: string;
  addedBy?: Raiser;
}

/** A measuring reference as geometry-client.js `canonicalRef` sends it (original, point or cut surface). */
export type GeometryRef = { generation: string; partId: string; kind: string; readonly [field: string]: unknown };

/** One kept measurement. Source: measurement-history.js `save` and `keep`. */
export interface MeasurementRecord {
  id: number;
  bundleId: string;
  generation: string;
  entities: GeometryRef[];
  result: { id: string; value: number; readonly [field: string]: unknown };
  frame: unknown;
  method: string | null;
  toleranceMm: number | null;
  notes: string[];
  kept: boolean;
  keptSeq?: number;
  resolutions?: unknown[];
  cut?: SavedCut;
  axes?: unknown[];
  coordinates?: 'local';
}

/** The lab's list plus the model it belongs to (R3-9A). Source: lab-services.js `createLabMeasurements`. */
export interface KeptMeasurements { bundleId: string | null; items: MeasurementRecord[] }

// ---------------------------------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------------------------------

/** The person's settings (D9, card 2.11 L22; preferences.js `PERSON_RECORD_KEYS` and `PERSON_FIELD_KEYS`, the field
 * names of the API's CadViewerSettingsPatch, card 3.10): the Settings rows, the GD&T Standard, the section
 * plane colours, the Measure switches, tag chips and line colour, the snap choices, the view pill, and the panel states.
 * A field left out (a host whose store answers only what was saved) reads as the lab's default (preferences.js
 * `DEFAULT_PREFERENCES`, `PERSON_DEFAULTS`). `settings.apply` also takes `traceColour` for `lineColour` (2.20's name, typed there). */
export interface PersonSettings {
  mouseScheme?: 'onshape' | 'solidworks' | 'fusion' | 'creo';
  inputDevice?: 'auto' | 'mouse' | 'trackpad';
  pivotChoice?: 'cursor' | 'fit-target';
  rotateStyle?: 'orbit' | 'trackball';
  reverseZoom?: boolean;
  transparentPicking?: boolean;
  units?: 'mm' | 'cm' | 'm' | 'in';
  precision?: 'auto' | '0' | '1' | '2' | '3' | '4' | '6';
  openIn?: 'ortho' | 'perspective';
  smoothCamera?: boolean;
  /** A step index, 0 to 4 (preferences.js SPEED_STEPS). */
  orbitSpeed?: number;
  zoomSpeed?: number;
  /** 1 to 10. */
  keptLimit?: number;
  gdtStandard?: 'asme' | 'iso';
  /** Card 2.61: the Measure card's mode, Inspect A/B or a total; Measure opens in it (Inspect A/B where the measuring
   * service lacks the total). Reset to defaults puts back 'inspect'. */
  measureMode?: 'inspect' | 'aggregate_length' | 'aggregate_area';
  /** Card 2.62: Settings' Keyboard row. The keys every label names and the Undo, Redo and Full screen chords the viewer
   * takes: 'mac' (⌘Z, ⌘⇧Z, ⌘⇧F, and 2.60's ⌃⇧F fallback for Full screen), 'windows' (Ctrl+Z, Ctrl+Y or Ctrl+Shift+Z, Ctrl+Shift+F) or 'auto', the detected system.
   * The pointer stays on the detected system (Ctrl+click on a Mac is still the right button). Reset to defaults puts back
   * 'auto'. A host key scope that passes the viewer's modified chords should pass both systems' Undo, Redo and Full screen
   * chords, since the choice can differ from the system. */
  keyboard?: 'auto' | 'mac' | 'windows';
  planeColours?: Record<'X' | 'Y' | 'Z', 'blue' | 'green' | 'red' | 'amber' | 'purple'>;
  legs?: boolean;
  /** On by default (L20, 21.4A). */
  runningDistance?: boolean;
  /** On by default (L20, 21.4A). */
  traceLine?: boolean;
  /** null: none picked, the line follows the theme. */
  lineColour?: 'ink' | 'teal' | 'orange' | 'magenta' | 'yellow' | null;
  tagPickNames?: boolean;
  tagPartNames?: boolean;
  snapping?: boolean;
  snapKinds?: ('vertex' | 'endpoint' | 'centre' | 'midpoint' | 'on-edge' | 'on-face')[];
  viewNames?: boolean;
  viewPillOpen?: boolean;
  /** The whole-tree fold (21.5A); open by default. */
  partsTreeOpen?: boolean;
  /** The side card open or on its rail (21.5A); open by default. */
  sideCardOpen?: boolean;
  /** view-cube-axes (design.md 3): the view cube's navigation arrows and X, Y, Z arrows, on by default. */
  cubeArrows?: boolean;
  cubeAxes?: boolean;
  /** The cube's Size slider value, -1 (50%) to 1 (150%) in steps of 0.05; 0 (100%) by default. */
  cubeSize?: number;
}

/** Per person per file (D9, 21.2C, 21.3A): the Display rows the lab stores (preferences.js `FILE_KEYS`) and density;
 * Reset leaves them alone (L21). Up axis is no longer here: Up and Front are the file revision's, shared
 * (`Orientation`, view-cube-axes). A field left out reads as the lab's default. `modelColour` (`#rrggbb`, or
 * null for Original, CC86) is saved through `patchFile` when the person changes it and applied by `settings.applyFile`
 * (the Display menu's Custom row); the lab page's own service does not keep it. Density is
 * the Properties field's value (properties.js `parseDensity`): Properties starts from it when a model opens, and the
 * person's change is saved through `patchFile({density})`, null when cleared (card 2.36, R4-5A); the lab page's own
 * service does not keep it. */
export interface FileSettings {
  displayMode?: 'shaded-with-edges' | 'shaded' | 'wireframe';
  drawingsShown?: 'with-pin' | 'all' | 'none';
  gdtShown?: boolean;
  calloutsShown?: boolean;
  treeGround?: 'transparent' | 'background';
  /** A custom colour (`#rrggbb`), or null for Original (CC86). */
  modelColour?: string | null;
  density?: { value: number; unit: 'kg/m3' } | null;
}

/** One group of the shortcuts sheet. Source: lab-keymap.js `shortcutGroups`. As `options.extraShortcutGroups` (2.8d, L19): a
 * row with `chords` (keys the viewer binds) has its keycaps drawn from them and moves the lab's row that holds them; a row
 * with `keys` only is a static row. The sheet's own groups carry both. */
export interface ShortcutGroup {
  name: string;
  glyph: string;
  rows: { label: string; keys?: string[]; chords?: string[] }[];
}

/** The shortcuts sheet's "Issues and tasks" group (39 P3A, pins board 2): I, `]` and `[` move out of "Pins and edit" in the
 * app's words, and C is added as a static row. A host passes it in `options.extraShortcutGroups`. Source: lab-keymap.js. */
export const ISSUES_SHORTCUT_GROUP: ShortcutGroup;

// ---------------------------------------------------------------------------------------------------------------------
// The measuring service
// ---------------------------------------------------------------------------------------------------------------------

/** The lab's health answer. Source: kyumi_cad_service/app.py `/api/health`; geometry-client.js reads `capabilities`. */
export interface Capabilities {
  service?: string;
  cacheVersion?: string;
  displayFormat?: { format: string; version: number; contentType: string };
  kernelPackages?: Record<string, string>;
  kernelBuilds?: Record<string, string>;
  capabilities: { contractVersions: number[]; operations: string[] };
}

/** The lab's dispatch names (CC58). */
export type LabOperation = 'references' | 'reference_frame' | 'aggregate_length' | 'aggregate_area' | 'inspect' | 'angle' | 'properties' | 'section_profile_v1';

/** The body of `/api/measure`. Source: geometry-client.js `geometryRequest`. */
export interface LabMeasureRequest {
  contractVersion: 1;
  bundleId: string;
  generation: string;
  operation: LabOperation;
  entities?: GeometryRef[];
  frameRefs?: { origin: GeometryRef; normal: GeometryRef; xDirection: GeometryRef };
  scope?: { type: 'model' } | { type: 'parts'; partIds: string[] };
  density?: { value: number; unit: 'kg/m3' };
  cut?: { source: unknown; planes: { normal: Vec3; offsetMm: number; trims: { normal: Vec3; offsetMm: number }[] }[] };
  partIds?: string[];
}

/** The service's JSON. `ok: false` with `error` and `code` on a refusal (an HTTP error included, CC54); the rest is the
 * operation's answer (kyumi_cad_service measure.py). Card 2.12 (L23, E1A): an HTTP refusal also carries its `status` and
 * its Retry-After header as sent (`retryAfter`: delay seconds or an HTTP date); a 429, 503 or 504 (or a failed fetch) is
 * asked again quietly by the module (measure-retry.js), and a host answering these statuses gets the lab's Retry. */
export interface LabMeasureAnswer {
  ok: boolean;
  contractVersion?: 1;
  bundleId?: string;
  operation?: string;
  error?: string;
  code?: string;
  status?: number;
  retryAfter?: string | null;
  readonly [field: string]: unknown;
}

// ---------------------------------------------------------------------------------------------------------------------
// The display payload
// ---------------------------------------------------------------------------------------------------------------------

/** One part's drawing arrays. Source: display-format.js `decodeDisplay` (the writer: display_format.py `_encode_shape`). */
export interface DisplayShape {
  vertices: Float32Array;
  normals: Float32Array;
  triangles: Uint32Array;
  edges: Float32Array;
  obj_vertices: Float64Array;
  triangles_per_face: Uint16Array | Uint32Array;
  segments_per_edge: Uint16Array | Uint32Array;
  face_types: Uint8Array | Uint16Array | Uint32Array;
  edge_types: Uint8Array | Uint16Array | Uint32Array;
}

/** One part. Source: kyumi_cad_service/convert.py (the part record). `geometryClass`, `capEligible` and `topologyDigest`
 * are index fields: null on every part of a view display (attach-cad-index-after-view; contracts Part C, C2) until
 * `commands.model.attachIndex` copies them in; a full display may also lack a part's digest. */
export interface DisplayPart {
  id: string;
  name: string;
  renderback: boolean;
  type: 'shapes';
  subtype: 'solid';
  geometryClass: string | null;
  capEligible: boolean | null;
  topologyDigest: string | null;
  shape: DisplayShape;
  state: [number, number];
  componentId: string;
  faceColors: (string | null)[];
  faceAlpha: number[];
  colorSource: 'source' | 'fallback';
  color: string;
  alpha: number;
  loc: [Vec3, [number, number, number, number]];
  bb: null;
}

/** One node of the assembly tree. Source: kyumi_cad_service/xcaf_import.py. */
export interface AssemblyNode {
  id: string;
  name: string;
  children: AssemblyNode[];
  partIds: string[];
  readonly [field: string]: unknown;
}

/** What `readDisplayResponse` resolves. Source: kyumi_cad_service/convert.py (the result) as display_format.py writes it
 * and display-format.js reads it. */
export interface DisplayPayload {
  name: string;
  stats: { readonly [count: string]: number };
  units: 'mm';
  shapes: {
    version: 3;
    id: string;
    name: string;
    parts: DisplayPart[];
    loc: [Vec3, [number, number, number, number]];
    bb: { xmin: number; xmax: number; ymin: number; ymax: number; zmin: number; zmax: number };
  };
  bundleId: string;
  generation: string;
  /** Per part id, the exact snap data (flat Float64Arrays where NaN means null); read by the lab's snapping. An index
   * field: null for every part id on a view display (C2), until the index is attached. */
  snapGeometry?: { readonly [partId: string]: unknown } | null;
  assemblyTree: AssemblyNode;
  contract: unknown;
  sourceUnits: unknown;
  /** The STEP header's author system (card 2.18c, L39). */
  authorSystem: unknown;
  /** The validity answer, an index field: null on a view display (C2). */
  validation: { isValid: boolean } | null;
  /** The import notes' entries. A view display holds only what the view pass knows (standalone geometry, mixed opacity,
   * degenerate edges); the attach replaces the list with the final display's. */
  skippedGeometry: { readonly [field: string]: unknown }[];
  capabilities: { originalMeasurements: boolean; assemblyHierarchy: boolean; sourceColors: boolean; placements: string };
}

// ---------------------------------------------------------------------------------------------------------------------
// The test handle
// ---------------------------------------------------------------------------------------------------------------------

/** Today's `labApp` (main.js), plus the library's `THREE`. Read-only probes and actions for the harness. Members are listed
 * by name; their values are the lab's own and untyped here. */
export interface LabTestHandle {
  viewer: unknown;
  THREE: unknown;
  display: unknown;
  effects: unknown;
  section: unknown;
  measurement: unknown;
  properties: unknown;
  faceTools: unknown;
  load(file?: File): Promise<void>;
  runAction(action: string, ...args: unknown[]): unknown;
  setStatus(text: string, options?: { kind?: 'message' | 'warning' | 'error'; readonly [option: string]: unknown }): unknown;
  setTheme(choice: 'light' | 'dark' | 'system'): unknown;
  setSetting(key: string, value: unknown): unknown;
  /** A `lab:` event on the viewer's bus; returns the unsubscribe. */
  on(name: string, fn: (event: CustomEvent) => void): () => void;
  readonly payload: DisplayPayload | null;
  /** attach-cad-index-after-view: the view flag (null with no view on screen), and the two `commands.model` members. */
  readonly indexing: 'running' | 'failed' | null;
  attachIndex(request: IndexAttachRequest): Promise<void>;
  indexingFailed(failed?: boolean): void;
  readonly [member: string]: unknown;
}
