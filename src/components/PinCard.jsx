import { X } from 'lucide-react';
import { useBottomSheet } from '../hooks/useBottomSheet';

/**
 * PinCard Component
 *
 * Floating panel displaying a selected pin with header, close controls, and
 * draggable bottom-sheet snap points on mobile.
 */
export function PinCard({
  pin,
  placement,
  onClose,
  reportButton,
  onPrevPin,
  onNextPin,
  navDisabled = false,
  titleCardBottom = 0,
  children,
  panelRef,
}) {
  const isSheet = placement === "bottom";
  const { sheetStyle, isDragging, dragZoneProps, handleToggleSnap } = useBottomSheet({
    enabled: isSheet && Boolean(pin),
    sheetKey: `pin-${pin?.id ?? ""}`,
    defaultSnap: "half",
    topInset: titleCardBottom,
    allowSwipeDismiss: true,
    onDismiss: onClose,
  });

  if (!pin) return null;

  const headerContent = (
    <div className="panel-top">
      <div className="panel-title">
        <div className="panel-icon">{pin.icon || "📍"}</div>
        <h3>{pin.nickname || "Unnamed pin"}</h3>
      </div>
      <div className="panel-actions">
        <button type="button" className="close-button" aria-label="Close" onClick={onClose}>
          <X size={24} />
        </button>
      </div>
    </div>
  );

  return (
    <div
      className={`floating-panel ${placement} pin-panel ${isSheet ? "is-sheet" : ""} ${
        isDragging ? "is-dragging" : ""
      }`}
      style={isSheet ? sheetStyle : undefined}
      ref={panelRef}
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
          {headerContent}
        </div>
      ) : (
        headerContent
      )}

      {children}

      {(onPrevPin || onNextPin) && (
        <div className="pin-nav-row">
          <button
            type="button"
            className="tiny-button subtle"
            onClick={onPrevPin}
            disabled={navDisabled}
          >
            Prev Pin
          </button>
          {reportButton}
          <button
            type="button"
            className="tiny-button"
            onClick={onNextPin}
            disabled={navDisabled}
          >
            Next Pin
          </button>
        </div>
      )}
    </div>
  );
}

export default PinCard;
