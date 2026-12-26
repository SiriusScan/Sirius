import React, { useState } from "react";
import { Input } from "~/components/lib/ui/input";
import { cn } from "~/components/lib/utils";

interface EditorSectionProps {
  id?: string;
  icon?: React.ReactNode;
  title: string;
  description?: React.ReactNode;
  /** Controls shown on the right of the section header. */
  aside?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}

/** A titled card used for each part of the scan profile editor. */
export const EditorSection: React.FC<EditorSectionProps> = ({
  id,
  icon,
  title,
  description,
  aside,
  children,
  className,
  bodyClassName,
}) => (
  <section
    aria-labelledby={id ? `${id}-title` : undefined}
    className={cn(
      "rounded-lg border border-gray-700/70 bg-gray-900/40",
      className
    )}
  >
    <header
      className={cn(
        "flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 py-4",
        children && "border-b border-gray-700/60"
      )}
    >
      <div className="min-w-0">
        <h4
          id={id ? `${id}-title` : undefined}
          className="flex items-center gap-2 text-sm font-semibold text-white"
        >
          {icon}
          {title}
        </h4>
        {description && (
          <p className="mt-0.5 text-xs text-gray-400">{description}</p>
        )}
      </div>
      {aside && <div className="flex shrink-0 items-center gap-2">{aside}</div>}
    </header>
    {children && <div className={cn("p-5", bodyClassName)}>{children}</div>}
  </section>
);

/** A labelled on/off row with a description, used for boolean options. */
export const SwitchRow: React.FC<{
  id: string;
  label: string;
  description?: React.ReactNode;
  control: React.ReactNode;
  className?: string;
}> = ({ id, label, description, control, className }) => (
  <div
    className={cn(
      "flex items-start justify-between gap-4 rounded-md border border-gray-700/70 bg-gray-800/30 px-3 py-2.5",
      className
    )}
  >
    <label htmlFor={id} className="min-w-0 cursor-pointer">
      <span className="block text-sm text-white">{label}</span>
      {description && (
        <span className="mt-0.5 block text-xs text-gray-400">{description}</span>
      )}
    </label>
    <div className="pt-0.5">{control}</div>
  </div>
);

/**
 * Whole-number input limited to min..max. The limits apply when the field is
 * left, so a value can be typed digit by digit.
 */
export const NumberField: React.FC<{
  id: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  "aria-describedby"?: string;
}> = ({ id, value, min, max, onChange, ...rest }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const parsed = draft === null ? NaN : parseInt(draft, 10);
    setDraft(null);
    if (Number.isNaN(parsed)) return;
    const next = Math.max(min, Math.min(max, parsed));
    if (next !== value) onChange(next);
  };
  return (
    <Input
      id={id}
      type="number"
      min={min}
      max={max}
      value={draft ?? value}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
      }}
      aria-describedby={rest["aria-describedby"]}
      className="mt-1 border-gray-600 bg-gray-800/50 text-white"
    />
  );
};

export default EditorSection;
