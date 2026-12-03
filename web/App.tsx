import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Anchor,
  Compass,
  Eye,
  FileJson,
  MicOff,
  Navigation,
  PhoneCall,
  Radio,
  RotateCcw,
  Send,
  ShieldCheck,
  Ship,
  Wind,
  X
} from "lucide-react";
import {
  BRIDGE_SCENARIOS,
  HARBOR_SECTORS,
  LANGUAGE_LABELS,
  type BridgeScenarioPreset
} from "../shared/maritimeScenarios.js";
import {
  getDefaultConditions,
  getDefaultVessel,
  PilotageSession
} from "../shared/pilotageEngine.js";
import { sanitizeHandoffPacket } from "../shared/redaction.js";
import type {
  HandoffPayload,
  HydrographicConditions,
  IncomingRelayMessage,
  OutgoingRelayMessage,
  PilotageCallReceipt,
  PilotageStatus,
  SupportedLanguage,
  VesselProfile,
  WireFrameEvent
} from "../shared/protocol.js";
import { ChannelUkcGauge } from "./components/ChannelUkcGauge.js";
import { VoiceActivityBar } from "./components/VoiceActivityBar.js";

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "00:00:00.000";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${ms}`;
}

function statusPillClass(status: PilotageStatus): string {
  if (status === "PAN_PAN_TUG_DISPATCH") return "status-pill emergency";
  if (status === "ANCHOR_HOLD") return "status-pill hold";
  return "status-pill cleared";
}

const DTMF_CHANNELS = [
  { digit: "1", label: "Harbourmaster", emergency: false },
  { digit: "2", label: "UKC margin", emergency: false },
  { digit: "3", label: "Pilot ladder", emergency: false },
  { digit: "9", label: "PAN-PAN alert", emergency: true }
];

function buildLocalHandoffTwiml(handoff: HandoffPayload): string {
  if (handoff.status === "PAN_PAN_TUG_DISPATCH") {
    return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Say voice="alice">Priority PAN-PAN tug dispatch for ${handoff.vesselName}. ${handoff.tugsAssigned} emergency azimuth tugs are en route. Connecting bridge immediately to Harbourmaster Command.</Say>\n  <Dial>+18005550199</Dial>\n</Response>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Say voice="alice">Connecting ${handoff.status.replace(/_/g, " ")} pilotage packet for ${handoff.vesselName}, berth ${handoff.assignedBerth}, with ${handoff.tugsAssigned} tugs assigned to the duty Harbourmaster.</Say>\n  <Dial>+18005550199</Dial>\n</Response>`;
}

export default function App() {
  const initialScenario = BRIDGE_SCENARIOS[0];
  const [serverAvailable, setServerAvailable] = useState(false);
  const [language, setLanguage] = useState<SupportedLanguage>(initialScenario.language);
  const [activeScenarioId, setActiveScenarioId] = useState<string>(initialScenario.id);
  const [utteranceInput, setUtteranceInput] = useState<string>(initialScenario.prompt);
  const [receipt, setReceipt] = useState<PilotageCallReceipt>(() =>
    new PilotageSession().getReceipt()
  );
  const [wireEvents, setWireEvents] = useState<WireFrameEvent[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamBuffer, setStreamBuffer] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [handoffPacket, setHandoffPacket] = useState<HandoffPayload | null>(null);
  const [handoffTwiml, setHandoffTwiml] = useState<string>("");
  const [handoffStatusNote, setHandoffStatusNote] = useState<string>("");

  const wsRef = useRef<WebSocket | null>(null);
  const simSessionRef = useRef<PilotageSession>(new PilotageSession());
  const simAbortRef = useRef<AbortController | null>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const rawCallerRef = useRef<string>(initialScenario.callerPhone);

  useEffect(() => {
    if (transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  }, [receipt.transcript.length, streamBuffer]);

  const pushWireEvent = useCallback((evt: WireFrameEvent) => {
    setWireEvents((prev) => [evt, ...prev].slice(0, 40));
  }, []);

  const initSession = useCallback(
    async (
      scenario: BridgeScenarioPreset,
      targetLang: SupportedLanguage,
      tryServer: boolean
    ) => {
      if (simAbortRef.current) {
        simAbortRef.current.abort();
        simAbortRef.current = null;
      }
      setIsStreaming(false);
      setStreamBuffer("");
      setHandoffPacket(null);
      setHandoffTwiml("");
      setHandoffStatusNote("");
      setWireEvents([]);

      rawCallerRef.current = scenario.callerPhone;
      const baseCond = getDefaultConditions(scenario.sectorId);
      const mergedCond: HydrographicConditions = {
        ...baseCond,
        ...(scenario.conditionsOverride || {})
      };
      const vessel: VesselProfile = { ...scenario.vessel };

      const callSid = `CA-PP-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
      const setupMsg: IncomingRelayMessage = {
        type: "setup",
        callSid,
        from: scenario.callerPhone,
        to: "+18005550199",
        customParameters: {
          language: targetLang,
          sectorId: mergedCond.sectorId,
          chartDepthM: String(mergedCond.chartDepthM),
          tideHeightM: String(mergedCond.tideHeightM),
          visibilityNm: String(mergedCond.visibilityNm),
          crosswindKt: String(mergedCond.crosswindKt),
          swellM: String(mergedCond.swellM),
          vesselName: vessel.vesselName,
          imoNumber: vessel.imoNumber,
          mmsi: vessel.mmsi,
          vesselClass: vessel.vesselClass,
          dwtTonnes: String(vessel.dwtTonnes),
          staticDraftM: String(vessel.staticDraftM),
          berthRequested: vessel.berthRequested
        }
      };

      if (tryServer) {
        if (wsRef.current) {
          wsRef.current.close();
          wsRef.current = null;
        }
        try {
          const proto = window.location.protocol === "https:" ? "wss" : "ws";
          const ws = new WebSocket(
            `${proto}://${window.location.host}/ws/conversation-relay`
          );
          wsRef.current = ws;

          ws.onopen = () => {
            ws.send(JSON.stringify(setupMsg));
          };

          ws.onmessage = (ev) => {
            const frame = JSON.parse(ev.data as string) as OutgoingRelayMessage;
            if (frame.type === "text") {
              setIsStreaming(!frame.last);
              setStreamBuffer((prev) => (frame.last ? "" : prev + frame.token));
              if (frame.last) {
                fetch(`/api/calls`)
                  .then((r) => r.json())
                  .then((data: { calls?: PilotageCallReceipt[] }) => {
                    const match = data.calls?.find((c) => c.callSid === callSid);
                    if (match) setReceipt(match);
                  })
                  .catch(() => {});
              }
            } else if (frame.type === "end" && frame.handoffData) {
              try {
                const parsed = JSON.parse(frame.handoffData) as Omit<
                  HandoffPayload,
                  "redactionAudit"
                >;
                const redacted = sanitizeHandoffPacket(parsed, rawCallerRef.current);
                setHandoffPacket(redacted);
                setHandoffTwiml(buildLocalHandoffTwiml(redacted));
              } catch {
                // ignore malformed handoff JSON
              }
            }
          };

          ws.onerror = () => {
            setServerAvailable(false);
          };
        } catch {
          setServerAvailable(false);
        }
      }

      const sim = new PilotageSession();
      simSessionRef.current = sim;
      const out = await sim.handleMessage(setupMsg);
      setReceipt(out.receipt);
      if (!tryServer) {
        for (const evt of out.events) pushWireEvent(evt);
      }
    },
    [pushWireEvent]
  );

  useEffect(() => {
    let cancelled = false;
    fetch("/health")
      .then((r) => r.json())
      .then((data: { ok?: boolean; service?: string }) => {
        if (cancelled) return;
        const live = Boolean(data?.ok && data?.service === "portpilot-twilio");
        setServerAvailable(live);
        initSession(initialScenario, initialScenario.language, live);
      })
      .catch(() => {
        if (cancelled) return;
        setServerAvailable(false);
        initSession(initialScenario, initialScenario.language, false);
      });

    return () => {
      cancelled = true;
    };
  }, [initSession, initialScenario]);

  useEffect(() => {
    if (!serverAvailable) return;
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const opsWs = new WebSocket(`${proto}://${window.location.host}/ws/ops-feed`);
    opsWs.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data as string) as {
          type: "wire" | "receipt";
          event?: WireFrameEvent;
          receipt?: PilotageCallReceipt;
        };
        if (msg.type === "wire" && msg.event) {
          pushWireEvent(msg.event);
        }
        if (msg.type === "receipt" && msg.receipt) {
          setReceipt(msg.receipt);
        }
      } catch {
        // ignore
      }
    };
    return () => opsWs.close();
  }, [serverAvailable, pushWireEvent]);

  const sendRelayMessage = useCallback(
    async (msg: IncomingRelayMessage) => {
      if (msg.type === "interrupt") {
        if (simAbortRef.current) {
          simAbortRef.current.abort();
          simAbortRef.current = null;
        }
        setIsStreaming(false);
        setStreamBuffer("");
      }

      if (serverAvailable && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify(msg));
        return;
      }

      const sim = simSessionRef.current;
      const out = await sim.handleMessage(msg);
      setReceipt(out.receipt);
      for (const evt of out.events) pushWireEvent(evt);

      if (out.tokens.length > 0) {
        if (simAbortRef.current) simAbortRef.current.abort();
        const controller = new AbortController();
        simAbortRef.current = controller;
        setIsStreaming(true);
        setStreamBuffer("");

        for (let i = 0; i < out.tokens.length; i++) {
          if (controller.signal.aborted) break;
          const tok = out.tokens[i];
          const isLast = i === out.tokens.length - 1;
          setStreamBuffer((prev) => prev + tok);
          if (!isLast) {
            await new Promise<void>((resolve) => {
              const t = setTimeout(resolve, 18);
              controller.signal.addEventListener(
                "abort",
                () => {
                  clearTimeout(t);
                  resolve();
                },
                { once: true }
              );
            });
          }
        }

        if (!controller.signal.aborted) {
          setIsStreaming(false);
          setStreamBuffer("");
        }
      }

      if (out.endCall && out.handoff) {
        const redacted = sanitizeHandoffPacket(out.handoff, rawCallerRef.current);
        setHandoffPacket(redacted);
        setHandoffTwiml(buildLocalHandoffTwiml(redacted));
      }
    },
    [serverAvailable, pushWireEvent]
  );

  const handleSelectScenario = (scenario: BridgeScenarioPreset) => {
    setActiveScenarioId(scenario.id);
    setLanguage(scenario.language);
    setUtteranceInput(scenario.prompt);
    initSession(scenario, scenario.language, serverAvailable);
  };

  const handleLanguageChange = (nextLang: SupportedLanguage) => {
    setLanguage(nextLang);
    const currentScenario =
      BRIDGE_SCENARIOS.find((s) => s.id === activeScenarioId) || initialScenario;
    initSession(currentScenario, nextLang, serverAvailable);
  };

  const handleSectorChange = (sectorId: string) => {
    const sector = HARBOR_SECTORS.find((s) => s.sectorId === sectorId);
    if (!sector) return;
    handleTelemetryPatch({ ...sector }, undefined);
  };

  const handleTelemetryPatch = async (
    condPatch?: Partial<HydrographicConditions>,
    vesselPatch?: Partial<VesselProfile>
  ) => {
    const nextReceipt = simSessionRef.current.updateTelemetry(condPatch, vesselPatch);
    setReceipt(nextReceipt);

    if (serverAvailable) {
      fetch("/api/telemetry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          callSid: receipt.callSid,
          conditions: condPatch,
          vessel: vesselPatch
        })
      })
        .then((r) => r.json())
        .then((data: { ok?: boolean; receipt?: PilotageCallReceipt }) => {
          if (data.ok && data.receipt) setReceipt(data.receipt);
        })
        .catch(() => {});
    }
  };

  const handleSubmitPrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = utteranceInput.trim();
    if (!text) return;
    await sendRelayMessage({
      type: "prompt",
      voicePrompt: text,
      lang: language
    });
  };

  const handleInterrupt = async () => {
    await sendRelayMessage({
      type: "interrupt",
      utteranceUntilInterrupt: streamBuffer,
      durationUntilInterruptMs: 420
    });
  };

  const handleDtmf = async (digit: string) => {
    await sendRelayMessage({
      type: "dtmf",
      digit
    });
  };

  const handleDispatchHandoff = async () => {
    setDrawerOpen(true);
    const pending = simSessionRef.current.buildPendingHandoff();

    if (serverAvailable) {
      try {
        const res = await fetch("/handoff?format=json", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json"
          },
          body: JSON.stringify({
            CallSid: receipt.callSid,
            From: rawCallerRef.current,
            language,
            HandoffData: JSON.stringify(pending)
          })
        });
        if (res.ok) {
          const data = (await res.json()) as {
            handoffPacket: HandoffPayload;
            twiml: string;
            webhookDispatched: boolean;
          };
          setHandoffPacket(data.handoffPacket);
          setHandoffTwiml(data.twiml);
          setHandoffStatusNote(
            data.webhookDispatched
              ? "Dispatched to configured Harbourmaster webhook"
              : "Validated & redacted via live POST /handoff endpoint"
          );
          return;
        }
      } catch {
        // Fallback to local redaction
      }
    }

    const sanitized = sanitizeHandoffPacket(pending, rawCallerRef.current);
    setHandoffPacket(sanitized);
    setHandoffTwiml(buildLocalHandoffTwiml(sanitized));
    setHandoffStatusNote("Redacted and verified in standalone browser simulation");
  };

  const activeScenario = useMemo(
    () => BRIDGE_SCENARIOS.find((s) => s.id === activeScenarioId) || initialScenario,
    [activeScenarioId, initialScenario]
  );

  const { assessment, conditions, vessel } = receipt;

  return (
    <div className="app-shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark" aria-hidden="true">
            <Anchor size={18} strokeWidth={1.5} />
          </div>
          <div>
            <h1 className="brand-title">PortPilot Voice</h1>
            <div className="brand-subtitle">
              Twilio ConversationRelay harbor pilotage, tidal UKC &amp; tug dispatch
            </div>
          </div>
        </div>

        <div className="topbar-controls">
          <div className="conn-badge" title="Relay runtime connection mode">
            <span className={`conn-dot ${serverAvailable ? "live" : ""}`} />
            <span>{serverAvailable ? "Live WS Relay" : "Standalone Sim"}</span>
          </div>

          <select
            aria-label="Harbor sector"
            className="select-control"
            value={conditions.sectorId}
            onChange={(e) => handleSectorChange(e.target.value)}
          >
            {HARBOR_SECTORS.map((sector) => (
              <option key={sector.sectorId} value={sector.sectorId}>
                {sector.sectorName}
              </option>
            ))}
          </select>

          <select
            aria-label="Bridge radio language"
            className="select-control"
            value={language}
            onChange={(e) => handleLanguageChange(e.target.value as SupportedLanguage)}
          >
            {(Object.keys(LANGUAGE_LABELS) as SupportedLanguage[]).map((code) => (
              <option key={code} value={code}>
                {LANGUAGE_LABELS[code]}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="btn"
            onClick={() => initSession(activeScenario, language, serverAvailable)}
          >
            <RotateCcw size={16} strokeWidth={1.5} />
            <span>Reset call</span>
          </button>

          <button type="button" className="btn btn-primary" onClick={handleDispatchHandoff}>
            <PhoneCall size={16} strokeWidth={1.5} />
            <span>Harbourmaster handoff</span>
          </button>
        </div>
      </header>

      {/* Main 2-Column Admiralty Workspace */}
      <main className="workspace-grid">
        {/* Left Column: Bathymetry UKC Gauge + Hydrographic Controls + DTMF */}
        <section className="col-stack">
          <div className="card">
            <div className="card-header">
              <div>
                <div className="panel-title">Vessel clearance &amp; hydrographic envelope</div>
                <div className="panel-subtitle">
                  {vessel.vesselName} · IMO {vessel.imoNumber} ·{" "}
                  {vessel.dwtTonnes.toLocaleString("en-US")} DWT · {vessel.berthRequested}
                </div>
              </div>
              <span className={statusPillClass(assessment.status)}>
                {assessment.status === "PAN_PAN_TUG_DISPATCH" ? (
                  <AlertTriangle size={14} strokeWidth={1.5} />
                ) : assessment.status === "ANCHOR_HOLD" ? (
                  <Compass size={14} strokeWidth={1.5} />
                ) : (
                  <ShieldCheck size={14} strokeWidth={1.5} />
                )}
                <span>{assessment.status}</span>
              </span>
            </div>

            <ChannelUkcGauge
              conditions={conditions}
              vessel={vessel}
              assessment={assessment}
            />

            <div className="metrics-grid">
              <div className="metric-cell">
                <span className="metric-label">Net UKC margin</span>
                <span className="metric-value">{assessment.ukc.netUkcM.toFixed(2)} m</span>
                <span className="metric-note">
                  Min {assessment.ukc.minRequiredUkcM.toFixed(2)} m
                </span>
              </div>
              <div className="metric-cell">
                <span className="metric-label">Azimuth tugs</span>
                <span className="metric-value">{assessment.tugsAssigned}</span>
                <span className="metric-note">Escort assigned</span>
              </div>
              <div className="metric-cell">
                <span className="metric-label">Visibility</span>
                <span className="metric-value">{conditions.visibilityNm.toFixed(2)} nm</span>
                <span className="metric-note">
                  {assessment.fogLocked ? "Below 0.50 nm limit" : "Radar clear"}
                </span>
              </div>
              <div className="metric-cell">
                <span className="metric-label">Crosswind</span>
                <span className="metric-value">{conditions.crosswindKt.toFixed(0)} kt</span>
                <span className="metric-note">
                  {assessment.windRestricted ? "Exceeds 32 kt" : "Within limit"}
                </span>
              </div>
            </div>

            <div className="meta-strip">
              <span className="meta-kv">
                <Navigation size={14} strokeWidth={1.5} />
                Assigned berth: <span className="meta-mono">{assessment.assignedBerth}</span>
              </span>
              <span className="meta-kv">
                <Ship size={14} strokeWidth={1.5} />
                Pilot ladder:{" "}
                <span className="meta-mono">
                  {assessment.pilotLadderVerified ? "Verified" : "Pending"}
                </span>
              </span>
              <span className="meta-kv">
                <Wind size={14} strokeWidth={1.5} />
                Swell: <span className="meta-mono">{conditions.swellM.toFixed(1)} m</span>
              </span>
              <span className="meta-kv">
                <Eye size={14} strokeWidth={1.5} />
                Barge-ins: <span className="meta-mono">{receipt.bargeInCount}</span>
              </span>
            </div>
          </div>

          {/* Scenario Presets & Live Sliders */}
          <div className="card">
            <div className="card-header">
              <div>
                <div className="panel-title">Bridge call scenarios &amp; live chart inputs</div>
                <div className="panel-subtitle">
                  Load a VHF scenario or adjust tidal depth, vessel draft, fog, and crosswind
                </div>
              </div>
            </div>

            <div className="scenario-grid">
              {BRIDGE_SCENARIOS.map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  className={`scenario-btn ${sc.id === activeScenarioId ? "active" : ""}`}
                  onClick={() => handleSelectScenario(sc)}
                >
                  <span className="scenario-name">{sc.label}</span>
                  <span className="scenario-meta">
                    {sc.language} · {sc.vessel.vesselName}
                  </span>
                </button>
              ))}
            </div>

            <div className="sliders-grid">
              <label className="slider-field">
                <span className="slider-label-row">
                  <span>Tide height</span>
                  <span className="slider-val">
                    {conditions.tideHeightM >= 0 ? "+" : ""}
                    {conditions.tideHeightM.toFixed(1)} m
                  </span>
                </span>
                <input
                  type="range"
                  className="range-input"
                  min="-0.5"
                  max="3.5"
                  step="0.1"
                  value={conditions.tideHeightM}
                  onChange={(e) =>
                    handleTelemetryPatch({ tideHeightM: Number(e.target.value) })
                  }
                />
              </label>

              <label className="slider-field">
                <span className="slider-label-row">
                  <span>Vessel static draft</span>
                  <span className="slider-val">{vessel.staticDraftM.toFixed(1)} m</span>
                </span>
                <input
                  type="range"
                  className="range-input"
                  min="8.0"
                  max="16.0"
                  step="0.1"
                  value={vessel.staticDraftM}
                  onChange={(e) =>
                    handleTelemetryPatch(undefined, { staticDraftM: Number(e.target.value) })
                  }
                />
              </label>

              <label className="slider-field">
                <span className="slider-label-row">
                  <span>Channel visibility</span>
                  <span className="slider-val">{conditions.visibilityNm.toFixed(2)} nm</span>
                </span>
                <input
                  type="range"
                  className="range-input"
                  min="0.1"
                  max="5.0"
                  step="0.05"
                  value={conditions.visibilityNm}
                  onChange={(e) =>
                    handleTelemetryPatch({ visibilityNm: Number(e.target.value) })
                  }
                />
              </label>

              <label className="slider-field">
                <span className="slider-label-row">
                  <span>Beam crosswind</span>
                  <span className="slider-val">{conditions.crosswindKt.toFixed(0)} kt</span>
                </span>
                <input
                  type="range"
                  className="range-input"
                  min="0"
                  max="40"
                  step="1"
                  value={conditions.crosswindKt}
                  onChange={(e) =>
                    handleTelemetryPatch({ crosswindKt: Number(e.target.value) })
                  }
                />
              </label>
            </div>
          </div>
        </section>

        {/* Right Column: ConversationRelay Console, DTMF & Wire Log */}
        <section className="col-stack">
          <div className="card">
            <div className="card-header">
              <div>
                <div className="panel-title">ConversationRelay bridge transcript</div>
                <div className="panel-subtitle">
                  CallSid {receipt.callSid} · Caller {receipt.callerMasked}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleInterrupt}
                title="Send ConversationRelay interrupt frame to abort active TTS"
              >
                <MicOff size={16} strokeWidth={1.5} />
                <span>Interrupt AI</span>
              </button>
            </div>

            <VoiceActivityBar
              streaming={isStreaming}
              interrupted={receipt.callState === "interrupted"}
              status={assessment.status}
            />

            <div className="transcript-box" ref={transcriptRef}>
              {receipt.transcript.length === 0 && !streamBuffer && (
                <div className="panel-subtitle">
                  Transmit a bridge VHF message below or trigger a DTMF channel key.
                </div>
              )}

              {receipt.transcript.map((entry) => (
                <div key={entry.id} className={`msg-row ${entry.role}`}>
                  <div className="msg-meta">
                    <span className="msg-role">
                      {entry.role === "bridge"
                        ? "Ship Bridge (VHF)"
                        : entry.role === "pilot"
                          ? "PortPilot AI"
                          : "VTS Control"}
                      {entry.interrupted ? " · Interrupted" : ""}
                    </span>
                    <span>{formatClock(entry.timestamp)}</span>
                  </div>
                  <p className="msg-body">{entry.text}</p>
                </div>
              ))}

              {streamBuffer && (
                <div className="msg-row pilot">
                  <div className="msg-meta">
                    <span className="msg-role">PortPilot AI · Streaming</span>
                    <span>live</span>
                  </div>
                  <p className="msg-body">{streamBuffer}</p>
                </div>
              )}
            </div>

            <form className="composer-form" onSubmit={handleSubmitPrompt}>
              <input
                type="text"
                className="text-input"
                aria-label="Ship bridge VHF prompt"
                placeholder="Report vessel draft, visibility, berth request, or PAN-PAN casualty"
                value={utteranceInput}
                onChange={(e) => setUtteranceInput(e.target.value)}
              />
              <button type="submit" className="btn btn-primary">
                <Send size={16} strokeWidth={1.5} />
                <span>Transmit VHF</span>
              </button>
            </form>

            <div>
              <div className="panel-subtitle" style={{ marginBottom: 8 }}>
                DTMF VHF channel keypad
              </div>
              <div className="dtmf-row">
                {DTMF_CHANNELS.map((item) => (
                  <button
                    key={item.digit}
                    type="button"
                    className={`dtmf-btn ${item.emergency ? "emergency" : ""}`}
                    onClick={() => handleDtmf(item.digit)}
                  >
                    <span className="dtmf-key">DTMF {item.digit}</span>
                    <span className="dtmf-caption">{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <div className="panel-title">ConversationRelay WebSocket wire log</div>
                <div className="panel-subtitle">
                  Live IN / OUT frames for setup, prompt, interrupt, dtmf, and text tokens
                </div>
              </div>
              <Radio size={16} strokeWidth={1.5} color="#64748B" />
            </div>

            <div className="wire-list">
              {wireEvents.map((evt) => (
                <div key={evt.id} className="wire-item">
                  <span className={`wire-dir ${evt.direction}`}>{evt.direction}</span>
                  <span className="wire-type">{evt.eventType}</span>
                  <span className="wire-summary" title={evt.summary}>
                    {evt.summary}
                  </span>
                  <span className="wire-time">{formatClock(evt.timestamp)}</span>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* Harbourmaster & Tug-Dispatch Handoff Drawer */}
      {drawerOpen && (
        <div
          className="drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Harbourmaster and Tug Dispatch Handoff"
        >
          <div className="drawer-panel">
            <div className="card-header">
              <div>
                <div className="panel-title">Harbourmaster &amp; Tug-Dispatch packet</div>
                <div className="panel-subtitle">{handoffStatusNote}</div>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close drawer"
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            </div>

            {handoffPacket && (
              <>
                <div className="audit-grid">
                  <div className="audit-cell">
                    <div className="metric-label">Crew passports redacted</div>
                    <div className="metric-value">
                      {handoffPacket.redactionAudit.passportRedacted}
                    </div>
                  </div>
                  <div className="audit-cell">
                    <div className="metric-label">Seafarer IDs redacted</div>
                    <div className="metric-value">
                      {handoffPacket.redactionAudit.crewIdRedacted}
                    </div>
                  </div>
                  <div className="audit-cell">
                    <div className="metric-label">Sat phones masked</div>
                    <div className="metric-value">
                      {handoffPacket.redactionAudit.satPhoneMasked}
                    </div>
                  </div>
                  <div className="audit-cell">
                    <div className="metric-label">MMSI masked</div>
                    <div className="metric-value">
                      {handoffPacket.redactionAudit.mmsiMasked}
                    </div>
                  </div>
                </div>

                <div className="meta-strip">
                  <span className="meta-kv">
                    <ShieldCheck size={14} strokeWidth={1.5} />
                    Safe for external dispatch:{" "}
                    <span className="meta-mono">
                      {handoffPacket.redactionAudit.safeForExternalDispatch ? "true" : "false"}
                    </span>
                  </span>
                  <span className="meta-kv">
                    <FileJson size={14} strokeWidth={1.5} />
                    Audit hash:{" "}
                    <span className="meta-mono">
                      {handoffPacket.redactionAudit.redactionHash}
                    </span>
                  </span>
                </div>

                <div>
                  <div className="panel-subtitle" style={{ marginBottom: 6 }}>
                    Redacted JSON dispatch payload
                  </div>
                  <pre className="code-block">{JSON.stringify(handoffPacket, null, 2)}</pre>
                </div>

                <div>
                  <div className="panel-subtitle" style={{ marginBottom: 6 }}>
                    Harbourmaster TwiML response
                  </div>
                  <pre className="code-block">{handoffTwiml}</pre>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
