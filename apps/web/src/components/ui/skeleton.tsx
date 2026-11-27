import { cn } from "@/lib/utils/cn";

export interface SkeletonProps {
  className?: string;
  /** Accessible label; omit for purely decorative skeletons inside labelled regions. */
  label?: string;
}

/** Shimmer placeholder. Animation is disabled under reduced-motion by the token layer. */
export function Skeleton({ className, label }: SkeletonProps) {
  return (
    <div
      aria-hidden={label === undefined ? true : undefined}
      aria-label={label}
      role={label === undefined ? undefined : "status"}
      className={cn(
        "relative overflow-hidden rounded-sm bg-[var(--color-skeleton-base)]",
        "before:absolute before:inset-0 before:-translate-x-full before:animate-shimmer before:bg-gradient-to-r before:from-transparent before:via-[var(--color-skeleton-highlight)] before:to-transparent",
        className,
      )}
    />
  );
}

export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-2", className)} aria-hidden="true">
      {Array.from({ length: lines }, (_, index) => (
        <Skeleton
          key={index}
          className={cn("h-3", index === lines - 1 ? "w-2/3" : "w-full")}
        />
      ))}
    </div>
  );
}
