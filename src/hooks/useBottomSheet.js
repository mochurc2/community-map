import { useState, useRef, useEffect, useCallback, useMemo } from "react";

const getViewportHeight = () => {
  if (typeof window === "undefined") return 800;
  return window.visualViewport?.height || window.innerHeight || 800;
};

/**
 * Draggable snap-point bottom sheet hook for mobile panels.
 * Supports "peek", "half", and "full" snap points plus optional swipe-to-dismiss.
 */
export function useBottomSheet({
  enabled = false,
  sheetKey = "",
  defaultSnap = "half",
  topInset = 110,
  allowSwipeDismiss = true,
  onDismiss = null,
  direction = "up",
  bodySelector = ".panel-body",
}) {
  const dirSign = direction === "down" ? 1 : -1;
  const [viewportHeight, setViewportHeight] = useState(getViewportHeight);
  const [snapState, setSnapState] = useState({ key: sheetKey, snap: defaultSnap });
  const [dragHeight, setDragHeight] = useState(null);
  const dragRef = useRef({
    active: false,
    pointerId: null,
    startY: 0,
    startHeight: 0,
    maxDragHeight: 0,
    lastY: 0,
    lastTime: 0,
    velocity: 0,
    moved: false,
  });

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return undefined;
    const handleResize = () => setViewportHeight(getViewportHeight());
    window.addEventListener("resize", handleResize);
    window.visualViewport?.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.visualViewport?.removeEventListener("resize", handleResize);
    };
  }, [enabled]);

  const snapHeights = useMemo(() => {
    const safeTop = Math.max((topInset || 0) + 10, 72);
    const maxFull = Math.max(240, viewportHeight - safeTop - 10);
    const peek = Math.min(184, Math.max(148, Math.round(maxFull * 0.29)));
    const half = Math.min(Math.round(viewportHeight * 0.54), maxFull);
    return { peek, half, full: maxFull };
  }, [topInset, viewportHeight]);

  const currentSnap = snapState.key === sheetKey ? snapState.snap : defaultSnap;

  const setSnap = useCallback(
    (nextSnap) => {
      setSnapState({ key: sheetKey, snap: nextSnap });
    },
    [sheetKey]
  );

  const handleToggleSnap = useCallback(
    (event) => {
      if (!enabled) return;
      if (dragRef.current.moved) {
        dragRef.current.moved = false;
        return;
      }
      if (currentSnap === "full") {
        setSnap("half");
      } else if (currentSnap === "peek") {
        setSnap("half");
      } else {
        const panelEl = event?.currentTarget?.closest?.(".floating-panel, .pin-list-top-card");
        const bodyEl = panelEl?.querySelector?.(bodySelector);
        const overflowPx = bodyEl ? Math.max(0, bodyEl.scrollHeight - bodyEl.clientHeight) : 0;
        setSnap(overflowPx <= 2 ? "peek" : "full");
      }
    },
    [bodySelector, currentSnap, enabled, setSnap]
  );

  const handlePointerDown = useCallback(
    (event) => {
      if (!enabled) return;
      if (event.button !== undefined && event.button !== 0) return;
      if (event.target.closest("button:not(.sheet-drag-handle), a, input, textarea, select")) {
        return;
      }

      const panelEl = event.currentTarget.closest(".floating-panel, .pin-list-top-card");
      const renderedHeight = panelEl
        ? Math.round(panelEl.getBoundingClientRect().height)
        : snapHeights[currentSnap] ?? snapHeights.half;
      const bodyEl = panelEl?.querySelector?.(bodySelector);
      const overflowPx = bodyEl ? Math.max(0, bodyEl.scrollHeight - bodyEl.clientHeight) : 0;
      const maxContentHeight = Math.min(
        snapHeights.full,
        Math.max(renderedHeight, renderedHeight + overflowPx)
      );

      const now = performance.now();
      dragRef.current = {
        active: true,
        pointerId: event.pointerId,
        startY: event.clientY,
        startHeight: renderedHeight,
        maxDragHeight: maxContentHeight,
        lastY: event.clientY,
        lastTime: now,
        velocity: 0,
        moved: false,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    [bodySelector, currentSnap, enabled, snapHeights]
  );

  const handlePointerMove = useCallback(
    (event) => {
      const state = dragRef.current;
      if (!state.active || state.pointerId !== event.pointerId) return;

      const deltaY = event.clientY - state.startY;
      if (Math.abs(deltaY) > 6) {
        state.moved = true;
      }
      if (!state.moved) return;

      const now = performance.now();
      const dt = Math.max(1, now - state.lastTime);
      state.velocity = (event.clientY - state.lastY) / dt;
      state.lastY = event.clientY;
      state.lastTime = now;

      const minHeight = allowSwipeDismiss ? 72 : snapHeights.peek;
      const upperBound = state.maxDragHeight || snapHeights.full;
      const nextHeight = Math.max(
        minHeight,
        Math.min(upperBound, state.startHeight + deltaY * dirSign)
      );
      setDragHeight(nextHeight);
    },
    [allowSwipeDismiss, dirSign, snapHeights.full, snapHeights.peek]
  );

  const finishDrag = useCallback(
    (event) => {
      const state = dragRef.current;
      if (!state.active) return;
      if (event && state.pointerId !== null && event.pointerId !== state.pointerId) return;

      const wasMoved = state.moved;
      const velocity = state.velocity;
      const startHeight = state.startHeight;
      const upperBound = state.maxDragHeight || snapHeights.full;
      const finalDeltaY = event ? event.clientY - state.startY : 0;
      const finalHeight = Math.max(
        allowSwipeDismiss ? 72 : snapHeights.peek,
        Math.min(upperBound, startHeight + finalDeltaY * dirSign)
      );

      state.active = false;
      state.pointerId = null;
      setDragHeight(null);

      if (!wasMoved) return;

      // Fast flick gestures (positive = expand, negative = collapse)
      const signedVelocity = velocity * dirSign;
      if (signedVelocity < -0.45) {
        if (currentSnap === "full") {
          setSnap("half");
        } else if (currentSnap === "half") {
          setSnap("peek");
        } else if (allowSwipeDismiss && onDismiss) {
          onDismiss();
        } else {
          setSnap("peek");
        }
        return;
      }

      if (signedVelocity > 0.45) {
        if (currentSnap === "peek") {
          setSnap("half");
        } else {
          setSnap("full");
        }
        return;
      }

      // Swipe below peek dismisses
      if (allowSwipeDismiss && onDismiss && finalHeight < snapHeights.peek * 0.72) {
        onDismiss();
        return;
      }

      // Nearest snap point
      const candidates = [
        { name: "peek", dist: Math.abs(finalHeight - snapHeights.peek) },
        { name: "half", dist: Math.abs(finalHeight - snapHeights.half) },
        { name: "full", dist: Math.abs(finalHeight - snapHeights.full) },
      ];
      candidates.sort((a, b) => a.dist - b.dist);
      setSnap(candidates[0].name);
    },
    [allowSwipeDismiss, currentSnap, dirSign, onDismiss, setSnap, snapHeights]
  );

  const dragZoneProps = useMemo(
    () =>
      enabled
        ? {
            onPointerDown: handlePointerDown,
            onPointerMove: handlePointerMove,
            onPointerUp: finishDrag,
            onPointerCancel: finishDrag,
          }
        : {},
    [enabled, finishDrag, handlePointerDown, handlePointerMove]
  );

  const isDragging = dragHeight !== null;
  const activeHeight = snapHeights[currentSnap] ?? snapHeights.half;

  const sheetStyle = useMemo(
    () =>
      enabled
        ? isDragging
          ? {
              height: `${Math.round(dragHeight)}px`,
              maxHeight: `${Math.round(snapHeights.full)}px`,
            }
          : {
              maxHeight: `${Math.round(activeHeight)}px`,
            }
        : undefined,
    [activeHeight, dragHeight, enabled, isDragging, snapHeights.full]
  );

  return {
    currentSnap,
    setSnap,
    sheetStyle,
    isDragging,
    isFull: currentSnap === "full",
    dragZoneProps,
    handleToggleSnap,
  };
}

export default useBottomSheet;
