// Optional HeadAudio adapter for Gemini's OUTPUT audio, never the microphone.
// HeadAudio 1.1.0, MIT; see vendor/headaudio/LICENSE.txt. Its bundled model
// was trained on English synthetic speech, so French is experimental.
const VOWELS = ['viseme_aa', 'viseme_E', 'viseme_I', 'viseme_O', 'viseme_U', 'viseme_PP', 'viseme_FF'];
const EXTRA = { viseme_SS: 'SS', viseme_TH: 'TH', viseme_DD: 'DD', viseme_kk: 'kk', viseme_nn: 'nn', viseme_RR: 'RR', viseme_CH: 'CH' };
const UNIT = v => typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;

export function mapLiveVisemes(values = {}, envelope = 1) {
  const level = UNIT(envelope);
  const normalized = key => UNIT((values[key] || 0) / (key === 'viseme_PP' || key === 'viseme_FF' ? 0.75 : 0.65));
  const targets = VOWELS.map(key => normalized(key) * level);
  const extra = Object.fromEntries(Object.entries(EXTRA).map(([key, name]) => [name, normalized(key) * level]));
  return { targets, extra };
}

// Extending a streaming transcript must not move the playhead forward. Gemini
// may deliver text asynchronously and its length is not an audio timecode.
export function preserveLiveCursor(cursor, newLength) {
  const length = Math.max(0, Number(newLength) || 0);
  return length ? Math.max(0, Math.min(length - 0.000001, Number(cursor) || 0)) : 0;
}

export async function createLiveAudioDetector({ context, input, isCurrent = () => true, onFailure = () => {}, loadClass } = {}) {
  if (!context?.audioWorklet?.addModule || !input?.connect) throw new Error('AudioWorklet indisponible');
  let node = null, closed = false, failed = false, hasPrediction = false;
  const values = Object.create(null);
  const close = () => {
    if (closed) return;
    closed = true;
    try { input.disconnect(node); } catch (_) { /* already disconnected */ }
    try { node?.stop(); } catch (_) {}
    try { node?.disconnect(); } catch (_) {}
    try { node?.port?.close(); } catch (_) {}
    node = null;
  };
  try {
    await context.audioWorklet.addModule(new URL('./vendor/headaudio/headworklet.min.mjs', import.meta.url).href);
    if (!isCurrent()) return null;
    const HeadAudio = loadClass ? await loadClass() : (await import('./vendor/headaudio/headaudio.min.mjs')).HeadAudio;
    if (!isCurrent()) return null;
    node = new HeadAudio(context, { visemeMinMs: 55, visemeRampMs: 65, parameterData: { silMode: 0 } });
    node.onstarted = () => { hasPrediction = true; };
    node.onvalue = (key, value) => { values[key] = value; };
    node.onprocessorerror = () => {
      if (closed) return;
      failed = true;
      close();
      onFailure(new Error('Erreur du processeur audio : retour au mode historique.'));
    };
    await node.loadModel(new URL('./vendor/headaudio/model-en-mixed.bin', import.meta.url).href);
    if (closed || !isCurrent()) { close(); return null; }
    input.connect(node); // parallel analysis only: audio output is unchanged
    return {
      sample(dt, envelope) {
        if (closed || failed || !node || !hasPrediction) return null;
        node.update(Math.max(0, Math.min(100, (Number(dt) || 0) * 1000)));
        return mapLiveVisemes(values, envelope);
      },
      clear() {
        if (closed || !node) return;
        // Flush smoothing as well as the processor's speech state on barge-in.
        node.visemeActive = -1;
        node._visemeSince = 0;
        node.visemeAlphas.fill(0);
        for (const key of Object.keys(values)) delete values[key];
        hasPrediction = false;
        node.stop(); node.start();
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
