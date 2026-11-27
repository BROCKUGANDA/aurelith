"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Mic, Square, Volume2 } from "lucide-react";
import { ConsentGlyph, ModelGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Toggle } from "@/components/ui/checkbox";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Textarea } from "@/components/ui/field";
import { Progress } from "@/components/ui/progress";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import { callFunction } from "@/lib/firebase/functions";
import { useOrgContext } from "@/lib/data/hooks";
import { queryKeys } from "@/lib/data/query-keys";
import {
  RECORDER_MIME_CANDIDATES,
  VOICE_CONSENT_POLICY_VERSION,
  VOICE_LANGUAGE_CODES,
  VOICE_MAX_DURATION_MS,
  VOICE_MAX_TTS_CHARS,
  resolveRecordingFormat,
  type ListVoicesResult,
  type SynthesizeSpeechResult,
  type TranscribeAudioResult,
  type VoiceConsentResult,
  type VoiceFormat,
  type VoiceOption,
} from "@/lib/voice/contracts";
import {
  consentAllowsActions,
  consentFromResponse,
  consentFromServerRefusal,
  consentRefusalReason,
  consentStatusLabel,
  type ConsentState,
} from "@/lib/voice/consent";
import {
  INITIAL_RECORDER_STATE,
  countdownSecondsRemaining,
  formatDuration,
  isRecorderBusy,
  recorderReducer,
  type EnvironmentFailureReason,
  type RecorderFailure,
} from "@/lib/voice/recorder-machine";
import { uploadVoiceObject } from "@/lib/voice/upload";

const SYNTH_FORMATS: readonly VoiceFormat[] = ["mp3", "wav", "ogg"];

const ENVIRONMENT_COPY: Readonly<Record<EnvironmentFailureReason, string>> = {
  permission_denied:
    "Microphone access was denied. Allow it for this origin in the browser's site settings, then start again.",
  no_device:
    "No usable microphone was found. Connect an input device and retry; a Bluetooth headset that is in use by another app can also report this.",
  insecure_context:
    "Recording needs a secure context. Serve the app over HTTPS or use http://localhost — the browser refuses getUserMedia anywhere else.",
  unsupported_browser:
    "This browser exposes no MediaRecorder or getUserMedia, so recording is not offered here. Transcription and synthesis below still work with an existing file only through the API; this page does not upload files.",
  unsupported_container:
    "The browser produced an audio container the server does not accept. Nothing was uploaded.",
};

/** The callable hides configuration detail; this is the wire message it sends. */
function isConfigurationFailure(error: AurelithError): boolean {
  return (
    error.code === "INTERNAL_ERROR" &&
    error.context["serverMessage"] === "Server is not configured for this operation."
  );
}

function environmentFailure(
  reason: EnvironmentFailureReason,
  detail: string,
  mimeType?: string,
): RecorderFailure {
  return mimeType === undefined
    ? { kind: "environment", reason, detail }
    : { kind: "environment", reason, detail, mimeType };
}

function mediaRecorderSupport(): { ok: true; mimeType: string | null } | { ok: false; reason: EnvironmentFailureReason } {
  if (typeof window === "undefined") return { ok: false, reason: "unsupported_browser" };
  if (!window.isSecureContext) return { ok: false, reason: "insecure_context" };
  if (typeof MediaRecorder === "undefined" || navigator.mediaDevices?.getUserMedia === undefined) {
    return { ok: false, reason: "unsupported_browser" };
  }
  const mimeType = RECORDER_MIME_CANDIDATES.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? null;
  return { ok: true, mimeType };
}

export function VoiceSurface() {
  const { context, error } = useOrgContext();
  const [consent, setConsent] = useState<ConsentState>({ status: "unknown" });
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentError, setConsentError] = useState<AurelithError | null>(null);
  const [language, setLanguage] = useState<string>("en-US");
  const [diarization, setDiarization] = useState(false);

  const [recorder, dispatch] = useReducer(recorderReducer, INITIAL_RECORDER_STATE);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [level, setLevel] = useState(0);
  const [recordedMime, setRecordedMime] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [synthText, setSynthText] = useState("");
  const [synthVoiceId, setSynthVoiceId] = useState("");
  const [synthFormat, setSynthFormat] = useState<VoiceFormat>("mp3");
  const [synthesizing, setSynthesizing] = useState(false);
  const [synthesis, setSynthesis] = useState<SynthesizeSpeechResult | null>(null);
  const [synthesisError, setSynthesisError] = useState<AurelithError | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const cancelledRef = useRef(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const frameRef = useRef<number | undefined>(undefined);
  const tickRef = useRef<number | undefined>(undefined);
  const diarizationRef = useRef(diarization);
  useEffect(() => {
    diarizationRef.current = diarization;
  }, [diarization]);

  const support = useMemo(() => mediaRecorderSupport(), []);

  const voices = useQuery<ListVoicesResult, AurelithError>({
    queryKey: context === null ? ["org", "none", "voice", "voices"] : queryKeys.voices(context.orgId),
    enabled: context !== null,
    retry: false,
    queryFn: async () => {
      if (context === null) throw new Error("org context missing");
      return callFunction<{ orgId: string }, ListVoicesResult>("listVoices", { orgId: context.orgId });
    },
  });

  const stopMeter = useCallback(() => {
    if (frameRef.current !== undefined) cancelAnimationFrame(frameRef.current);
    frameRef.current = undefined;
    clearInterval(tickRef.current);
    tickRef.current = undefined;
    audioContextRef.current?.close().catch(() => undefined);
    audioContextRef.current = null;
    setLevel(0);
  }, []);

  useEffect(
    () => () => {
      cancelledRef.current = true;
      stopMeter();
      const active = recorderRef.current;
      if (active !== null && active.state === "recording") active.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
    },
    [stopMeter],
  );

  const applyServerError = useCallback((cause: unknown, operation: string): AurelithError => {
    const normalized = toAurelithError(cause, { context: { operation } });
    const consentReason = consentRefusalReason(normalized);
    if (consentReason !== null) {
      setConsent(consentFromServerRefusal(VOICE_CONSENT_POLICY_VERSION, consentReason));
    }
    return normalized;
  }, []);

  const uploadAndTranscribe = useCallback(
    async (blob: Blob, mimeType: string) => {
      if (context === null) return;
      const format = resolveRecordingFormat(mimeType);
      if (format === null) {
        dispatch({
          type: "failed",
          failure: environmentFailure(
            "unsupported_container",
            `browser produced ${mimeType || "an unknown type"}`,
            mimeType,
          ),
        });
        return;
      }
      try {
        const handle = uploadVoiceObject({
          orgId: context.orgId,
          uploadedBy: context.actorUid,
          fileName: `rec-${context.actorUid.slice(0, 12)}-${Date.now()}.${format.extension}`,
          blob,
          contentType: format.contentType,
          onProgress: (fraction) => dispatch({ type: "upload-progress", fraction }),
        });
        const uploaded = await handle.promise;
        dispatch({ type: "uploaded", storagePath: uploaded.storagePath });
        const transcript = await callFunction<
          { orgId: string; storagePath: string; languageCode: string; diarization: boolean },
          TranscribeAudioResult
        >("transcribeAudio", {
          orgId: context.orgId,
          storagePath: uploaded.storagePath,
          languageCode: language,
          diarization: diarizationRef.current,
        });
        dispatch({ type: "transcribed", transcript });
      } catch (cause) {
        dispatch({ type: "failed", failure: { kind: "taxonomy", error: applyServerError(cause, "voice.transcribe") } });
      }
    },
    [applyServerError, context, language],
  );

  const startRecording = async () => {
    if (context === null || !consentAllowsActions(consent)) return;
    setRecordedMime(null);
    dispatch({ type: "request" });
    if (!support.ok) {
      dispatch({ type: "failed", failure: environmentFailure(support.reason, "media support check") });
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (cause) {
      const name = cause instanceof DOMException ? cause.name : "unknown";
      const reason: EnvironmentFailureReason =
        name === "NotAllowedError" || name === "SecurityError"
          ? "permission_denied"
          : name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError"
            ? "no_device"
            : name === "NotReadableError"
              ? "no_device"
              : "unsupported_browser";
      dispatch({ type: "failed", failure: environmentFailure(reason, name) });
      return;
    }

    const options = support.mimeType === null ? undefined : { mimeType: support.mimeType };
    const mediaRecorder = options === undefined ? new MediaRecorder(stream) : new MediaRecorder(stream, options);
    recorderRef.current = mediaRecorder;
    streamRef.current = stream;
    chunksRef.current = [];
    cancelledRef.current = false;
    startedAtRef.current = Date.now();
    setElapsedMs(0);

    mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunksRef.current.push(event.data);
    };
    mediaRecorder.onstop = () => {
      const durationMs = Date.now() - startedAtRef.current;
      const mimeType = mediaRecorder.mimeType || support.mimeType || "";
      const blob = new Blob(chunksRef.current, { type: mimeType });
      chunksRef.current = [];
      stopMeter();
      stream.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      recorderRef.current = null;
      setRecordedMime(mimeType);
      dispatch({ type: "stop" });
      dispatch({ type: "stopped", durationMs });
      if (cancelledRef.current) {
        dispatch({ type: "reset" });
        return;
      }
      void uploadAndTranscribe(blob, mimeType);
    };

    mediaRecorder.start(250);
    dispatch({ type: "started", startedAtMs: startedAtRef.current, mimeType: mediaRecorder.mimeType || support.mimeType || "" });

    try {
      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      const buffer = new Uint8Array(analyser.fftSize);
      const loop = () => {
        analyser.getByteTimeDomainData(buffer);
        let sum = 0;
        for (const sample of buffer) {
          const centred = (sample - 128) / 128;
          sum += centred * centred;
        }
        setLevel(Math.min(1, Math.sqrt(sum / buffer.length) * 4));
        frameRef.current = requestAnimationFrame(loop);
      };
      frameRef.current = requestAnimationFrame(loop);
    } catch {
      // A level meter is decorative; losing it must not stop the recording.
      setLevel(0);
    }

    tickRef.current = window.setInterval(() => {
      const elapsed = Date.now() - startedAtRef.current;
      setElapsedMs(elapsed);
      if (elapsed >= VOICE_MAX_DURATION_MS && mediaRecorder.state === "recording") {
        dispatch({ type: "limit-reached" });
        mediaRecorder.stop();
      }
    }, 250);
  };

  const stopRecording = () => {
    const mediaRecorder = recorderRef.current;
    if (mediaRecorder === null || mediaRecorder.state !== "recording") return;
    dispatch({ type: "stop" });
    mediaRecorder.stop();
  };

  const cancelRecording = () => {
    cancelledRef.current = true;
    const mediaRecorder = recorderRef.current;
    if (mediaRecorder !== null && mediaRecorder.state === "recording") {
      mediaRecorder.stop();
    } else {
      stopMeter();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      recorderRef.current = null;
      dispatch({ type: "reset" });
    }
  };

  const grantConsent = async (granted: boolean) => {
    if (context === null) return;
    setConsentBusy(true);
    setConsentError(null);
    try {
      const response = await callFunction<{ orgId: string; granted: boolean }, VoiceConsentResult>(
        "setVoiceConsent",
        { orgId: context.orgId, granted },
      );
      setConsent(consentFromResponse(response));
    } catch (cause) {
      setConsentError(applyServerError(cause, "voice.consent"));
    } finally {
      setConsentBusy(false);
    }
  };

  const synthesize = async () => {
    if (context === null) return;
    setSynthesizing(true);
    setSynthesisError(null);
    setSynthesis(null);
    try {
      const result = await callFunction<
        { orgId: string; text: string; voiceId: string; languageCode: string; format: VoiceFormat },
        SynthesizeSpeechResult
      >("synthesizeSpeech", {
        orgId: context.orgId,
        text: synthText,
        voiceId: synthVoiceId,
        languageCode: language,
        format: synthFormat,
      });
      setSynthesis(result);
    } catch (cause) {
      setSynthesisError(applyServerError(cause, "voice.synthesize"));
    } finally {
      setSynthesizing(false);
    }
  };

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          title="Voice"
          description="Record and transcribe audio, or synthesize speech, under an explicit consent record."
        />
        {error === null ? <WorkspaceRequired feature="Voice" /> : <ErrorState error={error} />}
      </div>
    );
  }

  const consentGranted = consentAllowsActions(consent);
  const providerConfigured = voices.data?.configured === true;
  const voiceOptions: readonly VoiceOption[] = (voices.data?.voices ?? []).filter((voice) =>
    voice.languageCodes.includes(language),
  );
  const selectedVoiceId =
    voiceOptions.find((voice) => voice.voiceId === synthVoiceId)?.voiceId ?? voiceOptions[0]?.voiceId ?? "";
  const canRecord = consentGranted && support.ok && !isRecorderBusy(recorder) && providerConfigured;
  const canSynthesize =
    consentGranted && providerConfigured && selectedVoiceId.length > 0 && synthText.trim().length > 0 && !synthesizing;
  const countdown = countdownSecondsRemaining(elapsedMs);
  const recorderFailure = recorder.failure;
  const transcript = recorder.phase === "done" ? recorder.transcript : null;
  const audioSource =
    synthesis === null
      ? null
      : synthesis.audioBase64 !== null
        ? `data:${synthesis.contentType};base64,${synthesis.audioBase64}`
        : synthesis.signedUrl;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Voice"
        description={`${context.orgName} · speech-to-text and text-to-speech through the deployment's provider. Consent is recorded per user and re-checked by the server on every call.`}
        actions={<Badge tone="outline" size="sm">{`policy ${VOICE_CONSENT_POLICY_VERSION}`}</Badge>}
      />

      <Card>
        <CardHeader>
          <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
            <ConsentGlyph size={18} />
          </span>
          <CardTitle>Consent</CardTitle>
          <CardDescription>
            Voice consent is stored in <code className="font-mono">voice_consents/{context.actorUid}</code>{" "}
            for policy version {VOICE_CONSENT_POLICY_VERSION}. That document is server-only, so this page
            cannot read it: it shows the decision your last grant or revoke returned, and the server&apos;s
            refusal when it disagrees. Every voice action below is blocked until consent is granted.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className="text-body text-ink-secondary">{consentStatusLabel(consent)}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              onClick={() => void grantConsent(true)}
              loading={consentBusy && !consentGranted}
              disabled={consentBusy}
            >
              Grant voice consent
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void grantConsent(false)}
              loading={consentBusy && consentGranted}
              disabled={consentBusy}
            >
              Revoke consent
            </Button>
          </div>
          {consentError === null ? null : <ErrorState error={consentError} compact />}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Provider</CardTitle>
          <CardDescription>
            Speech runs through the configured provider. A disabled provider is a configuration
            failure, not an empty voice list.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {voices.isLoading ? (
            <Skeleton className="h-12" />
          ) : voices.error !== null ? (
            <>
              <p className="text-body text-ink-secondary">
                {isConfigurationFailure(voices.error)
                  ? "The speech provider is not configured for this deployment. The server refused the request as a configuration failure; the variable name is logged server-side and deliberately not returned to the browser."
                  : "The voice list could not be loaded."}
              </p>
              <ErrorState error={voices.error} compact />
            </>
          ) : voices.data === undefined ? null : !voices.data.configured ? (
            <p className="text-body text-ink-secondary">
              Provider <code className="font-mono">{voices.data.provider}</code> reports itself as
              disabled. No voice actions are offered until the deployment configures speech.
            </p>
          ) : (
            <p className="text-body text-ink-secondary">
              Provider <code className="font-mono">{voices.data.provider}</code> is configured and
              returned {voices.data.voices.length} voice
              {voices.data.voices.length === 1 ? "" : "s"} for the allowlisted languages.
            </p>
          )}
          <Select
            label="Language"
            value={language}
            onChange={(event) => setLanguage(event.target.value)}
            options={VOICE_LANGUAGE_CODES.map((code) => ({ value: code, label: code }))}
            hint="The server accepts exactly this allowlist; any other BCP-47 tag is refused."
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Record and transcribe</CardTitle>
          <CardDescription>
            Maximum 10:00 per recording with a countdown after 8:00; uploads are capped at 25 MiB.
            The container is whatever this browser records —{" "}
            <code className="font-mono">{recordedMime ?? (support.ok ? support.mimeType ?? "browser default" : "unavailable")}</code>
            . Chrome records WebM/Opus, Safari records MP4/AAC and Firefox Ogg/Opus, so the uploaded
            type differs by browser; only the bare container type is sent because storage.rules
            accepts <code className="font-mono">audio/webm</code>, <code className="font-mono">audio/ogg</code>,{" "}
            <code className="font-mono">audio/mp4</code> and <code className="font-mono">audio/wav</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {!support.ok ? (
            <p className="text-body text-ink-secondary">{ENVIRONMENT_COPY[support.reason]}</p>
          ) : null}
          {!consentGranted ? (
            <p className="text-body text-ink-secondary">
              Grant consent above to enable the microphone, upload and transcription. The gate is
              client-side and the server re-checks consent on every call.
            </p>
          ) : null}

          <Toggle
            checked={diarization}
            onCheckedChange={setDiarization}
            label="Speaker labels (diarization)"
            description="The provider returns a speaker per segment when it supports it; otherwise segments omit the field."
            disabled={isRecorderBusy(recorder)}
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={() => void startRecording()}
              disabled={!canRecord}
              leadingIcon={<Mic aria-hidden="true" className="size-4" />}
            >
              Start recording
            </Button>
            <Button
              variant="secondary"
              onClick={stopRecording}
              disabled={recorder.phase !== "recording"}
              leadingIcon={<Square aria-hidden="true" className="size-3.5" />}
            >
              Stop
            </Button>
            <Button
              variant="ghost"
              onClick={cancelRecording}
              disabled={
                recorder.phase !== "recording" &&
                recorder.phase !== "requesting" &&
                recorder.phase !== "stopping"
              }
            >
              Cancel
            </Button>
            <span className="font-mono text-caption text-ink-secondary" aria-live="off">
              {formatDuration(elapsedMs)}
            </span>
            {countdown === null ? null : (
              <Badge tone="warning" size="sm">
                {countdown}s before the 10:00 cap
              </Badge>
            )}
          </div>

          <div
            role="progressbar"
            aria-label="Microphone input level"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(level * 100)}
            className="h-2 w-full overflow-hidden rounded-full bg-surface-secondary"
          >
            <div
              className="h-full bg-accent transition-[width] duration-75"
              style={{ width: `${Math.round(level * 100)}%` }}
            />
          </div>

          {recorder.phase === "uploading" ? (
            <Progress label="Uploading recording" value={recorder.uploadProgress} showValue />
          ) : null}
          {recorder.phase === "transcribing" ? (
            <Progress label="Transcribing with the configured provider" value={null} />
          ) : null}

          {recorderFailure === null ? null : recorderFailure.kind === "environment" ? (
            <div className="flex flex-col gap-2 rounded-md border border-[var(--color-state-error-border)] bg-[var(--color-state-error-surface)] p-3">
              <p className="text-body font-medium text-ink">Recording could not start or finish</p>
              <p className="text-caption text-ink-secondary">{ENVIRONMENT_COPY[recorderFailure.reason]}</p>
              <p className="font-mono text-[11px] text-ink-muted">
                {recorderFailure.detail}
                {recorderFailure.mimeType === undefined ? "" : ` · ${recorderFailure.mimeType}`}
              </p>
            </div>
          ) : (
            <ErrorState error={recorderFailure.error} />
          )}

          {transcript === null ? null : (
            <div className="flex flex-col gap-3 rounded-md border border-line bg-surface p-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-body font-medium text-ink">Transcript</h3>
                <Badge tone="outline" size="sm">
                  {transcript.languageCode}
                </Badge>
                {transcript.confidence === undefined ? null : (
                  <Badge tone="neutral" size="sm">
                    confidence {transcript.confidence.toFixed(2)}
                  </Badge>
                )}
                <Badge tone="neutral" size="sm">
                  {transcript.audio.contentType} · {formatDuration(transcript.audio.durationMs)}
                </Badge>
              </div>
              <p className="text-body whitespace-pre-wrap text-ink-secondary">{transcript.text}</p>
              {transcript.signedUrl === null ? (
                <p className="text-caption text-ink-muted">
                  Playback is unavailable for this recording:{" "}
                  {transcript.signedUrlUnavailableReason ?? "the server did not return a signed URL"}.
                  The transcript above is complete; only the audio player is missing.
                </p>
              ) : (
                <audio ref={audioRef} controls src={transcript.signedUrl} className="w-full">
                  <track kind="captions" />
                </audio>
              )}
              {transcript.segments.length === 0 ? (
                <p className="text-caption text-ink-muted">
                  The provider returned no timed segments, so there is nothing to seek to.
                </p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {transcript.segments.map((segment, index) => (
                    <li key={`${segment.startMs}-${index}`}>
                      <button
                        type="button"
                        className="flex w-full items-start gap-2 rounded-sm px-2 py-1 text-left text-caption text-ink-secondary hover:bg-surface-secondary disabled:opacity-60"
                        disabled={transcript.signedUrl === null}
                        onClick={() => {
                          const element = audioRef.current;
                          if (element === null) return;
                          element.currentTime = segment.startMs / 1000;
                          void element.play();
                        }}
                      >
                        <span className="font-mono text-[11px] text-ink-muted">
                          {formatDuration(segment.startMs)}–{formatDuration(segment.endMs)}
                        </span>
                        <span>
                          {segment.speaker === undefined ? "" : `${segment.speaker}: `}
                          {segment.text}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div>
                <Button size="sm" variant="ghost" onClick={() => dispatch({ type: "reset" })}>
                  Record another
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
            <Volume2 aria-hidden="true" className="size-4" />
          </span>
          <CardTitle>Synthesize speech</CardTitle>
          <CardDescription>
            Text is limited to {VOICE_MAX_TTS_CHARS.toLocaleString("en-US")} characters and the
            language must be in the allowlist. Audio is written to the org voice prefix for the
            retention sweep; playback comes from an inline clip or a 15-minute signed URL.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Textarea
            label="Text"
            value={synthText}
            onChange={(event) => setSynthText(event.target.value)}
            rows={6}
            hint={`${synthText.length.toLocaleString("en-US")} / ${VOICE_MAX_TTS_CHARS.toLocaleString("en-US")} characters`}
            {...(synthText.length > VOICE_MAX_TTS_CHARS
              ? { error: "Over the 5,000-character speech limit; the server would refuse this." }
              : {})}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label="Voice"
              value={selectedVoiceId}
              onChange={(event) => setSynthVoiceId(event.target.value)}
              options={
                voiceOptions.length === 0
                  ? [{ value: "", label: "No voice for this language" }]
                  : voiceOptions.map((voice) => ({
                      value: voice.voiceId,
                      label: voice.gender === undefined ? voice.name : `${voice.name} (${voice.gender})`,
                    }))
              }
              hint={
                voices.isLoading
                  ? "Loading voices from the provider…"
                  : voiceOptions.length === 0
                    ? "The provider returned no voice for the selected language; pick another language."
                    : "Voices are filtered to the selected language."
              }
              disabled={voiceOptions.length === 0}
            />
            <Select
              label="Format"
              value={synthFormat}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "mp3" || value === "wav" || value === "ogg") setSynthFormat(value);
              }}
              options={SYNTH_FORMATS.map((format) => ({ value: format, label: format }))}
            />
          </div>
          <div>
            <Button onClick={() => void synthesize()} loading={synthesizing} disabled={!canSynthesize}>
              Synthesize
            </Button>
          </div>

          {synthesisError === null ? null : (
            <>
              <p className="text-caption text-ink-muted">
                {isConfigurationFailure(synthesisError)
                  ? "The speech provider is not configured for this deployment, so nothing was synthesized."
                  : "Synthesis was refused; the taxonomy entry below carries the recovery step."}
              </p>
              <ErrorState error={synthesisError} />
            </>
          )}

          {synthesis === null ? null : (
            <div className="flex flex-col gap-2 rounded-md border border-line bg-surface p-3">
              <p className="text-caption text-ink-secondary">
                {synthesis.bytes.toLocaleString("en-US")} bytes · {synthesis.contentType} ·{" "}
                <span className="font-mono">{synthesis.storagePath}</span>
              </p>
              {audioSource === null ? (
                <p className="text-caption text-ink-muted">
                  No player is shown because the server returned neither inline audio nor a signed URL:
                  inline reason{" "}
                  {synthesis.inlineUnavailableReason ?? "not stated"}; signed URL reason{" "}
                  {synthesis.signedUrlUnavailableReason ?? "not stated"}. The audio exists at the
                  storage path above; it is not being faked here.
                </p>
              ) : (
                <audio controls src={audioSource} className="w-full">
                  <track kind="captions" />
                </audio>
              )}
            </div>
          )}

          {voices.data !== undefined && voices.data.voices.length === 0 ? (
            <EmptyState
              icon={<ModelGlyph size={20} />}
              title="No voices returned"
              description="The provider is configured but returned no voices for the allowlisted languages. Nothing is substituted."
            />
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
