"use client";

import { forwardRef, useId, type SelectHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { CONTROL_BASE, FieldShell } from "./field";

export interface SelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> {
  label?: string;
  hint?: string;
  error?: string;
  options: readonly SelectOption[];
  containerClassName?: string;
}

/**
 * Native select. Deliberately not a custom listbox: platform select menus are
 * keyboard- and screen-reader-correct on every target including mobile.
 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  {
    label,
    hint,
    error,
    options,
    className,
    containerClassName,
    id,
    required = false,
    "aria-describedby": ariaDescribedBy,
    ...rest
  },
  ref,
) {
  const generatedId = useId();
  const selectId = id ?? generatedId;
  const showMessage = error !== undefined || hint !== undefined;

  return (
    <FieldShell
      {...(label === undefined ? {} : { label })}
      {...(hint === undefined ? {} : { hint })}
      {...(error === undefined ? {} : { error })}
      required={required}
      htmlFor={selectId}
      className={containerClassName}
    >
      <div className="relative">
        <select
          {...rest}
          ref={ref}
          id={selectId}
          required={required}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={showMessage ? `${selectId}-message` : (ariaDescribedBy ?? undefined)}
          className={cn(
            CONTROL_BASE,
            "border-line hover:border-line-strong focus:border-line-focus",
            "h-10 appearance-none py-0 pr-9 pl-3 text-body",
            error !== undefined && "border-danger focus:border-danger",
            className,
          )}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value} disabled={option.disabled ?? false}>
              {option.label}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-ink-muted"
        />
      </div>
    </FieldShell>
  );
});
