import { useEffect, useRef, useState } from "react";
import { Globe2, LocateFixed, Map, Moon, Settings, Sun } from "lucide-react";
import { useTheme } from "../context";

/**
 * SettingsMenu Component
 *
 * Popover settings button (modeled on the mod console SettingsMenu) containing
 * Night mode, Flat/Globe view, and Device location (GPS) toggles.
 */
export function SettingsMenu({
  projectionMode = "mercator",
  onToggleProjection = () => {},
  gpsEnabled = false,
  onToggleGps = () => {},
}) {
  const { isDark, toggleTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    const handlePointerDown = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const isGlobe = projectionMode === "globe";

  return (
    <div className="settings-wrap" ref={containerRef}>
      <button
        type="button"
        className={`icon-pill icon-only settings-toggle ${open ? "active" : ""}`}
        aria-label="Map settings"
        aria-expanded={open}
        aria-haspopup="menu"
        title="Settings"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Settings size={18} strokeWidth={1.8} />
      </button>

      {open && (
        <div className="settings-menu" role="menu" aria-label="Map settings">
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={isDark}
            className="settings-item"
            onClick={toggleTheme}
          >
            <span className="settings-item-left">
              {isDark ? <Moon size={16} /> : <Sun size={16} />}
              <span className="settings-item-label">Night mode</span>
            </span>
            <span
              className={`settings-switch ${isDark ? "is-on" : ""}`}
              aria-hidden="true"
            >
              <span className="settings-switch-thumb" />
            </span>
          </button>

          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={isGlobe}
            className="settings-item"
            onClick={onToggleProjection}
          >
            <span className="settings-item-left">
              {isGlobe ? <Globe2 size={16} /> : <Map size={16} />}
              <span className="settings-item-text">
                <span className="settings-item-label">Globe view</span>
                <span className="settings-item-sub">
                  {isGlobe ? "3D globe" : "Flat map"}
                </span>
              </span>
            </span>
            <span
              className={`settings-switch ${isGlobe ? "is-on" : ""}`}
              aria-hidden="true"
            >
              <span className="settings-switch-thumb" />
            </span>
          </button>

          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={gpsEnabled}
            className="settings-item"
            onClick={onToggleGps}
          >
            <span className="settings-item-left">
              <LocateFixed size={16} />
              <span className="settings-item-text">
                <span className="settings-item-label">Device location</span>
                <span className="settings-item-sub">
                  {gpsEnabled ? "GPS on" : "GPS off"}
                </span>
              </span>
            </span>
            <span
              className={`settings-switch ${gpsEnabled ? "is-on" : ""}`}
              aria-hidden="true"
            >
              <span className="settings-switch-thumb" />
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

export default SettingsMenu;
