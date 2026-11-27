/**
 * Email transport boundary.
 *
 * `smtp` uses nodemailer over env credentials. `disabled` is a real adapter: it
 * reports a ConfigurationError naming the missing variable and never attempts a
 * connection, so "email is not configured" is visible instead of silently
 * dropping messages.
 */

import nodemailer from "nodemailer";
import { ConfigurationError, AurelithError } from "../lib/errors";

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
  /** Provider-side dedupe (Message-ID is derived from it). */
   readonly idempotencyKey: string;
  readonly listUnsubscribeUrl?: string;
 }

export interface EmailSendResult {
  readonly provider: string;
  readonly messageId: string;
}

export interface EmailProvider {
  readonly id: "smtp" | "disabled";
  readonly configured: boolean;
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export class DisabledEmailProvider implements EmailProvider {
  readonly id = "disabled" as const;
  readonly configured = false;

  async send(): Promise<EmailSendResult> {
    throw new ConfigurationError(
      "AURELITH_SMTP_HOST",
      "required to send notification email (set AURELITH_SMTP_HOST, _PORT, _USER, _PASS, _FROM)",
    );
  }
}

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly user?: string;
  readonly pass?: string;
  readonly from: string;
  readonly secure?: boolean;
}

export class SmtpEmailProvider implements EmailProvider {
  readonly id = "smtp" as const;
  readonly configured = true;
  readonly #transport: ReturnType<typeof nodemailer.createTransport>;
  readonly #from: string;

  constructor(config: SmtpConfig) {
    this.#from = config.from;
    this.#transport = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure ?? config.port === 465,
      ...(config.user === undefined
        ? {}
        : { auth: { user: config.user, pass: config.pass ?? "" } }),
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    try {
      const info = await this.#transport.sendMail({
        from: this.#from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html === undefined ? {} : { html: message.html }),
         messageId: `<${message.idempotencyKey}@aurelith.local>`,
        ...(message.listUnsubscribeUrl === undefined
          ? {}
          : { headers: { "List-Unsubscribe": `<${message.listUnsubscribeUrl}>` } }),
       });
      return { provider: this.id, messageId: info.messageId ?? message.idempotencyKey };
    } catch (error) {
      throw new AurelithError(
        "INTEGRATION_UNAVAILABLE",
        undefined,
        { reason: "smtp_send_failed" },
        error,
      );
    }
  }
}

export interface EmailEnv {
  readonly AURELITH_SMTP_HOST?: string;
  readonly AURELITH_SMTP_PORT?: string;
  readonly AURELITH_SMTP_USER?: string;
  readonly AURELITH_SMTP_PASS?: string;
  readonly AURELITH_SMTP_FROM?: string;
}

export function createEmailProvider(env: EmailEnv = process.env as EmailEnv): EmailProvider {
  const host = (env.AURELITH_SMTP_HOST ?? "").trim();
  if (host === "") return new DisabledEmailProvider();

  const port = Number(env.AURELITH_SMTP_PORT ?? "587");
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new ConfigurationError("AURELITH_SMTP_PORT", "must be a valid TCP port");
  }
  const from = (env.AURELITH_SMTP_FROM ?? "").trim();
  if (from === "") {
    throw new ConfigurationError("AURELITH_SMTP_FROM", "required alongside AURELITH_SMTP_HOST");
  }

  return new SmtpEmailProvider({
    host,
    port,
    from,
    ...(env.AURELITH_SMTP_USER === undefined ? {} : { user: env.AURELITH_SMTP_USER }),
    ...(env.AURELITH_SMTP_PASS === undefined ? {} : { pass: env.AURELITH_SMTP_PASS }),
  });
}
