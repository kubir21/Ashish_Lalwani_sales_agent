"use client";

import { useId, useState } from "react";

/** Multi-value picker: choose from the native dropdown or type your own and press Enter. */
export default function TagPicker({
  label,
  options,
  values,
  onChange,
  resolve,
}: {
  label: string;
  options: string[];
  values: string[];
  onChange: (next: string[]) => void;
  /** Maps typed text to an allowed option; null rejects it. Omit for free text. */
  resolve?: (raw: string) => string | null;
}) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const [rejected, setRejected] = useState("");

  function add(raw: string) {
    const typed = raw.replace(/,/g, " ").trim();
    setDraft("");
    const value = typed && resolve ? resolve(typed) : typed;
    setRejected(typed && !value ? typed : "");
    if (value && !values.some((v) => v.toLowerCase() === value.toLowerCase())) {
      onChange([...values, value]);
    }
  }

  return (
    <div className="outreach-field outreach-field--wide">
      <label htmlFor={id}>
        <span>{label} *</span>
      </label>
      {values.length > 0 && (
        <div className="outreach-tags">
          {values.map((v) => (
            <button
              key={v}
              type="button"
              className="outreach-tag"
              aria-label={`Remove ${v}`}
              onClick={() => onChange(values.filter((x) => x !== v))}
            >
              {v} ×
            </button>
          ))}
        </div>
      )}
      <input
        id={id}
        type="text"
        list={`${id}-options`}
        placeholder="Pick from list or type, then press Enter"
        value={draft}
        onChange={(e) => {
          const next = e.target.value;
          if (next.endsWith(",") || options.includes(next)) add(next);
          else setDraft(next);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add(draft);
          }
        }}
        onBlur={() => add(draft)}
      />
      <datalist id={`${id}-options`}>
        {options
          .filter((o) => !values.includes(o))
          .map((o) => (
            <option key={o} value={o} />
          ))}
      </datalist>
      {rejected && (
        <p className="outreach-error" role="alert">
          &quot;{rejected}&quot; is not an Apollo level. Pick one from the list.
        </p>
      )}
    </div>
  );
}
