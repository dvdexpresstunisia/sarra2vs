"use strict";
/* Envoi réel des requêtes TTS vers les API des fournisseurs.
   Chaque constructeur renvoie { url, options } pour fetch(). */

const SONIC_VERSION = "2025-05-22";

/* Les voix Gemini (Zephyr, Kore, Puck…) ne sont pas valides chez les autres
   fournisseurs : lors d'une bascule, on doit utiliser leur voix par défaut. */
const GEMINI_VOICES = new Set([
  "kore", "puck", "zephyr", "aoede", "charon", "fenrir", "leda", "orus",
  "enceladus", "iapetus", "umbriel", "algieba", "despina", "erinome", "algenib",
  "rasalgethi", "laomedeia", "achernar", "gacrux", "pulcherrima", "achird",
  "zubenelgenubi", "sadachbia", "schedar", "sulafat", "vindemiatrix", "callirrhoe",
  "autonoe", "enipeus", "achird"
]);

function isAzureVoice(v) {
  return typeof v === "string" && (/neural/i.test(v) || /\s/.test(v));
}

function safeVoice(providerId, voice, fallback) {
  const v = typeof voice === "string" ? voice.trim() : "";
  if (!v) return fallback;
  if (providerId !== "google-ai-studio" && GEMINI_VOICES.has(v.toLowerCase())) return fallback;
  if (providerId === "azure-speech") {
    const x = v.replace(/\s+/g, "-");
    return /^[a-z]{2,3}-[A-Z]{2}-/.test(x) ? x : fallback;
  }
  if (isAzureVoice(v)) return fallback;
  if (providerId === "elevenlabs") return /^[A-Za-z0-9]{15,30}$/.test(v) ? v : fallback;
  if (providerId === "fish-audio") return /^[a-f0-9]{32}$/i.test(v) ? v : "";
  if (providerId === "cartesia") return /^[0-9a-f-]{36}$/i.test(v) ? v : fallback;
  if (providerId === "deepgram") return /^aura-[a-z0-9-]+$/i.test(v) ? v : fallback;
  if (providerId === "google-cloud-tts") return /^[a-z]{2,3}-[A-Z]{2}-/.test(v) ? v : fallback;
  if (providerId === "murf") return /^[a-z]{2}-[A-Z]{2}-/.test(v) ? v : fallback;
  if (providerId === "sarvam") return /^[a-z]{2,3}-[A-Z]{2}$/.test(v) || /^[a-z]{3,14}$/.test(v) ? v : fallback;
  if (providerId === "rime") return /^[a-z]{3,14}$/i.test(v) ? v : fallback;
  return v;
}

function builders() {
  return {
    "google-ai-studio": (p, o) => {
      const rawModel = typeof o.model === "string" ? o.model.trim().replace(/^google-ai-studio\//i, "") : "";
      // Les modèles TTS 2.5 ont leur quota épuisé : on bascule sur le TTS 3.8 encore disponible.
      const requested = /tts/i.test(rawModel) ? rawModel : "";
      const modelId = requested && !/2\.5-(flash|pro)-preview-tts/i.test(requested)
        ? requested
        : "gemini-3.8-flash-tts";
      const voiceName = safeVoice("google-ai-studio", o.voice, p.api.voiceDefault || "Kore");
      return {
        url: `${p.api.baseUrl}/v1beta/models/${encodeURIComponent(modelId)}:generateContent`,
        options: {
          method: "POST",
          headers: {
            "x-goog-api-key": o.key,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: o.text }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
            },
          }),
        },
      };
    },

    elevenlabs: (p, o) => {
      const voiceId = safeVoice("elevenlabs", o.voice, p.api.voiceDefault);
      const rawModel = typeof o.model === "string" ? o.model.trim() : "";
      const modelId = /^eleven_[a-z0-9_]+$/i.test(rawModel) ? rawModel : "eleven_multilingual_v2";
      return {
        url: p.api.baseUrl + p.api.ttsPath.replace("{voice_id}", voiceId),
        options: {
          method: "POST",
          headers: {
            "xi-api-key": o.key,
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
          },
          body: JSON.stringify({
            text: o.text,
            model_id: modelId,
          }),
        },
      };
    },

    cartesia: (p, o) => ({
      url: p.api.baseUrl + p.api.ttsPath,
      options: {
        method: "POST",
        headers: {
          Authorization: `Bearer ${o.key}`,
          "Cartesia-Sonic-Version": SONIC_VERSION,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          model_id: /^sonic/i.test(String(o.model || "")) ? o.model : "sonic-3",
          transcript_text: o.text,
          voice: { mode: "id", id: safeVoice("cartesia", o.voice, p.api.voiceDefault) },
          output_format: { container: "mp3", encoding: "mp3", sample_rate: 44100 },
        }),
      },
    }),

    rime: (p, o) => ({
      url: p.api.baseUrl + p.api.ttsPath,
      options: {
        method: "POST",
        headers: {
          Authorization: `Bearer ${o.key}`,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          speaker: safeVoice("rime", o.voice, p.api.voiceDefault),
          text: o.text,
          modelId: /^(mist|arcana)/i.test(String(o.model || "")) ? o.model : "mist",
        }),
      },
    }),

    "fish-audio": (p, o) => {
      const refId = safeVoice("fish-audio", o.voice, "");
      return {
        url: p.api.baseUrl + p.api.ttsPath,
        options: {
          method: "POST",
          headers: {
            Authorization: `Bearer ${o.key}`,
            Referer: "https://fish.audio",
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
          },
          body: JSON.stringify({
            text: o.text,
            format: "mp3",
            mp3_bitrate: 128,
            normalize: true,
            latency: "normal",
            ...(refId ? { reference_id: refId } : {}),
          }),
        },
      };
    },

    deepgram: (p, o) => {
      const voice = safeVoice("deepgram", o.voice, p.api.voiceDefault);
      return {
        url: `${p.api.baseUrl}/v1/speak?model=${encodeURIComponent(voice)}&encoding=mp3`,
        options: {
          method: "POST",
          headers: {
            Authorization: `Token ${o.key}`,
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
          },
          body: JSON.stringify({ text: o.text }),
        },
      };
    },

    "google-cloud-tts": (p, o) => {
      const voice = safeVoice("google-cloud-tts", o.voice, p.api.voiceDefault);
      return {
        url: p.api.baseUrl + p.api.ttsPath,
        options: {
          method: "POST",
          headers: {
            "X-goog-api-key": o.key,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            input: { text: o.text },
            voice: {
              languageCode: voice.split("-").slice(0, 2).join("-"),
              name: voice,
            },
            audioConfig: { audioEncoding: "MP3" },
          }),
        },
      };
    },

    "azure-speech": (p, o) => {
      const voice = safeVoice("azure-speech", o.voice, p.api.voiceDefault);
      const ssml =
        `<speak version='1.0' xml:lang='fr-FR'><voice name='${voice}'>` +
        String(o.text).replace(/[<>&]/g, "") + `</voice></speak>`;
      return {
        url: p.api.baseUrl + p.api.ttsPath,
        options: {
          method: "POST",
          headers: {
            "Ocp-Apim-Subscription-Key": o.key,
            "Content-Type": "application/ssml+xml",
            "X-Microsoft-OutputFormat": "audio-16khz-128kbitrate-mono-mp3",
            "User-Agent": "FreeVoiceAPI/1.0",
          },
          body: ssml,
        },
      };
    },

    murf: (p, o) => ({
      url: p.api.baseUrl + p.api.ttsPath,
      options: {
        method: "POST",
        headers: {
          "api-key": o.key,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          voiceId: safeVoice("murf", o.voice, p.api.voiceDefault),
          text: o.text,
          format: "MP3",
          rate: 0,
          pitch: 0,
        }),
      },
    }),

    hume: (p, o) => ({
      url: p.api.baseUrl + p.api.ttsPath,
      options: {
        method: "POST",
        headers: {
          "X-Hume-Api-Key": o.key,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({ utterances: [{ text: o.text }] }),
      },
    }),

    sarvam: (p, o) => {
      const v = safeVoice("sarvam", o.voice, "");
      const lang = /^[a-z]{2}-[A-Z]{2}$/.test(v) ? v : "hi-IN";
      const speaker = v && !v.includes("-") ? v : p.api.voiceDefault;
      return {
        url: p.api.baseUrl + p.api.ttsPath,
        options: {
          method: "POST",
          headers: {
            "api-subscription-key": o.key,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            text: o.text,
            target_language_code: lang,
            speaker,
            model: "bulbul:v3",
          }),
        },
      };
    },
  };
}

/** Encapsule un buffer PCM 16-bit mono en WAV standard lisible par tous les lecteurs. */
function pcmToWav(pcm, sampleRate = 24000, channels = 1, bitsPerSample = 16) {
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Extrait un buffer audio d'une réponse (octets bruts, base64 JSON, ou URL). */
async function extractAudio(res) {
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (ct.startsWith("audio/") || ct.includes("octet-stream") || ct.includes("mpeg")) {
    return { buffer: Buffer.from(await res.arrayBuffer()), contentType: ct.split(";")[0] || "audio/mpeg" };
  }
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = null; }
  if (json) {
    // Google AI Studio (Gemini TTS) : candidates[0].content.parts[*].inlineData
    const parts = json?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
      const audioPart = parts.find((pt) => pt && pt.inlineData && pt.inlineData.data);
      if (audioPart) {
        const raw = Buffer.from(audioPart.inlineData.data, "base64");
        const mime = String(audioPart.inlineData.mimeType || "audio/L16;rate=24000").toLowerCase();
        if (mime.includes("l16") || mime.includes("pcm")) {
          const rateMatch = mime.match(/rate=(\d+)/);
          const rate = rateMatch ? Number(rateMatch[1]) : 24000;
          return { buffer: pcmToWav(raw, rate, 1, 16), contentType: "audio/wav" };
        }
        return { buffer: raw, contentType: mime.split(";")[0] || "audio/wav" };
      }
    }
    if (json.audioContent) return { buffer: Buffer.from(json.audioContent, "base64"), contentType: "audio/mpeg" };         // Google Cloud
    if (Array.isArray(json.audios) && json.audios[0]) return { buffer: Buffer.from(json.audios[0], "base64"), contentType: "audio/wav" }; // Sarvam
    const url = json.audioFile || json.audio_url || json.url || json.audioStreamUrl; // Murf & co
    if (url && typeof url === "string" && url.startsWith("http")) {
      const dl = await fetch(url);
      if (!dl.ok) throw new Error(`Téléchargement audio HTTP ${dl.status}`);
      return { buffer: Buffer.from(await dl.arrayBuffer()), contentType: dl.headers.get("content-type") || "audio/mpeg" };
    }
  }
  throw new Error("Réponse sans audio exploitable : " + text.slice(0, 200));
}

/**
 * Envoie une requête TTS au fournisseur.
 * @returns {{ok: boolean, status: number, buffer?: Buffer, contentType?: string, error?: string}}
 */
async function forwardTts(provider, { key, text, voice, model }) {
  const build = builders()[provider.id];
  if (!build) return { ok: false, status: 0, error: "Constructeur indisponible pour " + provider.id };
  if (!provider.api.routable) return { ok: false, status: 0, error: provider.api.notRoutableReason || "Non routable" };

  const { url, options } = build(provider, { key, text, voice, model });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) {
      const body = (await res.text().catch(() => "")).slice(0, 300);
      return { ok: false, status: res.status, error: `HTTP ${res.status} — ${body}` };
    }
    const extracted = await extractAudio(res);
    return {
      ok: true,
      status: res.status,
      buffer: extracted.buffer,
      contentType: extracted.contentType || res.headers.get("content-type") || "audio/mpeg",
    };
  } catch (e) {
    return { ok: false, status: 0, error: e.name === "AbortError" ? "Délai dépassi (45 s)" : e.message };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { forwardTts };
