"use client";

import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";
import { Minus } from "lucide-react";
import { CheckGlyph } from "@/components/glyphs";
import { cn } from "@/lib/utils/cn";

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label: ReactNode;
  description?: string;
  indeterminate?: boolean;
}

/** Real checkbox input, visually restyled; keyboard and form semantics intact. */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, description, indeterminate = false, className, id, disabled = false, ...rest },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? generatedId;

  return (
    <div className={cn("flex items-start gap-2.5", disabled && "opacity-60", className)}>
      <span className="relative mt-0.5 inline-flex size-4 shrink-0 items-center justify-center">
        <input
          {...rest}
          ref={(node) => {
            if (typeof ref === "function") ref(node);
            else if (ref !== null) ref.current = node;
            if (node !== null) node.indeterminate = indeterminate;
          }}
          id={inputId}
          type="checkbox"
          disabled={disabled}
          className="peer size-4 cursor-pointer appearance-none rounded-xs border border-line-strong bg-input transition-colors duration-fast checked:border-accent checked:bg-accent indeterminate:border-accent indeterminate:bg-accent disabled:cursor-not-allowed"
        />
        {indeterminate ? (
          <Minus aria-hidden="true" className="pointer-events-none absolute size-3 text-accent-fg" />
        ) : (
          <CheckGlyph
            size={12}
            className="pointer-events-none absolute text-accent-fg opacity-0 peer-checked:opacity-100"
          />
        )}
      </span>
      <span className="flex flex-col gap-0.5">
        <label htmlFor={inputId} className="cursor-pointer text-body text-ink">
          {label}
        </label>
        {description === undefined ? null : (
          <span className="text-caption text-ink-muted">{description}</span>
        )}
      </span>
    </div>
  );
});

export interface RadioProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  label: ReactNode;
  description?: string;
}

export const Radio = forwardRef<HTMLInputElement, RadioProps>(function Radio(
  { label, description, className, id, disabled = false, ...rest },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? generatedId;

  return (
    <div className={cn("flex items-start gap-2.5", disabled && "opacity-60", className)}>
      <span className="relative mt-0.5 inline-flex size-4 shrink-0 items-center justify-center">
        <input
          {...rest}
          ref={ref}
          id={inputId}
          type="radio"
          disabled={disabled}
          className="size-4 cursor-pointer appearance-none rounded-full border border-line-strong bg-input transition-colors duration-fast checked:border-[5px] checked:border-accent disabled:cursor-not-allowed"
        />
      </span>
      <span className="flex flex-col gap-0.5">
        <label htmlFor={inputId} className="cursor-pointer text-body text-ink">
          {label}
        </label>
        {description === undefined ? null : (
          <span className="text-caption text-ink-muted">{description}</span>
        )}
      </span>
    </div>
  );
});

export interface ToggleProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
}

/** Switch. Uses role="switch" so screen readers announce on/off state. */
export function Toggle({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  id,
  className,
}: ToggleProps) {
  const generatedId = useId();
  const toggleId = id ?? generatedId;
  const descriptionId = `${toggleId}-description`;

  return (
    <div className={cn("flex items-start justify-between gap-4", disabled && "opacity-60", className)}>
      <span className="flex flex-col gap-0.5">
        <label htmlFor={toggleId} className="text-body text-ink">
          {label}
        </label>
        {description === undefined ? null : (
          <span id={descriptionId} className="text-caption text-ink-muted">
            {description}
          </span>
        )}
      </span>
      <button
        id={toggleId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={description === undefined ? undefined : descriptionId}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
        className={cn(
          "relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-fast disabled:cursor-not-allowed",
          checked ? "border-accent bg-accent" : "border-line-strong bg-surface-secondary",
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute size-3.5 rounded-full bg-ink-inverse transition-transform duration-fast ease-standard",
            checked ? "translate-x-[18px] bg-accent-fg" : "translate-x-[3px]",
          )}
        />
      </button>
    </div>
  );
}
