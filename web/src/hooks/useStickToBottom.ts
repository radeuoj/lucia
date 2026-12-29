import { useCallback, useEffect, useRef } from "react";
import type { RefObject } from "react";

const AT_BOTTOM_PX = 24;

export function updateStick(
  el: HTMLElement,
  stickRef: RefObject<boolean>,
  lastTopRef: RefObject<number>,
  lastHeightRef: RefObject<number>,
  lastClientRef: RefObject<number>,
) {
  const top = el.scrollTop;
  const height = el.scrollHeight;
  const client = el.clientHeight;
  const distance = Math.max(0, height - client - top);
  // An upward scroll while content isn't shrinking and the viewport isn't
  // growing is the reader, even if they're still within the at-bottom
  // threshold. A growing viewport (e.g. the approval bar collapsing) clamps
  // scrollTop down too, which must not count as scrolling away.
  if (
    top < lastTopRef.current &&
    height >= lastHeightRef.current &&
    client <= lastClientRef.current
  ) {
    stickRef.current = false;
  } else if (distance <= AT_BOTTOM_PX) {
    stickRef.current = true;
  }
  lastTopRef.current = top;
  lastHeightRef.current = height;
  lastClientRef.current = client;
}

/**
 * Keeps the conversation pinned to the bottom while streaming.
 *
 * Turns off when the user scrolls up (so streaming doesn't yank them back
 * down) and back on when they return to the bottom or switch/send.
 */
export function useStickToBottom(scrollDeps: unknown[]) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const lastTopRef = useRef(0);
  const lastHeightRef = useRef(0);
  const lastClientRef = useRef(0);

  const pinToBottom = useCallback(() => {
    stickRef.current = true;
    lastTopRef.current = 0;
    lastHeightRef.current = 0;
    lastClientRef.current = 0;
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, scrollDeps);

  // Expanding a collapsible card changes content height without changing
  // the row list; keep the conversation pinned if we were at the bottom.
  useEffect(() => {
    const inner = innerRef.current;
    const scroller = scrollerRef.current;
    if (!inner || !scroller) return;
    const observer = new ResizeObserver(() => {
      if (stickRef.current) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  const onScroll = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    updateStick(el, stickRef, lastTopRef, lastHeightRef, lastClientRef);
  }, []);

  return { scrollerRef, innerRef, onScroll, pinToBottom };
}
