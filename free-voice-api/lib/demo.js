"use strict";
/* Générateur d'audio de démonstration (WAV PCM 16 bits) — utilisé quand aucune
   clé API n'est configurée : le routeur montre sa décision de routage sans
   consommer de quota réel. */
const SAMPLE_RATE = 22050;

function tone(freq, durationMs, amplitude = 0.22) {
  const n = Math.floor((SAMPLE_RATE * durationMs) / 1000);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    const envelope = Math.min(1, i / 400) * Math.min(1, (n - i) / 1200);
    samples[i] = Math.sin(2 * Math.PI * freq * t) * amplitude * envelope;
  }
  return samples;
}

function concat(parts) {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

function toWav(floatSamples) {
  const n = floatSamples.length;
  const buffer = Buffer.alloc(44 + n * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + n * 2, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);           // PCM
  buffer.writeUInt16LE(1, 22);           // mono
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, floatSamples[i]));
    buffer.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buffer;
}

/** Mélodie douce « blip » de démonstration, longueur proportionnelle au texte. */
function generateDemoWav(text = "") {
  const base = [523.25, 659.25, 783.99, 659.25, 523.25]; // do mi sol mi do
  const reps = Math.max(1, Math.min(6, Math.ceil((text.length || 40) / 80)));
  const parts = [];
  for (let r = 0; r < reps; r++) {
    for (const f of base) {
      parts.push(tone(f, 120));
      parts.push(new Float32Array(Math.floor(SAMPLE_RATE * 0.03)));
    }
    parts.push(new Float32Array(Math.floor(SAMPLE_RATE * 0.12)));
  }
  return toWav(concat(parts));
}

module.exports = { generateDemoWav };
