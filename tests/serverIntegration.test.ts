import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startPortPilotServer, type PortPilotServerHandle } from "../server/index.js";
import {
  buildConversationRelayTwiml,
  buildHandoffTwiml,
  computeTwilioSignature,
  escapeXml,
  verifyTwilioSignature
} from "../server/twiml.js";

const handles: PortPilotServerHandle[] = [];

afterEach(async () => {
  while (handles.length > 0) {
    const h = handles.pop();
    if (h) await h.close();
  }
});

describe("TwiML builder & Twilio HMAC signature verification", () => {
  it("escapes XML special characters safely", () => {
    expect(escapeXml(`a & b <c> "d" 'e'`)).toBe(
      "a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;"
    );
  });

  it("generates valid ConversationRelay TwiML with multilingual Language nodes", () => {
    const xml = buildConversationRelayTwiml({
      wsUrl: "wss://portpilot.example.com/ws/conversation-relay",
      handoffActionUrl: "https://portpilot.example.com/handoff",
      language: "vi-VN",
      sectorId: "CAIMEP-DEEPWATER"
    });
    expect(xml).toContain("<Response>");
    expect(xml).toContain("<Connect action=\"https://portpilot.example.com/handoff\">");
    expect(xml).toContain("<ConversationRelay url=\"wss://portpilot.example.com/ws/conversation-relay\"");
    expect(xml).toContain("language=\"vi-VN\"");
    expect(xml).toContain("<Language code=\"en-US\"");
    expect(xml).toContain("<Language code=\"vi-VN\"");
    expect(xml).toContain("<Language code=\"es-US\"");
    expect(xml).toContain("<Parameter name=\"sectorId\" value=\"CAIMEP-DEEPWATER\" />");
  });

  it("verifies valid Twilio HMAC-SHA1 signatures and rejects tampered payloads", () => {
    const token = "test-twilio-auth-token-value";
    const url = "https://portpilot.example.com/twiml?lang=en-US";
    const params = { CallSid: "CA12345", From: "+870773918442" };
    const sig = computeTwilioSignature(token, url, params);

    expect(verifyTwilioSignature(token, url, params, sig)).toBe(true);
    expect(verifyTwilioSignature(token, url, { ...params, From: "+1000" }, sig)).toBe(false);
    expect(verifyTwilioSignature(token, url, params, undefined)).toBe(false);
  });
});

describe("PortPilot Express + WebSocket integration", () => {
  it("returns 200 OK on /health and /api/health", async () => {
    const srv = await startPortPilotServer({ port: 0, tokenDelayMs: 2 });
    handles.push(srv);

    const r1 = await fetch(`http://127.0.0.1:${srv.port}/health`);
    const j1 = (await r1.json()) as { ok: boolean; service: string };
    expect(r1.status).toBe(200);
    expect(j1.ok).toBe(true);
    expect(j1.service).toBe("portpilot-twilio");

    const r2 = await fetch(`http://127.0.0.1:${srv.port}/api/health`);
    expect(r2.status).toBe(200);
  });

  it("returns ConversationRelay XML on POST /twiml", async () => {
    const srv = await startPortPilotServer({ port: 0, publicHost: "pilot.local" });
    handles.push(srv);

    const res = await fetch(`http://127.0.0.1:${srv.port}/twiml?lang=es-US&sectorId=PANAMA-PACIFIC-APPROACH`, {
      method: "POST"
    });
    const xml = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    expect(xml).toContain("wss://pilot.local/ws/conversation-relay");
    expect(xml).toContain("language=\"es-US\"");
  });

  it("enforces X-Twilio-Signature when verifyTwilioSignature=true", async () => {
    const token = "strict-hmac-secret";
    const srv = await startPortPilotServer({
      port: 0,
      publicHost: "pilot.example.com",
      twilioAuthToken: token,
      verifyTwilioSignature: true
    });
    handles.push(srv);

    const badRes = await fetch(`http://127.0.0.1:${srv.port}/twiml`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "CallSid=CA999&From=%2B14155550100"
    });
    expect(badRes.status).toBe(403);

    const fullUrl = "https://pilot.example.com/twiml";
    const params = { CallSid: "CA999", From: "+14155550100" };
    const sig = computeTwilioSignature(token, fullUrl, params);

    const goodRes = await fetch(`http://127.0.0.1:${srv.port}/twiml`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Twilio-Signature": sig
      },
      body: "CallSid=CA999&From=%2B14155550100"
    });
    expect(goodRes.status).toBe(200);
  });

  it("streams ConversationRelay text tokens over live WS /ws/conversation-relay", async () => {
    const srv = await startPortPilotServer({ port: 0, tokenDelayMs: 2 });
    handles.push(srv);

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/conversation-relay`);
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));

    const received: Array<{ type: string; token?: string; last?: boolean }> = [];
    ws.on("message", (raw) => {
      received.push(JSON.parse(raw.toString()));
    });

    ws.send(
      JSON.stringify({
        type: "setup",
        callSid: "CA-WS-01",
        from: "+870773918442",
        customParameters: {
          language: "en-US",
          sectorId: "CAIMEP-DEEPWATER",
          vesselName: "MV Pacific Horizon",
          staticDraftM: "13.0",
          tideHeightM: "2.4"
        }
      })
    );

    ws.send(
      JSON.stringify({
        type: "prompt",
        voicePrompt: "MV Pacific Horizon requesting Berth B2 clearance, draft 13.0 meters."
      })
    );

    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (received.some((f) => f.type === "text" && f.last === true)) {
          clearInterval(check);
          resolve();
        }
      }, 10);
    });

    const fullText = received.map((r) => r.token || "").join("");
    expect(fullText).toContain("MV Pacific Horizon cleared for CMIT Berth B2");
    expect(srv.getCalls().some((c) => c.callSid === "CA-WS-01")).toBe(true);
    ws.close();
  });

  it("aborts mid-stream TTS tokens immediately when WS receives interrupt", async () => {
    const srv = await startPortPilotServer({ port: 0, tokenDelayMs: 35 });
    handles.push(srv);

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/conversation-relay`);
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));

    const received: Array<{ type: string; token?: string; last?: boolean }> = [];
    ws.on("message", (raw) => {
      received.push(JSON.parse(raw.toString()));
    });

    ws.send(JSON.stringify({ type: "setup", callSid: "CA-WS-ABORT" }));
    ws.send(
      JSON.stringify({
        type: "prompt",
        voicePrompt: "Requesting berth clearance for MV Pacific Horizon, draft 13.0 meters."
      })
    );

    // Wait for 2 tokens, then send interrupt
    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (received.length >= 2) {
          clearInterval(check);
          resolve();
        }
      }, 10);
    });

    ws.send(
      JSON.stringify({
        type: "interrupt",
        durationUntilInterruptMs: 90
      })
    );

    await new Promise((r) => setTimeout(r, 140));
    expect(received.some((f) => f.last === true)).toBe(false);
    const call = srv.getCalls().find((c) => c.callSid === "CA-WS-ABORT");
    expect(call?.bargeInCount).toBe(1);
    expect(call?.callState).toBe("interrupted");
    ws.close();
  });

  it("emits ConversationRelay end frame with redacted handoffData on DTMF 9 PAN-PAN", async () => {
    const srv = await startPortPilotServer({ port: 0, tokenDelayMs: 1 });
    handles.push(srv);

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/conversation-relay`);
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));

    const frames: Array<{ type: string; handoffData?: string }> = [];
    ws.on("message", (raw) => frames.push(JSON.parse(raw.toString())));

    ws.send(
      JSON.stringify({
        type: "setup",
        callSid: "CA-WS-PAN",
        from: "+870773129884"
      })
    );
    ws.send(JSON.stringify({ type: "dtmf", digit: "9" }));

    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (frames.some((f) => f.type === "end")) {
          clearInterval(check);
          resolve();
        }
      }, 10);
    });

    const endFrame = frames.find((f) => f.type === "end")!;
    const handoff = JSON.parse(endFrame.handoffData!);
    expect(handoff.status).toBe("PAN_PAN_TUG_DISPATCH");
    expect(handoff.tugsAssigned).toBe(3);
    expect(handoff.callerMasked).toBe("SAT-***-9884");
    ws.close();
  });

  it("redacts AIS/Crew credentials and dispatches webhook on POST /handoff", async () => {
    const webhookBodies: unknown[] = [];
    const hookServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        webhookBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf-8")));
        res.statusCode = 200;
        res.end("ok");
      });
    });
    await new Promise<void>((resolve) => hookServer.listen(0, "127.0.0.1", () => resolve()));
    const hookAddr = hookServer.address() as { port: number };

    try {
      const srv = await startPortPilotServer({
        port: 0,
        portDispatchWebhookUrl: `http://127.0.0.1:${hookAddr.port}/hook`
      });
      handles.push(srv);

      const res = await fetch(`http://127.0.0.1:${srv.port}/handoff?format=json`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          CallSid: "CA-HANDOFF-01",
          From: "+870773998811",
          summary:
            "Master Passport PP-US9922110, Crew ID CDC-771122, MMSI 574001892, callback +870773998811"
        })
      });

      const json = (await res.json()) as {
        ok: boolean;
        webhookDispatched: boolean;
        handoffPacket: {
          callerMasked: string;
          redactedSummary: string;
          redactionAudit: {
            passportRedacted: number;
            crewIdRedacted: number;
            safeForExternalDispatch: boolean;
          };
        };
        twiml: string;
      };

      expect(res.status).toBe(200);
      expect(json.ok).toBe(true);
      expect(json.webhookDispatched).toBe(true);
      expect(json.handoffPacket.callerMasked).toBe("SAT-***-8811");
      expect(json.handoffPacket.redactedSummary).not.toContain("US9922110");
      expect(json.handoffPacket.redactedSummary).not.toContain("CDC-771122");
      expect(json.handoffPacket.redactionAudit.passportRedacted).toBeGreaterThanOrEqual(1);
      expect(json.handoffPacket.redactionAudit.crewIdRedacted).toBeGreaterThanOrEqual(1);
      expect(json.handoffPacket.redactionAudit.safeForExternalDispatch).toBe(true);
      expect(json.twiml).toContain("<Dial>+18005550199</Dial>");
      expect(webhookBodies.length).toBe(1);
    } finally {
      await new Promise<void>((resolve) => hookServer.close(() => resolve()));
    }
  });

  it("updates active session telemetry via POST /api/telemetry", async () => {
    const srv = await startPortPilotServer({ port: 0, tokenDelayMs: 1 });
    handles.push(srv);

    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/conversation-relay`);
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));
    ws.send(JSON.stringify({ type: "setup", callSid: "CA-TEL-LIVE" }));
    await new Promise((r) => setTimeout(r, 40));

    const res = await fetch(`http://127.0.0.1:${srv.port}/api/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        callSid: "CA-TEL-LIVE",
        conditions: { visibilityNm: 0.25 }
      })
    });
    const json = (await res.json()) as {
      ok: boolean;
      receipt: { assessment: { fogLocked: boolean; status: string } };
    };
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.receipt.assessment.fogLocked).toBe(true);
    expect(json.receipt.assessment.status).toBe("ANCHOR_HOLD");
    ws.close();
  });

  it("returns local-sandbox TwiML metadata on POST /api/outbound-call and 404 on unknown API", async () => {
    const srv = await startPortPilotServer({ port: 0, publicHost: "portpilot.onrender.com" });
    handles.push(srv);

    const outRes = await fetch(`http://127.0.0.1:${srv.port}/api/outbound-call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ language: "vi-VN", sectorId: "CAIMEP-DEEPWATER" })
    });
    const outJson = (await outRes.json()) as { ok: boolean; mode: string; twimlUrl: string };
    expect(outRes.status).toBe(200);
    expect(outJson.mode).toBe("local-sandbox");
    expect(outJson.twimlUrl).toContain("https://portpilot.onrender.com/twiml");

    const notFound = await fetch(`http://127.0.0.1:${srv.port}/api/does-not-exist`);
    expect(notFound.status).toBe(404);
  });

  it("renders buildHandoffTwiml for null, CLEARED_FOR_BERTH, and PAN_PAN_TUG_DISPATCH", () => {
    const fallbackXml = buildHandoffTwiml(null, "+18005550199");
    expect(fallbackXml).toContain("<Dial>+18005550199</Dial>");

    const panXml = buildHandoffTwiml(
      {
        callSid: "CA-1",
        harborSector: "Cái Mép",
        language: "en-US",
        callerMasked: "SAT-***-1111",
        vesselName: "MV Test & Co",
        imoNumber: "9000001",
        mmsiMasked: "***-***-111",
        vesselClass: "LNG_CARRIER",
        dwtTonnes: 90000,
        status: "PAN_PAN_TUG_DISPATCH",
        ukc: {
          chartDepthM: 14.5,
          tideHeightM: 1.5,
          waterColumnM: 16.0,
          staticDraftM: 12.0,
          squatAndSwellM: 1.0,
          netUkcM: 3.0,
          minRequiredUkcM: 1.8,
          ukcSafe: true,
          formulaSummary: ""
        },
        tugsAssigned: 3,
        assignedBerth: "Emergency Box",
        pilotBoardingStation: "Alpha",
        fogLocked: false,
        windRestricted: false,
        propulsionEmergency: true,
        pilotLadderVerified: false,
        harbourmasterOverrideRequested: false,
        holdReasons: [],
        redactedSummary: "",
        captainInstruction: "",
        harbourmasterAction: "",
        dtmfHistory: ["9"],
        bargeInCount: 0,
        redactionAudit: {
          passportRedacted: 0,
          crewIdRedacted: 0,
          satPhoneMasked: 1,
          mmsiMasked: 1,
          safeForExternalDispatch: true,
          redactionHash: "0123456789abcdef",
          auditedAt: "2026-12-03T00:00:00.000Z"
        },
        dispatchedAt: "2026-12-03T00:00:00.000Z"
      },
      "+18005550199"
    );
    expect(panXml).toContain("Priority PAN-PAN tug dispatch for MV Test &amp; Co");
    expect(panXml).toContain("3 emergency azimuth tugs");
  });

  it("returns TwiML XML by default on POST /handoff without JSON accept header", async () => {
    const srv = await startPortPilotServer({ port: 0 });
    handles.push(srv);

    const res = await fetch(`http://127.0.0.1:${srv.port}/handoff`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "CallSid=CA-XML-1&From=%2B870773001122"
    });
    const xml = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    expect(xml).toContain("<Response>");
    expect(xml).toContain("<Dial>+18005550199</Dial>");
  });

  it("broadcasts wire and receipt frames over WS /ws/ops-feed", async () => {
    const srv = await startPortPilotServer({ port: 0, tokenDelayMs: 1 });
    handles.push(srv);

    const opsWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/ops-feed`);
    await new Promise<void>((resolve) => opsWs.once("open", () => resolve()));

    const opsEvents: Array<{ type: string }> = [];
    opsWs.on("message", (raw) => opsEvents.push(JSON.parse(raw.toString())));

    const relayWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/conversation-relay`);
    await new Promise<void>((resolve) => relayWs.once("open", () => resolve()));
    relayWs.send(JSON.stringify({ type: "setup", callSid: "CA-OPS-01" }));

    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (opsEvents.some((e) => e.type === "wire") && opsEvents.some((e) => e.type === "receipt")) {
          clearInterval(check);
          resolve();
        }
      }, 10);
    });

    expect(opsEvents.some((e) => e.type === "wire")).toBe(true);
    expect(opsEvents.some((e) => e.type === "receipt")).toBe(true);
    relayWs.close();
    opsWs.close();
  });

  it("returns 404 on POST /api/telemetry for unknown callSid and lists calls on GET /api/calls", async () => {
    const srv = await startPortPilotServer({ port: 0 });
    handles.push(srv);

    const miss = await fetch(`http://127.0.0.1:${srv.port}/api/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callSid: "CA-UNKNOWN" })
    });
    expect(miss.status).toBe(404);

    const listRes = await fetch(`http://127.0.0.1:${srv.port}/api/calls`);
    const listJson = (await listRes.json()) as { calls: unknown[] };
    expect(listRes.status).toBe(200);
    expect(Array.isArray(listJson.calls)).toBe(true);
  });

  it("returns CORS preflight 204 on OPTIONS /twiml", async () => {
    const srv = await startPortPilotServer({ port: 0 });
    handles.push(srv);

    const optRes = await fetch(`http://127.0.0.1:${srv.port}/twiml`, { method: "OPTIONS" });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-origin")).toBe("*");
  });
});
