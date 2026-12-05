// TradieLite keyboard shortcuts. One listener for the whole app.
//   Single keys (N, I, E, /, ?) only fire when you're not typing in a box, like Gmail,
//   because the browser already owns Ctrl+N and friends in the web tour.
//   Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z go to the quote and invoice editor while it's open.
// Works the same in a browser and inside the Windows app (WebView2), where page key events
// still arrive even with the browser's own accelerator keys switched off.

let app = null;          // .NET object for single-key shortcuts (Components/Shortcuts.razor)
let undoTarget = null;   // .NET object for the editor's undo and redo (Pages/DocEdit.razor)
let listening = false;

const singleKeys = new Set(["n", "i", "e", "?"]);

function isField(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

function onKeyDown(e) {
  const ctrl = e.ctrlKey || e.metaKey;

  if (ctrl && !e.altKey && undoTarget) {
    const k = e.key.toLowerCase();
    const undo = k === "z" && !e.shiftKey;
    const redo = k === "y" || (k === "z" && e.shiftKey);
    if (undo || redo) {
      e.preventDefault();
      // Commit what's half-typed in the box first, so it counts as a change of its own and is what gets undone.
      const el = document.activeElement;
      if (isField(el) && !el.isContentEditable) el.dispatchEvent(new Event("change", { bubbles: true }));
      const target = undoTarget;
      setTimeout(() => target.invokeMethodAsync(undo ? "Undo" : "Redo"), 0);
      return;
    }
  }

  if (ctrl || e.altKey || e.defaultPrevented || e.repeat || !app) return;

  if (e.key === "Escape") { app.invokeMethodAsync("OnKey", "Escape"); return; }
  if (isField(e.target) || isField(document.activeElement)) return;

  if (e.key === "/") {
    const search = document.querySelector("input.search");
    if (search) { e.preventDefault(); search.focus(); search.select(); }
    return;
  }

  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (singleKeys.has(k)) {
    e.preventDefault();
    app.invokeMethodAsync("OnKey", k);
  }
}

export function start(dotNetApp) {
  app = dotNetApp;
  if (!listening) {
    document.addEventListener("keydown", onKeyDown, true);
    listening = true;
  }
}

export function stop() { app = null; }

export function setUndoTarget(target) { undoTarget = target; }

export function clearUndoTarget(target) { if (undoTarget === target) undoTarget = null; }
