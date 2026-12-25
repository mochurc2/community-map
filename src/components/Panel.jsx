import { forwardRef } from "react";
import { X, Info, Plus, Search, Pencil } from "lucide-react";
import { useBottomSheet } from "../hooks/useBottomSheet";

const PANEL_ICONS = {
  info: { icon: <Info />, label: "About this map" },
  add: { icon: <Plus />, label: "Add your pin" },
  filter: { icon: <Search />, label: "Search" },
  edit: { icon: <Pencil />, label: "Edit your pin" },
};

/**
 * Panel Component
 *
 * Reusable panel wrapper with header, title, close button, and optional
 * draggable snap-point bottom sheet behavior on mobile.
 */
function PanelBase(
  {
    activePanel,
    placement,
    showFullAddForm,
    titleCardHeight,
    titleCardBottom = 0,
    offsetTop = 0,
    draggable = false,
    defaultSnap = "half",
    allowSwipeDismiss = true,
    hideHeader = false,
    sheetKey = "",
    onClose,
    children,
  },
  ref
) {
  const panelTitle = PANEL_ICONS[activePanel];
  const isSheet = placement === "bottom" && draggable;

  const { sheetStyle, isDragging, dragZoneProps, handleToggleSnap } = useBottomSheet({
    enabled: isSheet,
    sheetKey: sheetKey || `${activePanel}-${showFullAddForm ? "full" : "compact"}`,
    defaultSnap,
    topInset: titleCardBottom || titleCardHeight + 9,
    allowSwipeDismiss,
    onDismiss: onClose,
  });

  const style = isSheet
    ? sheetStyle
    : placement === "bottom" && activePanel === "add" && showFullAddForm
      ? { top: `${Math.max(titleCardHeight + 18, 96)}px` }
      : offsetTop > 0
        ? { marginTop: `${offsetTop}px` }
        : undefined;

  const headerContent = (
    <div className="panel-top">
      <div className="panel-title">
        <div className="panel-icon">{panelTitle.icon}</div>
        <h3>{panelTitle.label}</h3>
      </div>
      <button type="button" className="close-button" aria-label="Close" onClick={onClose}>
        <X size={24} />
      </button>
    </div>
  );

  return (
    <div
      className={`floating-panel ${placement} ${
        !isSheet && activePanel === "add" && showFullAddForm ? "expanded" : ""
      } ${isSheet ? "is-sheet" : ""} ${isDragging ? "is-dragging" : ""}`}
      style={style}
      ref={ref}
    >
      {isSheet ? (
        <div className="sheet-header-zone" {...dragZoneProps}>
          <button
            type="button"
            className="sheet-drag-handle"
            aria-label="Resize panel"
            onClick={handleToggleSnap}
          >
            <span className="sheet-drag-pill" aria-hidden="true" />
          </button>
          {!hideHeader && headerContent}
        </div>
      ) : (
        !hideHeader && headerContent
      )}
      {children}
    </div>
  );
}

const Panel = forwardRef(PanelBase);

export { Panel };
export default Panel;
