import { useState, useEffect, useRef, useCallback } from 'react';

const getInitialPlacement = () => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "side";
  }
  return window.matchMedia("(min-width: 960px), (orientation: landscape) and (min-width: 560px)")
    .matches
    ? "side"
    : "bottom";
};

/**
 * Hook to manage panel state (which panel is open, placement, expanded state)
 */
export function usePanelState({ selectedLocation, hasSubmitted }) {
  const [panelPlacement, setPanelPlacement] = useState(getInitialPlacement);
  const [activePanel, setActivePanel] = useState(() =>
    getInitialPlacement() === "side" ? "info" : null
  );
  const [showFullAddFormState, setShowFullAddForm] = useState(false);
  const [titleCardHeight, setTitleCardHeight] = useState(0);
  const [titleCardBounds, setTitleCardBounds] = useState({ top: 0, bottom: 0, height: 0 });
  const titleCardRef = useRef(null);

  // Handle responsive panel placement
  useEffect(() => {
    const mediaQuery = window.matchMedia("(min-width: 960px), (orientation: landscape) and (min-width: 560px)");

    const handlePlacement = (isWideEnoughOrLandscape) => {
      const placement = isWideEnoughOrLandscape ? "side" : "bottom";
      setPanelPlacement((prev) => (prev === placement ? prev : placement));
    };

    handlePlacement(mediaQuery.matches);

    const handleChange = (event) => handlePlacement(event.matches);
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, []);

  // Derive effective add form expansion without cascading setState-in-effect renders
  const showFullAddForm =
    activePanel === "add" && hasSubmitted
      ? false
      : activePanel === "add" && panelPlacement === "side" && Boolean(selectedLocation)
        ? true
        : showFullAddFormState;

  // Track title card height for positioning
  useEffect(() => {
    const node = titleCardRef.current;
    if (!node) return;

    const root = document.documentElement;
    const updateHeight = () => {
      const rect = node.getBoundingClientRect();
      const nextHeight = rect.height;
      setTitleCardHeight(nextHeight);
      setTitleCardBounds({ top: rect.top, bottom: rect.bottom, height: rect.height });
      root.style.setProperty("--title-card-height", `${nextHeight}px`);
    };

    updateHeight();

    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => updateHeight()) : null;
    resizeObserver?.observe(node);
    window.addEventListener("resize", updateHeight);

    return () => {
      window.removeEventListener("resize", updateHeight);
      resizeObserver?.disconnect();
    };
  }, []);

  const togglePanel = useCallback((panel) => {
    setActivePanel((prev) => (prev === panel ? null : panel));
    if (panel === "add") {
      const shouldExpand = panelPlacement === "side" && Boolean(selectedLocation) && !hasSubmitted;
      setShowFullAddForm(shouldExpand);
    }
  }, [selectedLocation, hasSubmitted, panelPlacement]);

  const openAddPanel = useCallback(() => {
    setActivePanel("add");
    setShowFullAddForm(true);
  }, []);

  const closePanel = useCallback(() => setActivePanel(null), []);

  return {
    activePanel,
    panelPlacement,
    showFullAddForm,
    setShowFullAddForm,
    titleCardHeight,
    titleCardBounds,
    titleCardRef,
    togglePanel,
    openAddPanel,
    closePanel,
  };
}

export default usePanelState;
