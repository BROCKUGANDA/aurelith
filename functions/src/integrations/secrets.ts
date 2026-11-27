/** Secret storage: Secret Manager, or an explicit refusal. Never Firestore. */
import { SecretManagerServiceClient } from "@google-cloud/secret-manager";
import { ConfigurationError, AurelithError } from "../lib/errors";

export interface SecretStore {
  readonly id: "secret_manager" | "disabled";
  readonly available: boolean;
  put(name: string, value: string): Promise<{ secretRef: string }>;
  get(secretRef: string): Promise<string>;
  delete(secretRef: string): Promise<void>;
}

export class DisabledSecretStore implements SecretStore {
  readonly id = "disabled" as const;
  readonly available = false;
  async put(): Promise<{ secretRef: string }> {
    throw new ConfigurationError("AURELITH_SECRET_PROJECT", "required to store integration credentials");
  }
  async get(): Promise<string> {
    throw new ConfigurationError("AURELITH_SECRET_PROJECT", "required to read integration credentials");
  }
  async delete(): Promise<void> {
    throw new ConfigurationError("AURELITH_SECRET_PROJECT", "required to delete integration credentials");
  }
}

export class SecretManagerStore implements SecretStore {
  readonly id = "secret_manager" as const;
  readonly available = true;
  readonly #projectId: string;
  #client: SecretManagerServiceClient | null = null;
  constructor(projectId: string) {
    this.#projectId = projectId;
  }
  /** Lazy: constructing the client resolves ADC, which must stay containable. */
  #getClient(): SecretManagerServiceClient {
    if (this.#client !== null) return this.#client;
    try {
      this.#client = new SecretManagerServiceClient();
      return this.#client;
    } catch {
      throw new ConfigurationError(
        "GOOGLE_APPLICATION_CREDENTIALS",
        "required to use Secret Manager (Application Default Credentials not available)",
      );
    }
  }
  async put(name: string, value: string): Promise<{ secretRef: string }> {
    const parent = `projects/${this.#projectId}`;
    const secretId = `aurelith-integration-${name.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 200)}`;
    const secretPath = `${parent}/secrets/${secretId}`;
    try {
      await this.#getClient().createSecret({ parent, secretId, secret: { replication: { automatic: {} } } });
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code !== 6 && code !== "already-exists") throw error;
    }
    const [version] = await this.#getClient().addSecretVersion({
      parent: secretPath,
      payload: { data: Buffer.from(value, "utf8") },
    });
    if (version.name === undefined || version.name === null) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "secret_version_missing" });
    }
    return { secretRef: version.name };
  }
  async get(secretRef: string): Promise<string> {
    const [version] = await this.#getClient().accessSecretVersion({ name: secretRef });
    if (version.payload?.data === undefined || version.payload?.data === null) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "secret_payload_missing" });
    }
    return Buffer.from(version.payload.data).toString("utf8");
  }
  async delete(secretRef: string): Promise<void> {
    await this.#getClient().destroySecretVersion({ name: secretRef }).catch(() => undefined);
  }
}

export interface SecretEnv {
  readonly AURELITH_SECRET_PROJECT?: string;
}

/**
 * Secret Manager is enabled only by an explicit `AURELITH_SECRET_PROJECT`.
 * Project-id fallbacks (`GCLOUD_PROJECT`) would construct an ADC client in
 * environments without credentials, so they are deliberately not used.
 */
export function createSecretStore(env: SecretEnv = process.env as SecretEnv): SecretStore {
  const projectId = env.AURELITH_SECRET_PROJECT;
  if (projectId === undefined || projectId.trim() === "") return new DisabledSecretStore();
  return new SecretManagerStore(projectId.trim());
}
