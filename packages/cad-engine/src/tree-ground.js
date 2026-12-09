// Card TR1 (28 Sep 2026, DECISIONS "Tree background switch"): Display's Tree row, Transparent | Background. The choice is
// the flat preference `treeGround` (preferences.js), Transparent by default. It lands on the page as
// body[data-tree-ground], which tree.css reads: Transparent is the tree before TX1 item 9 (no card, the halos), Background
// is item 9's card. The tree's box is also the file header box (a one-part file's tree is its top line, the file name),
// so the one state covers both.
export const TREE_GROUNDS = Object.freeze(['transparent', 'background']);
export const DEFAULT_TREE_GROUND = 'transparent';
export const treeGroundOf = value => (TREE_GROUNDS.includes(value) ? value : DEFAULT_TREE_GROUND);
// TR1 review m4: the harness hook takes only a real choice, so a mistyped one fails loudly instead of quietly applying
// Transparent (stored data keeps treeGroundOf's quiet fallback).
export function checkedTreeGround(value) {
  if (!TREE_GROUNDS.includes(value)) throw new TypeError(`setTreeGround: "${value}" is not one of ${TREE_GROUNDS.join(', ')}`);
  return value;
}

// Put the state on the viewer's box and press the row's matching button (aria-pressed and s-active, as Display's other
// rows). Card L5: the box is the root of the viewer's document (main.js's scoped document), else the page's body.
export function applyTreeGround(doc, value) {
  const ground = treeGroundOf(value);
  const box = doc?.root || doc?.body;
  if (box && box.dataset.treeGround !== ground) box.dataset.treeGround = ground;
  for (const button of doc?.querySelectorAll?.('[data-tree-ground-choice]') || []) {
    const on = button.dataset.treeGroundChoice === ground;
    button.classList.toggle('s-active', on);
    button.setAttribute('aria-pressed', String(on));
  }
  return ground;
}

// The row's buttons: a click on the other choice hands it to `choose` (main.js stores it and applies it).
export function wireTreeGround(doc, {current, choose}) {
  for (const button of doc?.querySelectorAll?.('[data-tree-ground-choice]') || []) {
    button.addEventListener('click', () => {
      const ground = button.dataset.treeGroundChoice;
      if (!TREE_GROUNDS.includes(ground) || ground === current()) return;
      choose(ground);
    });
  }
}
