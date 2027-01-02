// Shared overlay stack for DialogShell dialogs and the photo
// lightbox (2027-01-03 evaluation: each listened for Esc on
// window independently, so with both open one Esc closed
// both). Only the topmost overlay handles Esc/Tab; lower
// overlays stay open underneath.
const stack: symbol[] = [];

export function pushOverlay(id: symbol): () => void {
  stack.push(id);
  return () => {
    const at = stack.indexOf(id);
    if (at >= 0) stack.splice(at, 1);
  };
}

export function isTopOverlay(id: symbol): boolean {
  return stack[stack.length - 1] === id;
}

export function overlayDepth(): number {
  return stack.length;
}
