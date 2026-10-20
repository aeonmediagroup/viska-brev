// Ord-diff via vendorerad jsdiff (vendor/diff.min.js, BSD-3).
import * as DiffModule from "../../vendor/diff.min.js"; // UMD → globalThis.Diff

export function wordDiff(oldText, newText) {
  const differ = globalThis.Diff || globalThis.self?.Diff || globalThis.window?.Diff || DiffModule.default || DiffModule;
  return differ.diffWordsWithSpace(oldText, newText)
    .map(({ value, added, removed }) => ({
      value,
      added: !!added,
      removed: !!removed
    }));
}

export function diffStats(ops) {
  let changes = 0;
  for (const op of ops) {
    if (op.added || op.removed) changes++;
  }
  return changes;
}

// Renderar diff-operationer som <ins>/<del>-spans i en container.
export function renderDiff(container, ops) {
  container.textContent = "";
  for (const op of ops) {
    let node;
    if (op.added) {
      node = document.createElement("ins");
      node.textContent = op.value;
    } else if (op.removed) {
      node = document.createElement("del");
      node.textContent = op.value;
    } else {
      node = document.createTextNode(op.value);
    }
    container.appendChild(node);
  }
}
