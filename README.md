# PortPilot Voice (`portpilot-twilio`)

**Multilingual Maritime Harbor Pilotage, Tidal Under-Keel Clearance (UKC) & Tug Dispatch Voice AI powered by Twilio ConversationRelay**

Live Console Simulation: [https://cocvn157.github.io/portpilot-twilio/](https://cocvn157.github.io/portpilot-twilio/)
Demo Video: [https://cdn.jsdelivr.net/gh/cocvn157/portpilot-twilio@media/portpilot-demo.mp4](https://cdn.jsdelivr.net/gh/cocvn157/portpilot-twilio@media/portpilot-demo.mp4)

![PortPilot Voice Admiralty Nautical Chart Console](demo/screenshot.png)

## Why PortPilot Voice

Deepwater port approaches handle congested ship-bridge VHF traffic across multilingual crews (`en-US`, `vi-VN`, `es-US`). Harbor pilots and Vessel Traffic Service (VTS) desks must calculate dynamic **Under-Keel Clearance (UKC)**, enforce visibility fog-locks, allocate azimuth tugboats by vessel DWT and beam crosswind, and immediately handle propulsion/steering emergencies.

PortPilot Voice bridges incoming ship-bridge calls via **Twilio `<Connect><ConversationRelay>`** into a deterministic maritime clearance engine with sub-second **barge-in interruption (`AbortController`)**, **DTMF routing (`1 / 2 / 3 / 9`)**, and **AIS/Crew PII-redacted Harbourmaster handoff**.

## Core Architecture

1. **Twilio ConversationRelay Webhook (`POST /twiml`)**
   - Returns TwiML `<Response><Connect action=".../handoff"><ConversationRelay url="wss://.../ws/conversation-relay" ttsProvider="Google" transcriptionProvider="Deepgram" interruptible="true" dtmfDetection="true">...</ConversationRelay></Connect></Response>`
   - Configures `<Language>` tracks for `en-US`, `vi-VN`, and `es-US`, plus optional `X-Twilio-Signature` HMAC-SHA1 verification (`VERIFY_TWILIO_SIGNATURE=true`).
2. **Live Relay WebSocket (`WS /ws/conversation-relay`)**
   - `setup`: Initializes vessel profile (`vesselName`, `imoNumber`, `mmsi`, `dwtTonnes`, `staticDraftM`) and harbor sector hydrography (`chartDepthM`, `tideHeightM`, `visibilityNm`, `crosswindKt`, `swellM`).
   - `prompt`: Parses spoken draft/visibility/wind updates and maritime distress terms in `en-US`, `vi-VN`, and `es-US`, then streams tokenized speech frames (`{ type: "text", token, last }`).
   - `interrupt`: Triggers an `AbortController` to halt active TTS token streaming immediately when VTS or the ship bridge barges in.
   - `dtmf`:
     - `1` — Request Harbourmaster override & tug escort review
     - `2` — Read back real-time UKC & tidal height calculation
     - `3` — Verify pilot ladder rigging & anchor clearance
     - `9` — Declare `PAN-PAN` propulsion/steering casualty (`PAN_PAN_TUG_DISPATCH` with 3 emergency azimuth tugs and `end` handoff)
3. **Deterministic Maritime Clearance Engine (`shared/pilotageEngine.ts`)**
   - **UKC Physics:** `UKC = Chart Depth + Tide Height - Static Draft - Squat/Swell`
   - **Minimum UKC Thresholds:** `1.80 m` for `LNG_CARRIER`, `OIL_TANKER`, or `>= 80,000 DWT`; `1.50 m` for standard cargo vessels.
   - **Fog-Lock Rule:** Visibility `< 0.50 nm` restricts deep-draft LNG/ULCS/tanker transits (`ANCHOR_HOLD`).
   - **Tug Allocation:** `1–3` azimuth tugs scaled by DWT tier and `>= 22 kt` beam crosswind; `>= 32 kt` high-freeboard crosswind enforces `ANCHOR_HOLD`.
4. **AIS, Crew Credential & Sat-Phone Redaction (`POST /handoff` & `shared/redaction.ts`)**
   - Masks Inmarsat/Iridium satellite phone numbers (`SAT-***-8442`), masks 9-digit MMSI (`***-***-892`), and redacts crew passport numbers and seafarer CDC/ID tokens before external webhook dispatch, attaching a deterministic `redactionAudit` hash.
5. **Admiralty Nautical Chart Daylight Console (`web/`)**
   - Bundled `@fontsource/ibm-plex-sans` and `@fontsource/ibm-plex-mono`, live SVG Bathymetry & UKC Cross-Section Gauge (`web/components/ChannelUkcGauge.tsx`), interactive hydrographic sliders, live `WS /ws/ops-feed` wire inspector, and Harbourmaster Handoff drawer.
   - Automatically connects to `WS /ws/conversation-relay` when hosted on Node/Render, and runs an identical deterministic simulation in standalone browser mode on GitHub Pages.

## Quick Start

```bash
npm install
npm run typecheck
npm test
npm run build
npm run start
```

Server listens on `http://127.0.0.1:8787` (`PORT` configurable via `.env`). For local Vite hot-reload alongside the API/WS server:

```bash
# Terminal 1
npm run dev:server

# Terminal 2
npm run dev:web
```

## Deploy to Render

1. Connect this repository to Render using [`render.yaml`](render.yaml).
2. Set `PUBLIC_HOST` to your Render domain (for example `portpilot-twilio.onrender.com`).
3. Configure your Twilio Phone Number Voice webhook to `POST https://<your-domain>/twiml`.
4. Optionally enable `VERIFY_TWILIO_SIGNATURE=true` with `TWILIO_AUTH_TOKEN`, or set `LLM_PROVIDER=gemini` with `GEMINI_API_KEY`.

## Project Structure

- `shared/protocol.ts` — ConversationRelay & maritime telemetry TypeScript contracts
- `shared/pilotageEngine.ts` — UKC hydrographic physics, fog/wind rules, tug allocation, multilingual `PilotageSession`
- `shared/maritimeScenarios.ts` — Harbor sector hydrography & 6 bridge call presets (`en-US`, `vi-VN`, `es-US`)
- `shared/redaction.ts` — Crew passport, seafarer ID, MMSI, and satellite callback redaction + audit
- `server/twiml.ts` — ConversationRelay TwiML builder, XML escaping, Twilio HMAC-SHA1 verification
- `server/index.ts` — Express + `ws` ConversationRelay server, `/twiml`, `/handoff`, `/api/telemetry`, `/health`
- `web/` — Admiralty Nautical Chart Daylight UI & SVG Bathymetry UKC Gauge
- `tests/` — 57 Vitest unit and live loopback HTTP/WebSocket integration tests

## License

MIT License — 2026 Luu Quoc Trung (`@cocvn157`)
