"use client";

import { useState } from "react";
import { DatabaseZap, HardDrive, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { Toggle } from "@/components/ui/checkbox";
import { AlertTriangle } from "lucide-react";
import { toAurelithError } from "@/lib/domain/errors";
import { eraseDatabase } from "@/lib/db/database";
import { useActiveWorkspace } from "@/stores/shell-store";
import { useExecutionStore } from "@/stores/execution-store";
import {
  RETENTION_OPTIONS,
  usePrivacyStore,
  type ConsentKey,
  type RetentionDays,
} from "@/stores/privacy-store";
import { toast } from "@/stores/toast-store";

const RETENTION_LABELS: Readonly<Record<RetentionDays, string>> = {
  0: "Do not retain (session only)",
  7: "7 days",
  30: "30 days",
  90: "90 days",
  180: "180 days",
  365: "1 year",
};

export default function PrivacyPage() {
  const workspace = useActiveWorkspace();
  const retentionDays = usePrivacyStore((state) => state.retentionDays);
  const consents = usePrivacyStore((state) => state.consents);
  const localOnly = usePrivacyStore((state) => state.localOnly);
  const setRetentionDays = usePrivacyStore((state) => state.setRetentionDays);
  const setConsent = usePrivacyStore((state) => state.setConsent);
  const setLocalOnly = usePrivacyStore((state) => state.setLocalOnly);
  const setMode = useExecutionStore((state) => state.setMode);
  const [eraseOpen, setEraseOpen] = useState(false);
  const [erasing, setErasing] = useState(false);

  const toggleConsent = (key: ConsentKey) => (value: boolean) => setConsent(key, value);

  const handleErase = async () => {
    setErasing(true);
    try {
      await eraseDatabase();
      toast.success("Local data erased", "The page will reload with an empty workspace.");
      window.location.reload();
    } catch (error) {
      const normalized = toAurelithError(error);
      toast.error(normalized.definition.title, normalized.definition.recovery);
      setErasing(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Privacy"
        description={`Retention, consent and execution boundaries for ${workspace.name}. Preferences live on this device.`}
        actions={
          <Badge tone={localOnly ? "info" : "neutral"} size="sm">
            {localOnly ? "Local-only" : "Hybrid allowed"}
          </Badge>
        }
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Retention</CardTitle>
            <CardDescription>
              How long conversation history should be kept on this device. Enforcement runs when a
              scheduled purge is implemented; this setting is stored now.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Select
              label="Keep local history for"
              value={String(retentionDays)}
              onChange={(event) =>
                setRetentionDays(Number(event.currentTarget.value) as RetentionDays)
              }
              options={RETENTION_OPTIONS.map((option) => ({
                value: String(option),
                label: RETENTION_LABELS[option],
              }))}
              hint="Audit records use the workspace's audit retention entitlement."
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Execution boundary</CardTitle>
            <CardDescription>
              Local-only refuses cloud and hybrid requests at the composer.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Toggle
              checked={localOnly}
              onCheckedChange={(value) => {
                setLocalOnly(value);
                if (value) setMode("local");
                toast.info(
                  value ? "Local-only enabled" : "Local-only disabled",
                  value
                    ? "Cloud and hybrid execution are now refused."
                    : "Cloud execution is selectable again.",
                );
              }}
              label="Local-only execution"
              description="No prompt or response may leave this device."
            />
            <p className="flex items-start gap-2 text-caption text-ink-muted">
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-[var(--color-state-warning)]" />
              Local generation uses the browser Prompt API when the device supports it. If no local
              model is available, inference reports LOCAL_MODEL_NOT_READY instead of sending the
              prompt to the cloud.
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Consent</CardTitle>
          <CardDescription>
            Every consent defaults to off. Nothing is transmitted while a consent is off.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col divide-y divide-line-subtle">
          <div className="py-3 first:pt-0">
            <Toggle
              checked={consents.analytics}
              onCheckedChange={toggleConsent("analytics")}
              label="Product analytics"
              description="Anonymous usage counts to improve the interface. Off by default."
            />
          </div>
          <div className="py-3">
            <Toggle
              checked={consents.personalization}
              onCheckedChange={toggleConsent("personalization")}
              label="Personalisation"
              description="Allow your content to inform suggested prompts. Off by default."
            />
          </div>
          <div className="py-3 last:pb-0">
            <Toggle
              checked={consents.crossBorderTransfer}
              onCheckedChange={toggleConsent("crossBorderTransfer")}
              label="Cross-border processing"
              description="Permit cloud inference outside your workspace data region. Off by default."
            />
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HardDrive aria-hidden="true" className="size-4 text-ink-muted" />
              What is stored here
            </CardTitle>
            <CardDescription>All of it is in this browser&apos;s IndexedDB.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-1.5 text-caption text-ink-secondary">
              <li>Conversations and messages, including model and execution mode.</li>
              <li>Inference execution records (status, latency, token usage, error code).</li>
              <li>Collections and document metadata.</li>
              <li>Agent, workflow and version definitions.</li>
              <li>Theme, privacy and execution preferences (localStorage).</li>
            </ul>
          </CardContent>
        </Card>

        <Card className="border-[var(--color-state-error-border)]">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-danger">
              <DatabaseZap aria-hidden="true" className="size-4" />
              Erase local data
            </CardTitle>
            <CardDescription>
              Deletes every local table for AURELITH on this device. Preferences are kept.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => setEraseOpen(true)}
              leadingIcon={<DatabaseZap aria-hidden="true" className="size-4" />}
            >
              Erase local database
            </Button>
          </CardContent>
        </Card>
      </div>

      <p className="flex items-center gap-2 text-caption text-ink-muted">
        <ShieldCheck aria-hidden="true" className="size-3.5" />
        App Check and MFA are enforced server-side once Firebase is configured; client checks are
        advisory only.
      </p>

      <Dialog
        open={eraseOpen}
        onOpenChange={setEraseOpen}
        title="Erase all local data?"
        description="Conversations, messages, collections, agents, workflows and execution records will be deleted from this browser."
        size="sm"
        dismissible={!erasing}
        footer={
          <>
            <Button
              variant="ghost"
              size="sm"
              disabled={erasing}
              onClick={() => setEraseOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              loading={erasing}
              onClick={() => {
                void handleErase();
              }}
            >
              Erase permanently
            </Button>
          </>
        }
      >
        <p className="text-body text-ink-secondary">
          This cannot be undone. There is no server copy to restore from in local-first mode.
        </p>
      </Dialog>
    </div>
  );
}
