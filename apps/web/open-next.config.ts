import { defineCloudflareConfig } from "@opennextjs/cloudflare";

/**
 * OpenNext Cloudflare adapter configuration. No incremental cache binding is
 * configured yet: the app serves its ISR-free, mostly client-rendered routes
 * directly, so default caching is sufficient for the hosted judging URL.
 */
export default defineCloudflareConfig({});
