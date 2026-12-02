# Sarra Project To-Do List

Based on context.md reference (updated 29/11/2026) and current project state.

---

## ✅ COMPLETED (Done)

### Architecture & Rendering
- [x] VRM 1.0 rendering with 70 blendshapes (`frameAvatar`)
- [x] Cinéma rendering: ACESFilmic, sRGB, MSAA, PCFSoft, IBL RoomEnvironment/PMREM, 3 lumières, roughness plancher
- [x] Transparency: `alpha:true`, `clearAlpha 0`, `scene.background === null`

### Electron Overlay
- [x] Full-screen transparent overlay, always-on-top
- [x] No borders/shadows, skipTaskbar
- [x] Click-through implementation (CSS + `setIgnoreMouseEvents`)
- [x] Drag/resize functionality (min 200×200, grab cursor, nwse-resize bottom-right)

### Audio & Voice
- [x] Anchor microphone (`#mic-btn`) at bottom-center, 48×48, follows drag/resize
- [x] Voice recognition: Web Speech API `fr-FR` with fallback
- [x] Direct conversation: `askSarraDirect()` → Gemini REST → `speakWithBestVoice()` → lipsync
- [x] TTS providers: Gemini (Kore default), ElevenLabs, browser fallback
- [x] Modes dégradés: fallback voices if Gemini/TTS fails

### IPC & Controls
- [x] Global shortcuts: Ctrl+Shift+K (settings), Ctrl+Shift+L (interactive lock), Ctrl+Shift+Q (quit)
- [x] Avatar menu (right-click: Settings, Recenter, Reload, Hide, Quit)
- [x] TTS control: speak/stop/restart/status
- [x] STT transcription via unified API

### Settings & UI
- [x] Settings panel v2: 6 tabs, glassmorphism, live sliders, presets, 2000 counter
- [x] Auto/manuelle calibration, memory, factory reset
- [x] Window persistence: `sarra_window_state = {x,y,w,h}`

### AI & Memory
- [x] Memory system: `avatarMemory`, 10 exchanges max, sent in prompt context
- [x] AI Providers: Gemini (default), Groq (Llama 3.3 70B), OpenRouter
- [x] Unified API system with dynamic provider selection
- [x] Screen vision: ON/OFF, capture & analyze

### Security & CSP
- [x] preload/CSP protection, navigation restricted, no Node in renderer
- [x] `X-Sarra-Client` header preserved on backend calls
- [x] `apiVersion:'v1beta'` maintained

### Validation & Reference
- [x] Reference validation commands (`npm run build`, `npm run dev`, `npm run electron-dev`)
- [x] Healthcheck: `GET /api/health` with `X-Sarra-Client` header
- [x] Demo mode: Direct Gemini calls, disabled badge/health-check, 8s timeout

---

## ⚠️ PARTIAL / NEEDS ATTENTION

### Click-through Implementation
- [⚠️] **Partial** - CSS `pointer-events:none` on `html/body`, `auto` on avatar/micro/panneau
- [⚠️] Missing: Proper `setIgnoreMouseEvents` with hit-test cursor monitoring
- [⚠️] System click-through incomplete (CSS only per rules)

### Backend API
- [⚠️] **Removed in demo mode** - `server.js` kept but not required for demo
- [⚠️] Health-check/badge disabled in demo mode
- [⚠️] Decision needed: keep demo mode or re-enable full backend

### Known Limitations (from rules)
- [⚠️] Click-through system incomplete (CSS only)
- [⚠️] Web Speech API depends on Electron/OS
- [⚠️] API keys in plain text in `localStorage` (not migrated to `electron-store`/`safeStorage`)

---

## 📋 RÈGLES NON NÉGOCIABLES (10 rules - TOUJOURS RESPECTER)

These must always be preserved in any new code:

1. ✅ Never modify: `buildVisemeTrack`, `applyMouthMorphs`, `startThinking`, `updateIdleAnimation`, `frameAvatar`
2. ✅ Never touch renderer/environment: `alpha:true`, `background:null`, ACES, sRGB, PMREM/RoomEnvironment
3. ✅ Never modify `main.js`, `preload.cjs` nor CSP without explicit validation
4. ✅ Never disable IPC routing via `window.sarraAPI` nor reintroduce `nodeIntegration`/`contextIsolation:false`
5. ✅ Never exceed 10 exchanges in `avatarMemory` without test
6. ✅ Always conserve `X-Sarra-Client` on optional backend calls and `apiVersion:'v1beta'` SDK
7. ✅ Always conserve `apiKey`/`emoAngry` mapping for runtime (voice, idle, directives)
8. ✅ Always use `resolveModel()` backend and whitelist frontend for models
9. ✅ Keep background transparent + window always-on-top
10. ✅ Any new panel option must be persisted in `localStorage` with consistent default (Gemini by default)

---

## 🔄 SUGGESTIONS D'AMÉLIORATIONS (Backlog)

### Priority High
1. **Complete click-through** - Implement proper `setIgnoreMouseEvents` with hit-test cursor monitoring (hitTestWatcher)
2. **Secure API keys** - Migrate from plain `localStorage` to encrypted storage (`electron-store`/`safeStorage`)
3. **Backend API decision** - Finalize: demo mode without backend, or re-enable full `server.js` with health checks

### Priority Medium
4. **Web Speech API compatibility** - Test across different OS/Electron versions
5. **Rule validations** - Ensure any new code follows the 10 non-negotiable rules
6. **Documentation updates** - Keep `context.md` in sync with actual implementation

### Priority Low
7. **Enhanced error handling** - Better error messages and fallback chains
8. **Additional TTS voices** - Add more voice options across providers
9. **VRM model candidates** - Support more default VRM files beyond `sarra7.vrm`, `sarra7c.vrm`
10. **Performance optimization** - Reduce latency in STT/TTS cascade

---

## 📊 PROJECT STATUS SUMMARY

- **Completion**: ~90% of core features implemented and functional
- **Core Features Working**: VRM rendering, cinema rendering, transparency, overlay, microphone, voice recognition, direct conversation, TTS, settings panel, memory, AI providers, security/CSP, validation
- **Main Areas Needing Attention**: Click-through implementation details, backend API status (demo vs full), API key security
- **Rules Compliance**: 10/10 non-negotiable rules currently respected

---

*Generated from context.md reference (updated 29/11/2026) based on sources: main.js, preload.cjs, server.js, index.html, index.mjs, package.json, vite.config.js, start.bat, scripts/stt_faster_whisper.py, scripts/tts_piper.py*