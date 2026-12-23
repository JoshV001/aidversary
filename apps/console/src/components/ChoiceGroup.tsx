import type { ReactNode } from "react";

type Choice<T extends string> = {
  value: T;
  label: ReactNode;
  disabled?: boolean;
  title?: string;
};

type ChoiceGroupProps<T extends string> = {
  label: string;
  value: T;
  options: Array<Choice<T>>;
  onChange: (value: T) => void;
  /** `segmented` = compact radio strip; `tiles` = wrap provider/model chips */
  variant?: "segmented" | "tiles";
  className?: string;
  hint?: string;
};

/** Accessible button-group / segmented control used by the mission form. */
export function ChoiceGroup<T extends string>({
  label,
  value,
  options,
  onChange,
  variant = "segmented",
  className = "",
  hint,
}: ChoiceGroupProps<T>) {
  const legendId = `choice-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const groupClass =
    variant === "segmented"
      ? `segmented choice-segmented ${className}`.trim()
      : `choice-tiles ${className}`.trim();
  return (
    <div className="choice-field">
      <span className="choice-label" id={legendId}>
        {label}
      </span>
      <div className={groupClass} role="radiogroup" aria-labelledby={legendId}>
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={option.disabled}
              title={option.title}
              aria-description={option.title}
              data-tooltip={option.title}
              className={active ? "is-active" : ""}
              onClick={() => onChange(option.value)}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      {hint ? <p className="hint">{hint}</p> : null}
    </div>
  );
}
