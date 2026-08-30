import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ZaiAudioProvider } from "@amolos/integrations";

/**
 * LIVE verification: real TTS generates speech from text, real ASR
 * transcribes it back. If the round-trip preserves the key words, both
 * audio capabilities are genuinely working through the SDK session.
 */
async function main() {
  const audio = new ZaiAudioProvider();
  const dir = mkdtempSync(join(tmpdir(), "amolos-asr-verify-"));
  try {
    console.log("[1] provider info:", JSON.stringify(audio.info()));

    const health = await audio.health();
    console.log("[2] health:", JSON.stringify(health));

    const phrase = "AmolOS agent audio verification test";
    console.log(`[3] TTS synthesizing: "${phrase}"`);
    const tts = await audio.synthesize(phrase);
    console.log(`    -> ${tts.bytes} bytes of real audio (base64 len ${tts.audioBase64.length})`);
    const wavPath = join(dir, "speech.wav");
    writeFileSync(wavPath, Buffer.from(tts.audioBase64, "base64"));

    console.log("[4] ASR transcribing the generated audio...");
    const asr = await audio.transcribe(wavPath);
    console.log(`    -> transcript: "${asr.text}"`);

    const expected = phrase.toLowerCase().split(/\s+/);
    const got = asr.text.toLowerCase();
    const matched = expected.filter((w) => got.includes(w.slice(0, 4)));
    console.log(`[5] round-trip word match: ${matched.length}/${expected.length} (${matched.join(", ")})`);
    console.log(matched.length >= 3 ? "LIVE VERIFIED: TTS→ASR round-trip works" : "PARTIAL: see transcript above");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("LIVE VERIFICATION FAILED:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
