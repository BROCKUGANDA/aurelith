"use client";

import { useSyncExternalStore } from "react";

import { activate, fetchAndActivate, getBoolean, getNumber, getRemoteConfig, getString, onConfigUpdate, type RemoteConfig } from "firebase/remote-config";
import { getFirebaseApp } from "@/lib/firebase/client";
import { isFirebaseConfigured } from "@/lib/firebase/config";

export interface RemoteConfigSnapshot {
  readonly forceLocalOnly: boolean;
  readonly paymentsAcceptNew: boolean;
  readonly workflowMaxParallel: number;
  readonly modelProvider: "vertex" | "firebase-ai-logic";
}

export const DEFAULT_REMOTE_CONFIG: RemoteConfigSnapshot = {
  forceLocalOnly: false,
  paymentsAcceptNew: true,
  workflowMaxParallel: 8,
  modelProvider: "vertex",
};

export interface RemoteConfigSource {
  getBoolean(key: string): boolean;
  getNumber(key: string): number;
  getString(key: string): string;
}

export function parseRemoteConfigSnapshot(source: RemoteConfigSource): RemoteConfigSnapshot {
  const readBoolean = (key: string, fallback: boolean): boolean => {
    try {
      const value = source.getBoolean(key);
      return typeof value === "boolean" ? value : fallback;
    } catch {
      return fallback;
    }
  };
  const readNumber = (key: string, fallback: number): number => {
    try {
      const value = source.getNumber(key);
      return Number.isFinite(value) && value >= 1 ? Math.min(8, Math.floor(value)) : fallback;
    } catch {
      return fallback;
    }
  };
  const readProvider = (): RemoteConfigSnapshot["modelProvider"] => {
    try {
      const value = source.getString("model_provider");
      return value === "firebase-ai-logic" ? value : DEFAULT_REMOTE_CONFIG.modelProvider;
    } catch {
      return DEFAULT_REMOTE_CONFIG.modelProvider;
    }
  };
  return {
    forceLocalOnly: readBoolean("force_local_only", DEFAULT_REMOTE_CONFIG.forceLocalOnly),
    paymentsAcceptNew: readBoolean("feature_flags.payments_accept_new", DEFAULT_REMOTE_CONFIG.paymentsAcceptNew),
    workflowMaxParallel: readNumber("workflow_max_parallel", DEFAULT_REMOTE_CONFIG.workflowMaxParallel),
    modelProvider: readProvider(),
  };
}

let snapshot = DEFAULT_REMOTE_CONFIG;
const listeners = new Set<(value: RemoteConfigSnapshot) => void>();

export function getRemoteConfigSnapshot(): RemoteConfigSnapshot {
  return snapshot;
}

export function subscribeRemoteConfig(listener: (value: RemoteConfigSnapshot) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useRemoteConfigSnapshot(): RemoteConfigSnapshot {
  return useSyncExternalStore(
    (notify) => subscribeRemoteConfig(() => notify()),
    getRemoteConfigSnapshot,
    () => DEFAULT_REMOTE_CONFIG,
  );
}

function publish(next: RemoteConfigSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener(next);
}

function configuredRemoteConfig(): RemoteConfig {
  const config = getRemoteConfig(getFirebaseApp());
  config.settings = {
    minimumFetchIntervalMillis: 5 * 60_000,
    fetchTimeoutMillis: 30_000,
  };
  config.defaultConfig = {
    force_local_only: DEFAULT_REMOTE_CONFIG.forceLocalOnly,
    "feature_flags.payments_accept_new": DEFAULT_REMOTE_CONFIG.paymentsAcceptNew,
    workflow_max_parallel: DEFAULT_REMOTE_CONFIG.workflowMaxParallel,
    model_provider: DEFAULT_REMOTE_CONFIG.modelProvider,
  };
  return config;
}

function sourceOf(config: RemoteConfig): RemoteConfigSource {
  return {
    getBoolean: (key) => getBoolean(config, key),
    getNumber: (key) => getNumber(config, key),
    getString: (key) => getString(config, key),
  };
}

export async function refreshRemoteConfig(): Promise<RemoteConfigSnapshot> {
  if (!isFirebaseConfigured) return snapshot;
  const config = configuredRemoteConfig();
  publish(parseRemoteConfigSnapshot(sourceOf(config)));
  await fetchAndActivate(config);
  publish(parseRemoteConfigSnapshot(sourceOf(config)));
  return snapshot;
}

export function watchRemoteConfig(): () => void {
  if (!isFirebaseConfigured) return () => undefined;
  const config = configuredRemoteConfig();
  return onConfigUpdate(config, {
    next: () => {
      void activate(config).then(() => publish(parseRemoteConfigSnapshot(sourceOf(config)))).catch((error: unknown) => {
        console.warn(JSON.stringify({ severity: "WARNING", message: "remote_config_activate_failed", error: error instanceof Error ? error.message : typeof error }));
      });
    },
    error: (error) => {
      console.warn(JSON.stringify({ severity: "WARNING", message: "remote_config_stream_failed", error: error.message }));
    },
    complete: () => undefined,
  });
}
