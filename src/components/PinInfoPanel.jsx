import { useEffect, useRef, useState } from 'react';
import { Chip, ChipGroup } from './Chip';
import { buildContactLink, getGenderList } from './pinUtils';

/**
 * Helper to copy text to the clipboard with a legacy fallback.
 */
async function copyText(text) {
  if (!text) return false;
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'absolute';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Helper to format a list of strings into a readable sentence (e.g. "A, B, and C")
 */
function formatSeekingList(list) {
  if (!list || list.length === 0) return "";
  if (list.length === 1) return list[0];
  if (list.length === 2) return `${list[0]} and ${list[1]}`;
  return `${list.slice(0, -1).join(", ")}, and ${list[list.length - 1]}`;
}

/**
 * PinInfoPanel Component
 *
 * Displays detailed information for a selected pin including age, gender,
 * location, interests, note, and contact methods.
 *
 * @param {Object} props
 * @param {Object} props.pin - The selected pin object
 * @param {Function} props.isInterestApproved - Callback to check if interest tag is approved
 * @param {Function} [props.getApprovedInterestLabel] - Optional callback returning canonical approved label
 * @param {boolean} [props.showAllInterests=false] - When true, bypass interest approval filter
 */
export function PinInfoPanel({
  pin,
  isInterestApproved,
  getApprovedInterestLabel,
  showAllInterests = false,
}) {
  const [copiedKey, setCopiedKey] = useState(null);
  const copyTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  if (!pin) return null;

  const handleCopy = async (key, text) => {
    const ok = await copyText(text);
    if (!ok) return;
    setCopiedKey(key);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedKey((current) => (current === key ? null : current));
    }, 2000);
  };

  const selectedSeeking = Array.isArray(pin.seeking) ? pin.seeking : [];
  const rawInterests = Array.isArray(pin.interest_tags) ? pin.interest_tags : [];

  const selectedInterestTags = (() => {
    const seen = new Set();
    const result = [];
    rawInterests.forEach((rawTag) => {
      const trimmed = rawTag?.toString?.().trim();
      if (!trimmed) return;
      if (!showAllInterests) {
        const approved = isInterestApproved ? isInterestApproved(trimmed) : false;
        if (!approved) return;
      }
      const canonical =
        !showAllInterests && getApprovedInterestLabel
          ? getApprovedInterestLabel(trimmed) || trimmed
          : trimmed;
      const key = canonical.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      result.push(canonical);
    });
    return result;
  })();

  const pinContactLinks = Object.entries(pin.contact_methods || {})
    .filter(([channel]) => !channel.startsWith("__"))
    .map(([channel, value]) => ({
      channel,
      rawValue: value?.toString?.().trim() || "",
      link: buildContactLink(channel, value),
    }))
    .filter((entry) => Boolean(entry.link));

  const selectedGenderList = getGenderList(pin.genders, pin.gender_identity);
  const pinLocationText = [pin.city, pin.state_province, pin.country || pin.country_code]
    .filter(Boolean)
    .join(", ");

  const genderAgeParts = [];
  if (selectedGenderList.length > 0) genderAgeParts.push(selectedGenderList.join(", "));
  if (pin.age) genderAgeParts.push(`Age ${pin.age}`);
  const genderAgeText = genderAgeParts.length > 0 ? genderAgeParts.join(", ") : "Age & gender not shared";
  const locationText = pinLocationText || "Location not shared";
  const subtitleText = `${genderAgeText} • ${locationText}`;

  return (
    <div className="panel-body pin-panel-body">
      <div className="pin-subtitle-group">
        <p className="pin-subtitle-line">{subtitleText}</p>
        {selectedSeeking.length > 0 && (
          <p className="pin-subtitle-line">
            Interested in {formatSeekingList(selectedSeeking)}
          </p>
        )}
      </div>

      {(pin.note || selectedInterestTags.length > 0) && (
        <div className="pin-section">
          {pin.note && (
            <p className="pin-note">
              <span className="pin-inline-label">About: </span>
              {pin.note}
            </p>
          )}
          {selectedInterestTags.length > 0 && (
            <p className="pin-interests-list">
              <span className="pin-inline-label">Interests: </span>
              {selectedInterestTags.join(", ")}
            </p>
          )}
        </div>
      )}

      {pinContactLinks.length > 0 && (
        <div className="pin-section pin-contact-section">
          <ChipGroup>
            {pinContactLinks.map(({ channel, rawValue, link }) => {
              const { label, href, displayText } = link;
              if (href) {
                return (
                  <Chip
                    key={`${channel}-${href}`}
                    href={href}
                    variant="default"
                    className="link-bubble"
                  >
                    {displayText || label}
                  </Chip>
                );
              }
              const copyKey = `${channel}-${rawValue}`;
              const isDiscord = channel.toLowerCase() === "discord";
              if (isDiscord && rawValue) {
                const isCopied = copiedKey === copyKey;
                return (
                  <Chip
                    key={copyKey}
                    variant="default"
                    className="link-bubble"
                    onClick={() => handleCopy(copyKey, rawValue)}
                    title={isCopied ? "Copied!" : "Click to copy username"}
                  >
                    {isCopied ? "Copied" : displayText || label}
                  </Chip>
                );
              }
              return (
                <Chip
                  key={`${label}-${displayText}`}
                  variant="static"
                >
                  {displayText || label}
                </Chip>
              );
            })}
          </ChipGroup>
        </div>
      )}
    </div>
  );
}

export default PinInfoPanel;
