import type { ElementType, ReactNode } from "react";
import { cn } from "@/lib/utils/cn";

export type CardVariant = "default" | "elevated" | "interactive" | "gradient";

const VARIANT_CLASSES: Readonly<Record<CardVariant, string>> = {
  default: "border-line bg-surface-elevated",
  elevated: "border-line-subtle bg-surface-elevated shadow-md",
  interactive:
    "border-line bg-surface-elevated transition-colors duration-fast hover:border-line-strong hover:bg-surface-secondary focus-within:border-line-focus",
  gradient: "border-transparent bg-surface-elevated",
};

export interface CardProps {
  children: ReactNode;
  variant?: CardVariant;
  className?: string;
  as?: ElementType;
}

export function Card({ children, variant = "default", className, as }: CardProps) {
  const Component = as ?? "div";
  return (
    <Component
      className={cn("relative rounded-lg border", VARIANT_CLASSES[variant], className)}
    >
      {variant === "gradient" ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-lg opacity-[0.07]"
          style={{ backgroundImage: "var(--gradient-primary)" }}
        />
      ) : null}
      {children}
    </Component>
  );
}

export function CardHeader({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-1 p-4 pb-2", className)}>{children}</div>;
}

export function CardTitle({
  children,
  className,
  as: Component = "h3",
}: {
  children: ReactNode;
  className?: string;
  as?: "h1" | "h2" | "h3" | "h4";
}) {
  return <Component className={cn("text-heading text-ink", className)}>{children}</Component>;
}

export function CardDescription({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <p className={cn("text-body text-ink-muted", className)}>{children}</p>;
}

export function CardContent({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("p-4 pt-2", className)}>{children}</div>;
}

export function CardFooter({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-center gap-2 border-t border-line-subtle p-4", className)}>
      {children}
    </div>
  );
}
