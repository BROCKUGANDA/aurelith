"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { browserStorage } from "@/lib/utils/storage";

export const RETENTION_OPTIONS = [0, 7, 30, 90, 180, 365] as const;
export type RetentionDays = (typeof RETENTION_OPTIONS)[number];

export const CONSENT_KEYS = ["analytics", "personalization", "crossBorderTransfer"] as const;
export type ConsentKey = (typeof CONSENT_KEYS)[number];

export type ConsentState = Record<ConsentKey, boolean>;

export interface PrivacyState {
  retentionDays: RetentionDays;
  consents: ConsentState;
  /** When true, cloud inference is refused at the UI layer. */
  localOnly: boolean;
  setRetentionDays: (days: RetentionDays) => void;
  setConsent: (key: ConsentKey, value: boolean) => void;
  setLocalOnly: (value: boolean) => void;
}

export const DEFAULT_CONSENTS: ConsentState = {
  analytics: false,
  personalization: false,
  crossBorderTransfer: false,
};

export const DEFAULT_RETENTION_DAYS: RetentionDays = 90;

export const usePrivacyStore = create<PrivacyState>()(
  persist(
    (set) => ({
      retentionDays: DEFAULT_RETENTION_DAYS,
      consents: DEFAULT_CONSENTS,
      localOnly: false,
      setRetentionDays: (retentionDays) => set({ retentionDays }),
      setConsent: (key, value) =>
        set((state) => ({ consents: { ...state.consents, [key]: value } })),
      setLocalOnly: (localOnly) => set({ localOnly }),
    }),
    {
      name: "aurelith.privacy.v1",
      version: 1,
      storage: createJSONStorage(browserStorage),
      partialize: (state) => ({
        retentionDays: state.retentionDays,
        consents: state.consents,
        localOnly: state.localOnly,
      }),
      merge: (persisted, current) => {
        const value = (persisted ?? {}) as {
          retentionDays?: unknown;
          consents?: unknown;
          localOnly?: unknown;
        };
        const retentionDays = RETENTION_OPTIONS.includes(value.retentionDays as RetentionDays)
          ? (value.retentionDays as RetentionDays)
          : current.retentionDays;
        const storedConsents =
          typeof value.consents === "object" && value.consents !== null
            ? (value.consents as Record<string, unknown>)
            : {};

        return {
          ...current,
          retentionDays,
          localOnly: value.localOnly === true,
          consents: {
            analytics: storedConsents.analytics === true,
            personalization: storedConsents.personalization === true,
            crossBorderTransfer: storedConsents.crossBorderTransfer === true,
          },
        };
      },
    },
  ),
);
