import { Info, Plus, Search, Scissors } from 'lucide-react';
import { forwardRef } from 'react';
import SettingsMenu from './SettingsMenu';

/**
 * TitleCard Component
 *
 * The header card with app title, panel toggle buttons, and settings menu.
 *
 * @param {Object} props
 * @param {string} props.activePanel - Currently active panel ('info', 'add', 'filter', or null)
 * @param {Function} props.onTogglePanel - Callback to toggle panel (receives panel name)
 * @param {string} props.projectionMode - Current map projection ('mercator' or 'globe')
 * @param {Function} props.onToggleProjection - Callback to toggle map projection
 * @param {React.Ref} ref - Forwarded ref to the title card element
 */
export const TitleCard = forwardRef(function TitleCard(
  {
    activePanel,
    onTogglePanel,
    projectionMode = "mercator",
    onToggleProjection = () => {},
    gpsEnabled = false,
    onToggleGps = () => {},
  },
  ref
) {
  return (
    <div className="title-card" ref={ref}>
      <div className="title-row">
        <Scissors className="title-icon" aria-hidden />
        <div className="title-text">
          <h1>The Hair Fetish Map</h1>
        </div>
      </div>

      <div className="title-actions">
        <button
          type="button"
          className={`icon-pill ${activePanel === "info" ? "active" : ""}`}
          aria-pressed={activePanel === "info"}
          onClick={() => onTogglePanel("info")}
        >
          <Info size={18} />
          <span>Info</span>
        </button>
        <button
          type="button"
          className={`icon-pill ${activePanel === "add" ? "active" : ""}`}
          aria-pressed={activePanel === "add"}
          onClick={() => onTogglePanel("add")}
        >
          <Plus size={18} />
          <span>Add</span>
        </button>
        <button
          type="button"
          className={`icon-pill ${activePanel === "filter" ? "active" : ""}`}
          aria-pressed={activePanel === "filter"}
          onClick={() => onTogglePanel("filter")}
        >
          <Search size={18} />
          <span>Search</span>
        </button>
        <SettingsMenu
          projectionMode={projectionMode}
          onToggleProjection={onToggleProjection}
          gpsEnabled={gpsEnabled}
          onToggleGps={onToggleGps}
        />
      </div>
    </div>
  );
});

export default TitleCard;
