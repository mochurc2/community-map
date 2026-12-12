import { useEffect, useMemo } from "react";

const renderInlineMarkdown = (text) => {
  if (!text) return text;
  const parts = [];
  const regex = /(\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match;
  let idx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      parts.push(<strong key={`b-${idx++}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("*") && token.endsWith("*")) {
      parts.push(<em key={`i-${idx++}`}>{token.slice(1, -1)}</em>);
    } else {
      parts.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
};

const parseMarkdown = (markdown) => {
  const lines = (markdown || "").split(/\r?\n/);
  const elements = [];
  let listBuffer = [];
  let key = 0;

  const flushList = () => {
    if (listBuffer.length === 0) return;
    elements.push(
      <ul className="policy-list" key={`list-${key++}`}>
        {listBuffer.map((item, idx) => (
          <li key={idx}>{renderInlineMarkdown(item)}</li>
        ))}
      </ul>
    );
    listBuffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushList();
      continue;
    }

    if (trimmed.startsWith("# ")) {
      flushList();
      elements.push(
        <h2 className="policy-heading" key={`h2-${key++}`}>
          {trimmed.slice(2).trim()}
        </h2>
      );
      continue;
    }

    if (trimmed.startsWith("## ")) {
      flushList();
      elements.push(
        <h3 className="policy-subheading" key={`h3-${key++}`}>
          {trimmed.slice(3).trim()}
        </h3>
      );
      continue;
    }

    if (trimmed.startsWith("### ")) {
      flushList();
      elements.push(
        <h4 className="policy-subheading" key={`h4-${key++}`}>
          {trimmed.slice(4).trim()}
        </h4>
      );
      continue;
    }

    if (trimmed.startsWith("- ") || /^\d+\.\s+/.test(trimmed)) {
      const item = trimmed.replace(/^-+\s*/, "").replace(/^\d+\.\s*/, "");
      listBuffer.push(item);
      continue;
    }

    flushList();
    elements.push(
      <p className="policy-paragraph" key={`p-${key++}`}>
        {renderInlineMarkdown(trimmed)}
      </p>
    );
  }

  flushList();
  return elements;
};

function PolicyModal({ title, content, onClose }) {
  const parsedContent = useMemo(() => parseMarkdown(content), [content]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div className="policy-overlay" role="dialog" aria-modal="true" aria-label={`${title} content`}>
      <div className="policy-backdrop" onClick={onClose} />
      <div className="policy-card">
        <div className="modal-header">
          <h3>{title}</h3>
          <button type="button" className="close-button" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="modal-body policy-content">{parsedContent}</div>
        <div className="modal-footer">
          <button type="button" className="primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export default PolicyModal;
