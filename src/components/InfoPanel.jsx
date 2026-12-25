import { useState } from 'react';
import { useFeedbackContext } from '../context/FeedbackContext';

/**
 * InfoPanel Component
 *
 * Information panel with welcome message, house rules, and policies.
 *
 * @param {Object} props
 * @param {boolean} props.loadingPins - Whether pins are currently loading
 * @param {number} props.approvedPinsCount - Count of approved pins on map
 * @param {string} props.pendingPinsLabel - Label for pending pins status
 * @param {string} props.pinsError - Error message if pins failed to load
 * @param {Function} props.onOpenPolicy - Callback to open policy modal (receives 'tos' or 'privacy')
 * @param {Function} props.onBrowseLatestPin - Callback to jump to the newest approved pin
 * @param {boolean} props.canBrowsePins - Whether there is at least one pin to browse
 */
export function InfoPanel({
  loadingPins,
  approvedPinsCount,
  pendingPinsLabel,
  pinsError,
  onOpenPolicy,
  onBrowseLatestPin,
  canBrowsePins = false,
  isRememberedDevice = false,
  onForgetDevice = null,
}) {
  const { openFeedback } = useFeedbackContext();
  const [forgettingDevice, setForgettingDevice] = useState(false);

  const handleForgetDevice = async () => {
    if (!onForgetDevice || forgettingDevice) return;
    setForgettingDevice(true);
    try {
      await onForgetDevice();
    } finally {
      setForgettingDevice(false);
    }
  };
  return (
    <div className="panel-body info-panel-body">
      <div className="panel-section">
        <div className="title-meta">
          <span className="pill">
            {loadingPins ? "Loading pins..." : `${approvedPinsCount} Pins on the map!`}
          </span>
          <span className="pill">{pendingPinsLabel}</span>
          {pinsError && <span className="pill error">Error loading pins</span>}
        </div>
        <div className="panel-stack info-panel-stack">
          <div className="panel-subsection">
            <span className="eyebrow">Welcome!</span>
            <p className="panel-copy">
              This community map lets people share a quick intro and the area they call home. Pins
              are lightly randomized for privacy, and moderators approve submissions so browsing
              stays safe and friendly.
            </p>
          </div>
          <div className="panel-subsection">
            <span className="eyebrow">Create your pin</span>
            <p className="panel-copy">
              Tap the map, choose an emoji, and share a short intro. Your pin will stay hidden until
              a moderator approves your submission.
            </p>
          </div>
          <div className="panel-subsection">
            <span className="eyebrow">Browse others</span>
            <p className="panel-copy">
              Select pins on the map to read their notes and see their interests and contact options.
            </p>
            <div className="panel-button-row">
              <button
                type="button"
                className="tiny-button"
                onClick={onBrowseLatestPin}
                disabled={!canBrowsePins}
              >
                Browse Pins
              </button>
            </div>
          </div>
          <div className="panel-subsection">
            <span className="eyebrow">Search and filter</span>
            <p className="panel-copy">
              Use the Search tool to find places, interests, or pins, or open Filters to narrow who
              you see. Switch to list view anytime to browse and sort by newest or distance.
            </p>
          </div>
          <div className="panel-subsection">
            <span className="eyebrow">House rules</span>
            <ul className="panel-copy list">
              <li>You must be 18 or older to use this map.</li>
              <li>Share truthful information only about yourself and stay respectful.</li>
              <li>
                Protect your privacy - only share what you are comfortable with and be mindful of the
                randomized pin placement.
              </li>
              <li>Do not use this site for stalking, harassment, or other harm.</li>
              <li>No explicit sexual content and no advertising or soliciting paid sexual services.</li>
              <li>
                By browsing or posting, you agree to these guidelines and take responsibility for your
                own safety.
              </li>
            </ul>
          </div>
          <div className="panel-subsection">
            <span className="eyebrow">Policies</span>
            <p className="panel-copy">
              Review the Terms of Service and Privacy Policy before using the site.
            </p>
            <div className="panel-button-row">
              <button type="button" className="tiny-button" onClick={() => onOpenPolicy("tos")}>
                View Terms of Service
              </button>
              <button type="button" className="tiny-button" onClick={() => onOpenPolicy("privacy")}>
                View Privacy Policy
              </button>
            </div>
          </div>
          {isRememberedDevice && onForgetDevice && (
            <div className="panel-subsection">
              <span className="eyebrow">This device</span>
              <p className="panel-copy">
                This device is remembered for 30 days to skip the entry screen. If you are on a
                shared device, clear this before leaving.
              </p>
              <div className="panel-button-row">
                <button
                  type="button"
                  className="tiny-button"
                  onClick={handleForgetDevice}
                  disabled={forgettingDevice}
                >
                  {forgettingDevice ? "Clearing..." : "Forget this device"}
                </button>
              </div>
            </div>
          )}
          <div className="panel-subsection">
            <span className="eyebrow">Need to share feedback?</span>
            <p className="panel-copy">Send a quick note to the moderators.</p>
            <div className="panel-button-row">
              <button
                type="button"
                className="tiny-button"
                onClick={() => openFeedback("site_feedback")}
              >
                Give site feedback
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default InfoPanel;
