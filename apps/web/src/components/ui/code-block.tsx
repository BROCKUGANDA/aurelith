"use client";

import { useState } from "react";
import { Copy } from "lucide-react";
import { CheckGlyph } from "@/components/glyphs";
import { cn } from "@/lib/utils/cn";
import { IconButton } from "./icon-button";

export interface CodeBlockProps {
  code: string;
  language?: string;
  filename?: string;
  showLineNumbers?: boolean;
  className?: string;
  maxHeightClassName?: string;
}

/**
 * Monospace block with copy-to-clipboard. No syntax highlighting is applied:
 * claiming highlighting without a tokenizer would be cosmetic fiction.
 */
export function CodeBlock({
  code,
  language,
  filename,
  showLineNumbers = false,
  className,
  maxHeightClassName = "max-h-96",
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const lines = code.replace(/\n$/, "").split("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard permission denied: leave the state unchanged rather than
      // showing a success the user did not get.
      setCopied(false);
    }
  };

  return (
    <figure
      className={cn(
        "overflow-hidden rounded-md border border-line bg-[var(--color-code-background)]",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-line-subtle px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          {filename === undefined ? null : (
            <span className="truncate font-mono text-caption text-[var(--color-code-foreground)] opacity-80">
              {filename}
            </span>
          )}
          {language === undefined ? null : (
            <span className="rounded-xs border border-line px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-ink-muted">
              {language}
            </span>
          )}
        </div>
        <IconButton
          label={copied ? "Copied" : "Copy code"}
          size="sm"
          icon={
            copied ? (
              <CheckGlyph size={16} className="text-[var(--color-state-success)]" />
            ) : (
              <Copy aria-hidden="true" />
            )
          }
          onClick={() => {
            void copy();
          }}
        />
      </div>
      <pre
        className={cn(
          "overflow-auto px-3 py-3 font-mono text-caption leading-relaxed text-[var(--color-code-foreground)]",
          maxHeightClassName,
        )}
      >
        <code>
          {showLineNumbers
            ? lines.map((line, index) => (
                <span key={index} className="grid grid-cols-[2.5rem_1fr]">
                  <span aria-hidden="true" className="select-none pr-3 text-right text-ink-muted/60">
                    {index + 1}
                  </span>
                  <span>{line === "" ? " " : line}</span>
                </span>
              ))
            : code}
        </code>
      </pre>
    </figure>
  );
}
