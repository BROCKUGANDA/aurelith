import type { ComponentType, SVGProps } from "react";
import {
  BellGlyph,
  DatabaseGlyph,
  DownloadGlyph,
  EntitlementGlyph,
  IntegrationGlyph,
  InvoiceGlyph,
  ConsentGlyph,
  HybridExecutionGlyph,
  MemoryGlyph,
  ModelGlyph,
  NucleusGlyph,
  MonitoringGlyph,
  OrchestratorGlyph,
  SearchGlyph,
  SettingsGlyph,
  ShieldGlyph,
  UploadGlyph,
  WorkflowGlyph,
} from "@/components/glyphs";

/** AURELITH glyph signature (see src/components/glyphs — generated module). */
export type NavIcon = ComponentType<SVGProps<SVGSVGElement> & { size?: number; title?: string }>;

export interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly description: string;
  readonly icon: NavIcon;
}

export const PRIMARY_NAV: readonly NavItem[] = [
  {
    href: "/app",
    label: "Dashboard",
    description: "Workspace state, usage and the path into every surface",
    icon: NucleusGlyph,
  },
  {
    href: "/app/intelligence",
    label: "Intelligence",
    description: "Conversations across local, cloud and hybrid execution",
    icon: HybridExecutionGlyph,
  },
  {
    href: "/app/voice",
    label: "Voice",
    description: "Consent-gated recording, transcription and speech synthesis",
    icon: ConsentGlyph,
  },
  {
    href: "/app/executions",
    label: "Executions",
    description: "Inference records with reservation and token accounting",
    icon: HybridExecutionGlyph,
  },
  {
    href: "/app/knowledge",
    label: "Knowledge",
    description: "Collections and documents available to retrieval",
    icon: MemoryGlyph,
  },
  {
    href: "/app/capture",
    label: "Quick capture",
    description: "Add a note or file to a collection and follow ingestion",
    icon: UploadGlyph,
  },
  {
    href: "/app/agents",
    label: "Agents",
    description: "Versioned agents with declared capabilities",
    icon: OrchestratorGlyph,
  },
  {
    href: "/app/models",
    label: "Models",
    description: "Declared model profiles and your default preference",
    icon: ModelGlyph,
  },
  {
    href: "/app/tasks",
    label: "Tasks",
    description: "Guarded task transitions, dependencies, comments and files",
    icon: WorkflowGlyph,
  },
  {
    href: "/app/projects",
    label: "Projects",
    description: "Shared projects, membership and ownership",
    icon: DatabaseGlyph,
  },
  {
    href: "/app/search",
    label: "Search",
    description: "Permission-aware search across workspace records",
    icon: SearchGlyph,
  },
  {
    href: "/app/integrations",
    label: "Integrations",
    description: "Connected providers, OAuth and delivery health",
    icon: IntegrationGlyph,
  },
  {
    href: "/app/organization",
    label: "Organization",
    description: "Members, roles, teams, policies and audit",
    icon: ShieldGlyph,
  },
  {
    href: "/app/analytics",
    label: "Analytics",
    description: "Measured reliability, usage, latency and cost",
    icon: MonitoringGlyph,
  },
  {
    href: "/app/evaluations",
    label: "Evaluations",
    description: "Versioned benchmarks and scientific validation",
    icon: NucleusGlyph,
  },
  {
    href: "/app/billing",
    label: "Billing",
    description: "Subscription, revenue and payment rails",
    icon: EntitlementGlyph,
  },
  {
    href: "/app/usage",
    label: "Usage",
    description: "Committed and reserved metering",
    icon: InvoiceGlyph,
  },
  {
    href: "/app/activity",
    label: "Activity",
    description: "Your notifications and admin-visible organization audit activity",
    icon: MonitoringGlyph,
  },
  {
    href: "/app/notifications",
    label: "Notifications",
    description: "In-app billing, agent and security notices",
    icon: BellGlyph,
  },
  {
    href: "/app/workflows",
    label: "Workflows",
    description: "Multi-step execution graphs and their versions",
    icon: WorkflowGlyph,
  },
];

export const SETTINGS_NAV: readonly NavItem[] = [
  {
    href: "/app/settings/profile",
    label: "Profile",
    description: "Display name, locale, time zone and default model",
    icon: SettingsGlyph,
  },
  {
    href: "/app/settings/security",
    label: "Security",
    description: "Session, device tokens and account actions",
    icon: ShieldGlyph,
  },
  {
    href: "/app/settings/data",
    label: "Data",
    description: "Export, deletion and what the platform stores",
    icon: DownloadGlyph,
  },
  {
    href: "/app/settings/memory",
    label: "Memory",
    description: "Local conversation cache and the write outbox",
    icon: MemoryGlyph,
  },
  {
    href: "/app/settings/themes",
    label: "Themes",
    description: "Appearance, accent and motion preferences",
    icon: SettingsGlyph,
  },
  {
    href: "/app/settings/notifications",
    label: "Notifications",
    description: "Delivery preferences per category",
    icon: BellGlyph,
  },
  {
    href: "/app/settings/privacy",
    label: "Privacy",
    description: "Retention, consent and local-only execution",
    icon: ConsentGlyph,
  },
];

export const ALL_NAV: readonly NavItem[] = [...PRIMARY_NAV, ...SETTINGS_NAV];
