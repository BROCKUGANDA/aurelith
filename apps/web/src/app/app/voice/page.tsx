import type { Metadata } from "next";
import { VoiceSurface } from "@/components/voice/voice-surface";

export const metadata: Metadata = {
  title: "Voice",
  description:
    "Consent-gated recording, transcription and speech synthesis through the deployment's configured provider.",
};

export default function VoicePage() {
  return <VoiceSurface />;
}
