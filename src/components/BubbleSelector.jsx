import { useState, useMemo, useEffect, useRef } from 'react';
import { Chip, ChipGroup } from './Chip';

const MAX_VISIBLE_BUBBLES = 6;

/**
 * BubbleSelector Component
 *
 * A multi-select or single-select component using chips/bubbles.
 * Supports custom input, show more/less toggle, prioritizing selected items,
 * and optional dynamic single-line collapsing (`singleLineWhenCollapsed`) that
 * displays as many options as fit on one row and folds overflow into `more...`.
 */
export function BubbleSelector({
  label,
  helper,
  options,
  multiple = false,
  value,
  onChange,
  allowCustom = false,
  onAddOption = () => {},
  prioritizeSelected = false,
  alwaysShowAll = false,
  footnote,
  showHiddenCount = false,
  singleLineWhenCollapsed = false,
  optionCounts = null,
}) {
  const [userShowAll, setUserShowAll] = useState(alwaysShowAll);
  const [customInput, setCustomInput] = useState("");
  const [singleLineCount, setSingleLineCount] = useState(null);
  const containerRef = useRef(null);
  const measureRowRef = useRef(null);

  const showAll = alwaysShowAll || userShowAll;

  const selectedValues = useMemo(() => {
    if (multiple) {
      return new Set(Array.isArray(value) ? value : []);
    }
    return value ? new Set([value]) : new Set();
  }, [multiple, value]);

  const orderedOptions = useMemo(() => {
    const base = Array.isArray(options) ? [...options] : [];
    if (!prioritizeSelected) return base;

    const indexMap = new Map(base.map((item, idx) => [item, idx]));
    return base.sort((a, b) => {
      const aSelected = selectedValues.has(a);
      const bSelected = selectedValues.has(b);
      if (aSelected === bSelected) {
        return (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0);
      }
      return aSelected ? -1 : 1;
    });
  }, [options, prioritizeSelected, selectedValues]);

  useEffect(() => {
    if (!singleLineWhenCollapsed || typeof window === "undefined") {
      return undefined;
    }

    let rafId = null;

    const measureFit = () => {
      const container = containerRef.current;
      const measureRow = measureRowRef.current;
      if (!container || !measureRow) return;

      const availableWidth = container.clientWidth - 1;
      if (availableWidth <= 0) return;

      const optionEls = measureRow.querySelectorAll("[data-measure-option]");
      const moreEl = measureRow.querySelector("[data-measure-more]");
      const moreWidth = moreEl ? moreEl.offsetWidth : 64;
      const gap = parseFloat(window.getComputedStyle(measureRow).columnGap) || 8;
      const totalOptions = optionEls.length;
      if (totalOptions === 0) return;

      let totalAllWidth = 0;
      const widths = [];
      for (let i = 0; i < totalOptions; i += 1) {
        const w = optionEls[i].offsetWidth;
        widths.push(w);
        totalAllWidth += w + (i > 0 ? gap : 0);
      }

      if (totalAllWidth <= availableWidth) {
        setSingleLineCount((prev) => (prev === totalOptions ? prev : totalOptions));
        return;
      }

      let used = 0;
      let fitCount = 0;
      for (let i = 0; i < totalOptions; i += 1) {
        const nextUsed = used + (i > 0 ? gap : 0) + widths[i];
        if (nextUsed + gap + moreWidth <= availableWidth) {
          used = nextUsed;
          fitCount = i + 1;
        } else {
          break;
        }
      }

      const nextCount = Math.max(1, fitCount);
      setSingleLineCount((prev) => (prev === nextCount ? prev : nextCount));
    };

    const scheduleMeasure = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        measureFit();
      });
    };

    scheduleMeasure();

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleMeasure) : null;
    if (ro && containerRef.current) ro.observe(containerRef.current);
    window.addEventListener("resize", scheduleMeasure);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener("resize", scheduleMeasure);
    };
  }, [orderedOptions, singleLineWhenCollapsed, optionCounts]);

  const getOptionCount = (option) =>
    optionCounts instanceof Map && optionCounts.has(option) ? optionCounts.get(option) : null;

  const displayOptions = useMemo(() => {
    if (showAll) return orderedOptions;
    if (singleLineWhenCollapsed) {
      if (singleLineCount === null || singleLineCount >= orderedOptions.length) {
        return orderedOptions;
      }
      const visible = orderedOptions.slice(0, singleLineCount);
      const visibleSet = new Set(visible);
      return orderedOptions.filter((opt) => visibleSet.has(opt) || selectedValues.has(opt));
    }
    return orderedOptions.slice(0, MAX_VISIBLE_BUBBLES);
  }, [orderedOptions, selectedValues, showAll, singleLineCount, singleLineWhenCollapsed]);

  const collapsedHiddenCount = useMemo(() => {
    if (showAll) return 0;
    return Math.max(orderedOptions.length - displayOptions.length, 0);
  }, [displayOptions.length, orderedOptions.length, showAll]);

  const canToggleMore = useMemo(() => {
    if (alwaysShowAll) return false;
    if (singleLineWhenCollapsed) {
      return singleLineCount !== null && singleLineCount < orderedOptions.length;
    }
    return orderedOptions.length > MAX_VISIBLE_BUBBLES;
  }, [alwaysShowAll, orderedOptions.length, singleLineCount, singleLineWhenCollapsed]);

  const toggleOption = (option) => {
    if (multiple) {
      if (value.includes(option)) {
        onChange(value.filter((v) => v !== option));
      } else {
        onChange([...value, option]);
      }
    } else {
      onChange(value === option ? "" : option);
    }
  };

  const handleAddCustom = (e) => {
    e?.preventDefault?.();
    const normalized = customInput.trim();
    if (!normalized) return;
    if (multiple) {
      onChange(value.includes(normalized) ? value : [...value, normalized]);
    } else {
      onChange(normalized);
    }
    if (!options.includes(normalized)) {
      onAddOption(normalized);
    }
    setCustomInput("");
  };

  return (
    <div
      className={`label${singleLineWhenCollapsed ? " bubble-selector-field" : ""}`}
      ref={containerRef}
    >
      <div className="label-heading">
        <span>{label}</span>
      </div>
      {helper && <p className="helper-text label-helper">{helper}</p>}

      {singleLineWhenCollapsed && (
        <div className="bubble-measure-row" ref={measureRowRef} aria-hidden="true">
          {orderedOptions.map((option) => {
            const count = getOptionCount(option);
            return (
              <span key={option} className="bubble" data-measure-option>
                <span>{option}</span>
                {count !== null && (
                  <span className={`bubble-count${count === 0 ? " is-zero" : ""}`}>{count}</span>
                )}
              </span>
            );
          })}
          <span className="bubble ghost" data-measure-more>
            more...
          </span>
        </div>
      )}

      <ChipGroup layout="grid">
        {displayOptions.map((option) => {
          const isSelected = multiple
            ? value.includes(option)
            : value === option;
          const count = getOptionCount(option);
          return (
            <Chip
              key={option}
              selected={isSelected}
              onClick={() => toggleOption(option)}
            >
              <span>{option}</span>
              {count !== null && (
                <span className={`bubble-count${count === 0 ? " is-zero" : ""}`}>{count}</span>
              )}
            </Chip>
          );
        })}
        {canToggleMore && (showAll || collapsedHiddenCount > 0) && (
          <Chip
            variant="ghost"
            onClick={() => setUserShowAll((v) => !v)}
          >
            {showAll
              ? "Show less"
              : showHiddenCount && collapsedHiddenCount > 0
                ? `+ ${collapsedHiddenCount} more`
                : "more..."}
          </Chip>
        )}
      </ChipGroup>
      {allowCustom && (
        <div className="custom-row">
          <input
            type="text"
            className="input"
            placeholder="Add interest"
            value={customInput}
            onChange={(e) => setCustomInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleAddCustom(e);
              }
            }}
          />
          <Chip className="add" aria-label="Add custom interest" onClick={handleAddCustom}>
            +
          </Chip>
        </div>
      )}
      {footnote && <p className="subtle-footnote">{footnote}</p>}
    </div>
  );
}

export default BubbleSelector;
