/**
 * T3o: the inbox lists render only their visible rows, windowed the way the board's List view
 * windows its rows (`boardListRowWindow`). Rows have one fixed height so the window is exact.
 */
import { useEffect, useRef, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { boardListRowWindow } from "../boardList";

/** Matches the rows' `h-[60px]`. */
const BOARD_INBOX_ROW_HEIGHT = 60;
const OVERSCAN = 8;
/** Before the first measure: enough rows for a tall window. */
const INITIAL_HEIGHT = 20 * BOARD_INBOX_ROW_HEIGHT;

export function useInboxRowWindow(rowCount: number) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ scrollTop: 0, height: INITIAL_HEIGHT });
  const measure = () => {
    const element = ref.current;
    if (element === null) return;
    const { scrollTop, clientHeight: height } = element;
    setViewport((current) =>
      current.scrollTop === scrollTop && current.height === height
        ? current
        : { scrollTop, height },
    );
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the scroller's size to window the rows
  useEffect(() => {
    measure();
    const element = ref.current;
    if (element === null) return;
    return observeResize(element, measure);
  }, [measure]);
  const { start, end } = boardListRowWindow({
    scrollTop: viewport.scrollTop,
    viewportHeight: viewport.height,
    rowCount,
    rowHeight: BOARD_INBOX_ROW_HEIGHT,
    overscan: OVERSCAN,
  });
  /** Scrolls the list just enough to show row `index`. */
  const reveal = (index: number) => {
    const element = ref.current;
    if (element === null) return;
    const top = index * BOARD_INBOX_ROW_HEIGHT;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + BOARD_INBOX_ROW_HEIGHT > element.scrollTop + element.clientHeight) {
      element.scrollTop = top + BOARD_INBOX_ROW_HEIGHT - element.clientHeight;
    }
  };
  return {
    ref,
    onScroll: measure,
    start,
    end,
    padTop: start * BOARD_INBOX_ROW_HEIGHT,
    padBottom: (rowCount - end) * BOARD_INBOX_ROW_HEIGHT,
    reveal,
  };
}
