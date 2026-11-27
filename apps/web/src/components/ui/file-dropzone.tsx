"use client";

import { useId, useRef, useState, type DragEvent } from "react";
import { UploadGlyph } from "@/components/glyphs";
import { AurelithError } from "@/lib/domain/errors";
import { MAX_DOCUMENT_BYTES, SUPPORTED_DOCUMENT_MIME_TYPES } from "@/lib/domain/schemas";
import { cn } from "@/lib/utils/cn";
import { formatBytes } from "@/lib/utils/date";
import { Button } from "./button";

export interface FileDropzoneProps {
  onFiles: (files: File[]) => void;
  onReject?: (error: AurelithError) => void;
  accept?: readonly string[];
  maxBytes?: number;
  multiple?: boolean;
  disabled?: boolean;
  hint?: string;
  className?: string;
}

interface Rejection {
  readonly file: string;
  readonly code: "DOCUMENT_INVALID" | "DOCUMENT_TOO_LARGE";
  readonly reason: string;
}

function validate(files: File[], accept: readonly string[], maxBytes: number): {
  accepted: File[];
  rejected: Rejection[];
} {
  const accepted: File[] = [];
  const rejected: Rejection[] = [];

  for (const file of files) {
    const mimeAllowed = accept.length === 0 || accept.includes(file.type);
    if (!mimeAllowed) {
      rejected.push({
        file: file.name,
        code: "DOCUMENT_INVALID",
        reason: `${file.type === "" ? "Unknown type" : file.type} is not accepted`,
      });
      continue;
    }
    if (file.size > maxBytes) {
      rejected.push({
        file: file.name,
        code: "DOCUMENT_TOO_LARGE",
        reason: `${formatBytes(file.size)} exceeds the ${formatBytes(maxBytes)} limit`,
      });
      continue;
    }
    accepted.push(file);
  }

  return { accepted, rejected };
}

/**
 * Keyboard-operable dropzone: the visible control is a button, so Enter/Space
 * open the file picker exactly like a pointer click.
 */
export function FileDropzone({
  onFiles,
  onReject,
  accept = SUPPORTED_DOCUMENT_MIME_TYPES,
  maxBytes = MAX_DOCUMENT_BYTES,
  multiple = true,
  disabled = false,
  hint,
  className,
}: FileDropzoneProps) {
  const [dragging, setDragging] = useState(false);
  const [rejections, setRejections] = useState<Rejection[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const describedById = useId();

  const handleFiles = (list: FileList | null) => {
    if (list === null || list.length === 0) return;
    const { accepted, rejected } = validate(Array.from(list), accept, maxBytes);

    setRejections(rejected);

    const firstRejection = rejected[0];
    if (firstRejection !== undefined && onReject !== undefined) {
      onReject(
        new AurelithError(firstRejection.code, {
          context: { file: firstRejection.file, reason: firstRejection.reason },
        }),
      );
    }

    if (accepted.length > 0) onFiles(accepted);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    handleFiles(event.dataTransfer.files);
  };

  const acceptAttribute = accept.length === 0 ? undefined : accept.join(",");

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        data-dragging={dragging ? "true" : "false"}
        className={cn(
          "flex flex-col items-center gap-2 rounded-md border border-dashed p-6 text-center transition-colors duration-standard",
          dragging
            ? "border-line-focus bg-accent-selected"
            : "border-line-strong bg-surface-secondary/40",
          disabled && "opacity-60",
        )}
      >
        <span
          aria-hidden="true"
          className="flex size-10 items-center justify-center rounded-full border border-line bg-surface-elevated text-ink-muted"
        >
          <UploadGlyph size={16} />
        </span>
        <p className="text-body text-ink">Drop files here</p>
        <p id={describedById} className="max-w-sm text-caption text-ink-muted">
          {hint ??
            `Accepted: ${accept.length === 0 ? "any file type" : accept.map((type) => type.split("/")[1]).join(", ")}. Maximum ${formatBytes(maxBytes)} per file.`}
        </p>
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
          leadingIcon={<UploadGlyph size={16} />}
          aria-describedby={describedById}
        >
          Browse files
        </Button>
        <input
          ref={inputRef}
          type="file"
          className="sr-only"
          tabIndex={-1}
          accept={acceptAttribute}
          multiple={multiple}
          disabled={disabled}
          onChange={(event) => {
            handleFiles(event.currentTarget.files);
            event.currentTarget.value = "";
          }}
        />
      </div>

      {rejections.length === 0 ? null : (
        <ul className="flex flex-col gap-1" aria-label="Rejected files">
          {rejections.map((rejection) => (
            <li key={`${rejection.file}-${rejection.reason}`} className="text-caption text-danger">
              {rejection.file}: {rejection.reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
