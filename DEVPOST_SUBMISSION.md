# Devpost Submission Draft — PortPilot Voice

- **Project Name:** PortPilot Voice
- **Tagline:** Multilingual Twilio ConversationRelay harbor pilotage agent with real-time Under-Keel Clearance (UKC) physics, barge-in interruption, and AIS/crew-redacted Harbourmaster dispatch.
- **Track:** Track 1: The Voice AI Agent
- **GitHub Repository:** `https://github.com/cocvn157/portpilot-twilio`
- **Live Interactive Demo (GitHub Pages):** `https://cocvn157.github.io/portpilot-twilio/`
- **Demo Video (1280x720 MP4):** `https://cdn.jsdelivr.net/gh/cocvn157/portpilot-twilio@media/portpilot-demo.mp4`

## Inspiration

Commercial ports and deepwater channels handle thousands of vessel movements under shifting tides, dense sea fog, and gusting crosswinds. Ship-bridge officers and local harbor pilots frequently coordinate across multiple languages (`en-US`, `vi-VN`, `es-US`) over noisy VHF/satellite voice channels where a misheard draft or delayed tug allocation can risk grounding. We built **PortPilot Voice** to bring deterministic maritime engineering and instant voice barge-in to Twilio ConversationRelay.

## What It Does

1. **Answers Bridge Calls via Twilio `<Connect><ConversationRelay>` (`POST /twiml`)**: Supports `en-US`, `vi-VN`, and `es-US` with Google TTS + Deepgram transcription, `interruptible="true"`, and `dtmfDetection="true"`.
2. **Computes Real-Time Hydrographic UKC Physics (`WS /ws/conversation-relay`)**: Evaluates `UKC = Chart Depth + Tide Height - Vessel Draft - Squat/Swell`, enforces fog-lock (`< 0.50 nm`) for deep-draft LNG/container/tanker vessels, allocates `1–3` azimuth tugs by DWT & crosswind knots, and transitions between `CLEARED_FOR_BERTH`, `ANCHOR_HOLD`, and `PAN_PAN_TUG_DISPATCH`.
3. **Supports Immediate VTS / Bridge Barge-In (`interrupt` + `AbortController`)**: Aborts active TTS token streaming mid-sentence when port traffic control or the bridge captain interrupts.
4. **Routes Maritime DTMF Channels (`1 / 2 / 3 / 9`)**:
   - `1`: Harbourmaster override & tug escort request
   - `2`: Live UKC & tidal margin readout
   - `3`: Pilot ladder & anchor clearance verification
   - `9`: Immediate `PAN-PAN` propulsion/steering casualty dispatch (3 emergency tugs + `<Dial>` handoff)
5. **Protects Seafarer & AIS Privacy (`POST /handoff`)**: Redacts crew passports, seafarer CDC IDs, satellite callback numbers, and MMSI digits before emitting the structured Harbourmaster JSON webhook and TwiML handoff.

## How We Built It

- **Backend (`server/` + `shared/`):** Node.js, TypeScript, Express, and `ws` implementing Twilio ConversationRelay webhooks, HMAC-SHA1 signature verification, deterministic maritime UKC engine (with optional Gemini BYO-LLM phrasing), and `AbortController` token streaming.
- **Frontend (`web/`):** React 19, Vite, Lucide icons, bundled IBM Plex Sans & IBM Plex Mono fonts, and a custom SVG Admiralty Bathymetry & UKC Cross-Section Gauge.
- **Testing:** 57 Vitest unit and live loopback WebSocket/HTTP integration tests covering UKC boundary physics, fog/wind hold rules, multilingual DTMF/prompt handling, `AbortController` barge-in, Twilio signature checks, and PII redaction.

## Built With

- Twilio Voice & ConversationRelay (`<Connect><ConversationRelay>`)
- TypeScript, Node.js, Express, `ws`
- React 19, Vite, SVG Admiralty Charts, Vitest
