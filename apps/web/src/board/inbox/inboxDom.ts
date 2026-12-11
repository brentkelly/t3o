// T3o: DOM guards the inbox's keys and swipes share (T3O-157).

/** A field, or a dialog or popup, where keys belong to what has focus. */
export function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable ||
      target.closest('[role="dialog"], [aria-modal="true"], [data-slot$="popup"]') !== null)
  );
}

/** Whether a touch that starts at `target` may swipe the item shown in `container`. */
export function boardInboxSwipeStartsOnItem(target: EventTarget, container: Element): boolean {
  if (!(target instanceof Element) || !container.contains(target)) return false;
  if (isTypingTarget(target)) return false;
  for (let node: Element | null = target; node !== null && node !== container;) {
    const overflowX = getComputedStyle(node).overflowX;
    if ((overflowX === "auto" || overflowX === "scroll") && node.scrollWidth > node.clientWidth) {
      return false;
    }
    node = node.parentElement;
  }
  return true;
}
