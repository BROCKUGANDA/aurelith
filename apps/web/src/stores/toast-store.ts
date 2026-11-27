"use client";

import { create } from "zustand";
import { newId } from "@/lib/utils/id";

export const TOAST_VARIANTS = ["info", "success", "warning", "error"] as const;
export type ToastVariant = (typeof TOAST_VARIANTS)[number];

export interface ToastAction {
  readonly label: string;
  readonly href?: string | undefined;
  readonly onClick?: (() => void) | undefined;
}

export interface ToastRecord {
  readonly id: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly variant: ToastVariant;
  readonly durationMs: number;
  readonly action?: ToastAction | undefined;
}

export interface ToastInput {
  readonly title: string;
  readonly description?: string | undefined;
  readonly variant?: ToastVariant;
  readonly durationMs?: number;
  readonly action?: ToastAction;
}

export interface ToastState {
  toasts: ToastRecord[];
  push: (input: ToastInput) => string;
  dismiss: (id: string) => void;
  clear: () => void;
}

const DEFAULT_DURATION_MS = 5_000;

export const useToastStore = create<ToastState>()((set) => ({
  toasts: [],
  push: (input) => {
    const toast: ToastRecord = {
      id: newId(),
      title: input.title,
      description: input.description,
      variant: input.variant ?? "info",
      durationMs: input.durationMs ?? DEFAULT_DURATION_MS,
      action: input.action,
    };
    set((state) => ({ toasts: [...state.toasts, toast].slice(-4) }));
    return toast.id;
  },
  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
  clear: () => set({ toasts: [] }),
}));

/** Imperative helper for non-React call sites (repositories, event handlers). */
export const toast = {
  info: (title: string, description?: string) =>
    useToastStore.getState().push({ title, description, variant: "info" }),
  success: (title: string, description?: string) =>
    useToastStore.getState().push({ title, description, variant: "success" }),
  warning: (title: string, description?: string) =>
    useToastStore.getState().push({ title, description, variant: "warning" }),
  error: (title: string, description?: string) =>
    useToastStore.getState().push({ title, description, variant: "error", durationMs: 8_000 }),
};
