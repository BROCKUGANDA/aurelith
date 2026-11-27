"use client";

import {
  forwardRef,
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import { CloseGlyph, SearchGlyph } from "@/components/glyphs";
import { cn } from "@/lib/utils/cn";

export const CONTROL_BASE =
  "w-full rounded-md border bg-input text-ink placeholder:text-input-placeholder transition-colors duration-fast disabled:cursor-not-allowed disabled:bg-input-disabled disabled:text-ink-muted";

const CONTROL_BORDER =
  "border-line hover:border-line-strong focus:border-line-focus focus:outline-none focus-visible:outline-none";

export interface FieldShellProps {
  label?: string;
  hint?: string;
  error?: string;
  required?: boolean;
  htmlFor: string;
  children: ReactNode;
  className?: string | undefined;
}

/** Label + control + hint/error scaffold shared by every form control. */
export function FieldShell({
  label,
  hint,
  error,
  required = false,
  htmlFor,
  children,
  className,
}: FieldShellProps) {
  const messageId = `${htmlFor}-message`;
  const hasMessage = error !== undefined || hint !== undefined;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {label === undefined ? null : (
        <label htmlFor={htmlFor} className="text-label font-medium text-ink-secondary">
          {label}
          {required ? (
            <span aria-hidden="true" className="ml-1 text-danger">
              *
            </span>
          ) : null}
        </label>
      )}
      {children}
      {hasMessage ? (
        <p
          id={messageId}
          className={cn("text-caption", error === undefined ? "text-ink-muted" : "text-danger")}
          role={error === undefined ? undefined : "alert"}
        >
          {error ?? hint}
        </p>
      ) : null}
    </div>
  );
}

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  label?: string;
  hint?: string;
  error?: string;
  leadingIcon?: ReactNode;
  containerClassName?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    label,
    hint,
    error,
    leadingIcon,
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
  const inputId = id ?? generatedId;
  const showMessage = error !== undefined || hint !== undefined;

  return (
    <FieldShell
      {...(label === undefined ? {} : { label })}
      {...(hint === undefined ? {} : { hint })}
      {...(error === undefined ? {} : { error })}
      required={required}
      htmlFor={inputId}
      className={containerClassName}
    >
      <div className="relative">
        {leadingIcon === undefined ? null : (
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted">
            {leadingIcon}
          </span>
        )}
        <input
          {...rest}
          ref={ref}
          id={inputId}
          required={required}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={
            showMessage ? `${inputId}-message` : (ariaDescribedBy ?? undefined)
          }
          className={cn(
            CONTROL_BASE,
            CONTROL_BORDER,
            "h-10 px-3 text-body",
            leadingIcon !== undefined && "pl-9",
            error !== undefined && "border-danger focus:border-danger",
            className,
          )}
        />
      </div>
    </FieldShell>
  );
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  hint?: string;
  error?: string;
  containerClassName?: string;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  {
    label,
    hint,
    error,
    className,
    containerClassName,
    id,
    required = false,
    rows = 4,
    "aria-describedby": ariaDescribedBy,
    ...rest
  },
  ref,
) {
  const generatedId = useId();
  const textareaId = id ?? generatedId;
  const showMessage = error !== undefined || hint !== undefined;

  return (
    <FieldShell
      {...(label === undefined ? {} : { label })}
      {...(hint === undefined ? {} : { hint })}
      {...(error === undefined ? {} : { error })}
      required={required}
      htmlFor={textareaId}
      className={containerClassName}
    >
      <textarea
        {...rest}
        ref={ref}
        id={textareaId}
        rows={rows}
        required={required}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={
          showMessage ? `${textareaId}-message` : (ariaDescribedBy ?? undefined)
        }
        className={cn(
          CONTROL_BASE,
          CONTROL_BORDER,
          "min-h-24 resize-y px-3 py-2 text-body leading-relaxed",
          error !== undefined && "border-danger focus:border-danger",
          className,
        )}
      />
    </FieldShell>
  );
});

export interface SearchInputProps extends Omit<InputProps, "leadingIcon" | "type"> {
  onClear?: () => void;
  value?: string;
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { placeholder = "Search", onClear, value, className, ...rest },
  ref,
) {
  const hasValue = typeof value === "string" && value.length > 0;

  return (
    <div className="relative">
      <Input
        {...rest}
        ref={ref}
        {...(value === undefined ? {} : { value })}
        type="search"
        placeholder={placeholder}
        leadingIcon={<SearchGlyph size={16} />}
        className={cn("pr-9 [&::-webkit-search-cancel-button]:appearance-none", className)}
      />
      {hasValue && onClear !== undefined ? (
        <button
          type="button"
          onClick={onClear}
          aria-label="Clear search"
          className="absolute top-1/2 right-2 -translate-y-1/2 rounded-sm p-1 text-ink-muted transition-colors duration-fast hover:bg-surface-secondary hover:text-ink"
        >
          <CloseGlyph size={16} />
        </button>
      ) : null}
    </div>
  );
});
