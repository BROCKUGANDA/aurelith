import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  RECORDER_MIME_CANDIDATES,
  VOICE_CONSENT_POLICY_VERSION,
  VOICE_FORMATS,
  VOICE_LANGUAGE_CODES,
  VOICE_MAX_AUDIO_BYTES,
  VOICE_MAX_DURATION_MS,
  VOICE_MAX_TTS_CHARS,
  resolveRecordingFormat,
} from "@/lib/voice/contracts";

/**
 * Drift gate: the browser mirror must equal `functions/src/voice/types.ts`.
 * Parsing the server file is deliberate — a bad parse fails the explicit
 * length assertions below instead of passing silently.
 */
const serverSource = readFileSync(
  path.resolve(process.cwd(), "../../functions/src/voice/types.ts"),
  "utf8",
);

function block(start: string, end: string): string {
  const from = serverSource.indexOf(start);
  const to = serverSource.indexOf(end, from + 1);
  if (from < 0 || to < 0) throw new Error(`cannot locate ${start} … ${end} in voice types`);
  return serverSource.slice(from, to);
}

function numberExpression(name: string): number {
  const match = new RegExp(`${name}\\s*=\\s*([\\d_]+(?:\\s*\\*\\s*[\\d_]+)*)\\s*;`).exec(serverSource);
  if (match === null || match[1] === undefined) throw new Error(`missing ${name}`);
  return match[1]
    .split("*")
    .map((part) => Number(part.trim().replaceAll("_", "")))
    .reduce((left, right) => left * right, 1);
}

describe("voice contracts mirror the server", () => {
  it("mirrors the language allowlist", () => {
    const serverCodes = [...block("VOICE_LANGUAGE_CODES", "VOICE_AUDIO_CONTENT_TYPES").matchAll(/"([a-z]{2}-[A-Z]{2})"/g)].map(
      (match) => match[1],
    );
    expect(serverCodes.length).toBe(VOICE_LANGUAGE_CODES.length);
    expect(serverCodes).toEqual([...VOICE_LANGUAGE_CODES]);
  });

  it("mirrors the synthesis formats", () => {
    const serverFormats = block("VOICE_FORMATS", "export type VoiceFormat");
    for (const [key, value] of Object.entries(VOICE_FORMATS)) {
      expect(serverFormats).toContain(`extension: "${value.extension}"`);
      expect(serverFormats).toContain(`contentType: "${value.contentType}"`);
      expect(serverFormats).toContain(`${key}:`);
    }
  });

  it("mirrors the documented limits and policy version", () => {
    expect(VOICE_MAX_AUDIO_BYTES).toBe(numberExpression("VOICE_MAX_AUDIO_BYTES"));
    expect(VOICE_MAX_DURATION_MS).toBe(numberExpression("VOICE_MAX_DURATION_MS"));
    expect(VOICE_MAX_TTS_CHARS).toBe(numberExpression("VOICE_MAX_TTS_CHARS"));
    expect(serverSource).toContain(`VOICE_CONSENT_POLICY_VERSION = "${VOICE_CONSENT_POLICY_VERSION}"`);
  });

  it("only offers recorder containers the server accepts", () => {
    const serverTypes = [...block("VOICE_AUDIO_CONTENT_TYPES", "VOICE_FORMATS").matchAll(/"([a-z0-9/-]+)"/g)].map(
      (match) => match[1],
    );
    for (const candidate of RECORDER_MIME_CANDIDATES) {
      const resolved = resolveRecordingFormat(candidate);
      expect(resolved, `${candidate} must resolve to a server-accepted type`).not.toBeNull();
      expect(serverTypes).toContain(resolved?.contentType);
    }
  });

  it("strips MediaRecorder codec parameters before upload", () => {
    expect(resolveRecordingFormat("audio/webm;codecs=opus")).toEqual({
      contentType: "audio/webm",
      extension: "webm",
    });
    expect(resolveRecordingFormat("audio/mp4")).toEqual({ contentType: "audio/mp4", extension: "m4a" });
    expect(resolveRecordingFormat("audio/mpeg")).toBeNull();
  });
});
