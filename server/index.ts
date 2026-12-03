import http from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { sanitizeHandoffPacket } from "../shared/redaction.js";
import {
  evaluatePilotage,
  getDefaultConditions,
  getDefaultVessel,
  normalizeLanguage,
  PilotageSession,
  type LlmConfig
} from "../shared/pilotageEngine.js";
import type {
  HandoffPayload,
  HydrographicConditions,
  IncomingRelayMessage,
  OutgoingEndMessage,
  OutgoingTextMessage,
  PilotageCallReceipt,
  VesselProfile,
  WireFrameEvent
} from "../shared/protocol.js";
import {
  buildConversationRelayTwiml,
  buildHandoffTwiml,
  verifyTwilioSignature
} from "./twiml.js";

export interface PortPilotServerConfig {
  port?: number;
  publicHost?: string;
  harbourmasterNumber?: string;
  portDispatchWebhookUrl?: string;
  twilioAuthToken?: string;
  verifyTwilioSignature?: boolean;
  llm?: LlmConfig;
  tokenDelayMs?: number;
  staticDir?: string;
}

export interface PortPilotServerHandle {
  server: http.Server;
  port: number;
  close: () => Promise<void>;
  getCalls: () => PilotageCallReceipt[];
  getLastDispatchedWebhookPacket: () => HandoffPayload | null;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff"
};

export async function startPortPilotServer(
  config: PortPilotServerConfig = {}
): Promise<PortPilotServerHandle> {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const staticDir = config.staticDir ?? path.resolve(__dirname, "../dist");
  const harbourmasterNumber =
    config.harbourmasterNumber ?? process.env.HARBOURMASTER_NUMBER ?? "+18005550199";
  const portDispatchWebhookUrl =
    config.portDispatchWebhookUrl ?? process.env.PORT_DISPATCH_WEBHOOK_URL ?? "";
  const twilioAuthToken =
    config.twilioAuthToken ?? process.env.TWILIO_AUTH_TOKEN ?? "";
  const shouldVerifySig =
    config.verifyTwilioSignature ?? process.env.VERIFY_TWILIO_SIGNATURE === "true";
  const tokenDelayMs = config.tokenDelayMs ?? 16;

  const llmConfig: LlmConfig = config.llm ?? {
    provider: (process.env.LLM_PROVIDER as LlmConfig["provider"]) || "deterministic",
    apiKey: process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY,
    model: process.env.LLM_MODEL
  };

  const calls = new Map<string, PilotageCallReceipt>();
  const sessions = new Map<string, PilotageSession>();
  const opsClients = new Set<WebSocket>();
  let lastDispatchedWebhookPacket: HandoffPayload | null = null;

  function broadcastOps(payload: {
    type: "wire" | "receipt";
    event?: WireFrameEvent;
    receipt?: PilotageCallReceipt;
  }): void {
    const raw = JSON.stringify(payload);
    for (const client of opsClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(raw);
      }
    }
  }

  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: false, limit: "1mb" }));

  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type,X-Twilio-Signature");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  const healthHandler = (_req: express.Request, res: express.Response) => {
    res.status(200).json({
      ok: true,
      service: "portpilot-twilio",
      activeCalls: calls.size,
      supportedLanguages: ["en-US", "vi-VN", "es-US"],
      llmProvider: llmConfig.provider
    });
  };

  app.get("/health", healthHandler);
  app.get("/api/health", healthHandler);

  app.get("/api/calls", (_req, res) => {
    res.status(200).json({
      calls: Array.from(calls.values())
    });
  });

  app.post("/api/telemetry", (req, res) => {
    const body = (req.body || {}) as {
      callSid?: string;
      conditions?: Partial<HydrographicConditions>;
      vessel?: Partial<VesselProfile>;
    };
    const session = body.callSid ? sessions.get(body.callSid) : undefined;
    if (!session) {
      res.status(404).json({ ok: false, error: "Call session not found" });
      return;
    }
    const receipt = session.updateTelemetry(body.conditions, body.vessel);
    calls.set(receipt.callSid, receipt);
    broadcastOps({ type: "receipt", receipt });
    res.status(200).json({ ok: true, receipt });
  });

  app.all("/twiml", (req, res) => {
    const host = config.publicHost || req.headers.host || "localhost:8787";
    const wsProto =
      host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "ws" : "wss";
    const httpProto = wsProto === "wss" ? "https" : "http";

    if (shouldVerifySig && twilioAuthToken && req.method === "POST") {
      const fullUrl = `${httpProto}://${host}${req.originalUrl}`;
      const params = (
        req.body && typeof req.body === "object" ? req.body : {}
      ) as Record<string, string>;
      const sig = req.header("X-Twilio-Signature");
      if (!verifyTwilioSignature(twilioAuthToken, fullUrl, params, sig)) {
        res.status(403).json({ ok: false, error: "Invalid Twilio signature" });
        return;
      }
    }

    const bodyObj = (
      req.body && typeof req.body === "object" ? req.body : {}
    ) as Record<string, string>;
    const rawLang =
      (typeof req.query.lang === "string" && req.query.lang) ||
      (typeof req.query.language === "string" && req.query.language) ||
      bodyObj.lang ||
      bodyObj.language ||
      "en-US";
    const sectorId =
      (typeof req.query.sectorId === "string" && req.query.sectorId) ||
      bodyObj.sectorId ||
      "CAIMEP-DEEPWATER";

    const xml = buildConversationRelayTwiml({
      wsUrl: `${wsProto}://${host}/ws/conversation-relay`,
      handoffActionUrl: `${httpProto}://${host}/handoff`,
      language: normalizeLanguage(rawLang),
      sectorId
    });

    res.status(200).setHeader("Content-Type", "application/xml; charset=utf-8").send(xml);
  });

  app.post("/handoff", async (req, res) => {
    const bodyObj = (
      req.body && typeof req.body === "object" ? req.body : {}
    ) as Record<string, unknown>;
    const callSid =
      (typeof bodyObj.CallSid === "string" && bodyObj.CallSid) ||
      (typeof bodyObj.callSid === "string" && bodyObj.callSid) ||
      `CA-PP-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;

    const session = sessions.get(callSid);
    const rawCallerPhone =
      (typeof bodyObj.From === "string" && bodyObj.From) ||
      (typeof bodyObj.from === "string" && bodyObj.from) ||
      session?.getRawCallerPhone() ||
      "";

    let parsedHandoff: HandoffPayload | null = null;
    if (typeof bodyObj.HandoffData === "string" && bodyObj.HandoffData.trim()) {
      try {
        parsedHandoff = JSON.parse(bodyObj.HandoffData) as HandoffPayload;
      } catch {
        parsedHandoff = null;
      }
    } else if (bodyObj.HandoffData && typeof bodyObj.HandoffData === "object") {
      parsedHandoff = bodyObj.HandoffData as HandoffPayload;
    }

    const existingCall = calls.get(callSid);
    const rawSummary =
      (typeof bodyObj.summary === "string" && bodyObj.summary) ||
      (typeof bodyObj.voicePrompt === "string" && bodyObj.voicePrompt) ||
      parsedHandoff?.redactedSummary ||
      existingCall?.transcript
        .filter((t) => t.role === "bridge")
        .map((t) => t.text)
        .join(" | ") ||
      "Harbourmaster and tug dispatch packet requested.";

    const lang = normalizeLanguage(
      (typeof bodyObj.language === "string" && bodyObj.language) ||
        parsedHandoff?.language ||
        existingCall?.language
    );

    const conditions = existingCall?.conditions || getDefaultConditions();
    const vessel = existingCall?.vessel || getDefaultVessel();
    const evaluated =
      existingCall?.assessment ??
      evaluatePilotage({
        utterances: [rawSummary],
        language: lang,
        conditions,
        vessel,
        dtmfHistory: parsedHandoff?.dtmfHistory || []
      }).assessment;

    const sanitizedPacket = sanitizeHandoffPacket(
      {
        callSid,
        harborSector: parsedHandoff?.harborSector || conditions.sectorName,
        language: lang,
        callerMasked:
          parsedHandoff?.callerMasked || existingCall?.callerMasked || "***-***-0000",
        vesselName: parsedHandoff?.vesselName || vessel.vesselName,
        imoNumber: parsedHandoff?.imoNumber || vessel.imoNumber,
        mmsiMasked: parsedHandoff?.mmsiMasked || vessel.mmsi,
        vesselClass: parsedHandoff?.vesselClass || vessel.vesselClass,
        dwtTonnes: parsedHandoff?.dwtTonnes ?? vessel.dwtTonnes,
        status: parsedHandoff?.status || evaluated.status,
        ukc: parsedHandoff?.ukc || evaluated.ukc,
        tugsAssigned: parsedHandoff?.tugsAssigned ?? evaluated.tugsAssigned,
        assignedBerth: parsedHandoff?.assignedBerth || evaluated.assignedBerth,
        pilotBoardingStation:
          parsedHandoff?.pilotBoardingStation || evaluated.pilotBoardingStation,
        fogLocked: parsedHandoff?.fogLocked ?? evaluated.fogLocked,
        windRestricted: parsedHandoff?.windRestricted ?? evaluated.windRestricted,
        propulsionEmergency:
          parsedHandoff?.propulsionEmergency ?? evaluated.propulsionEmergency,
        pilotLadderVerified:
          parsedHandoff?.pilotLadderVerified ?? evaluated.pilotLadderVerified,
        harbourmasterOverrideRequested:
          parsedHandoff?.harbourmasterOverrideRequested ??
          evaluated.harbourmasterOverrideRequested,
        holdReasons: parsedHandoff?.holdReasons || evaluated.holdReasons,
        redactedSummary: rawSummary,
        captainInstruction:
          parsedHandoff?.captainInstruction || evaluated.captainInstruction,
        harbourmasterAction:
          parsedHandoff?.harbourmasterAction || evaluated.harbourmasterAction,
        dtmfHistory: parsedHandoff?.dtmfHistory || existingCall?.dtmfHistory || [],
        bargeInCount: parsedHandoff?.bargeInCount ?? existingCall?.bargeInCount ?? 0,
        dispatchedAt: new Date().toISOString()
      },
      rawCallerPhone
    );

    if (existingCall) {
      const updated: PilotageCallReceipt = {
        ...existingCall,
        callState: "escalated",
        handoff: sanitizedPacket,
        updatedAt: new Date().toISOString()
      };
      calls.set(callSid, updated);
      broadcastOps({ type: "receipt", receipt: updated });
    }

    let webhookDispatched = false;
    lastDispatchedWebhookPacket = sanitizedPacket;

    if (portDispatchWebhookUrl) {
      try {
        const whRes = await fetch(portDispatchWebhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(sanitizedPacket)
        });
        webhookDispatched = whRes.ok;
      } catch {
        webhookDispatched = false;
      }
    }

    const twiml = buildHandoffTwiml(sanitizedPacket, harbourmasterNumber);
    const wantsJson =
      req.query.format === "json" ||
      req.is("application/json") ||
      (req.headers.accept || "").includes("application/json");

    if (wantsJson) {
      res.status(200).json({
        ok: true,
        handoffPacket: sanitizedPacket,
        redactionAudit: sanitizedPacket.redactionAudit,
        webhookDispatched,
        twiml
      });
      return;
    }

    res.status(200).setHeader("Content-Type", "application/xml; charset=utf-8").send(twiml);
  });

  app.post("/api/outbound-call", async (req, res) => {
    const body = (req.body || {}) as {
      to?: string;
      language?: string;
      sectorId?: string;
    };
    const toNumber = body.to || "";
    const language = normalizeLanguage(body.language);
    const sectorId = body.sectorId || "CAIMEP-DEEPWATER";
    const host = config.publicHost || req.headers.host || "localhost:8787";
    const twimlUrl = `https://${host}/twiml?lang=${encodeURIComponent(language)}&sectorId=${encodeURIComponent(sectorId)}`;

    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_PHONE_NUMBER;

    if (sid && token && from && toNumber) {
      const auth = Buffer.from(`${sid}:${token}`).toString("base64");
      const form = new URLSearchParams({ To: toNumber, From: from, Url: twimlUrl });
      const twRes = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls.json`,
        {
          method: "POST",
          headers: {
            Authorization: `Basic ${auth}`,
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: form.toString()
        }
      );
      const twJson = await twRes.json();
      res.status(twRes.status).json({ ok: twRes.ok, mode: "twilio-live", result: twJson });
      return;
    }

    res.status(200).json({
      ok: true,
      mode: "local-sandbox",
      message:
        "TWILIO_ACCOUNT_SID not configured; generated ConversationRelay TwiML endpoint.",
      twimlUrl,
      language,
      sectorId
    });
  });

  app.use((req, res, next) => {
    if (
      req.method !== "GET" ||
      req.path.startsWith("/api/") ||
      !existsSync(staticDir)
    ) {
      next();
      return;
    }
    const rel = req.path === "/" ? "index.html" : req.path.replace(/^\/+/, "");
    const filePath = path.join(staticDir, rel);
    if (
      filePath.startsWith(staticDir) &&
      existsSync(filePath) &&
      statSync(filePath).isFile()
    ) {
      const ext = path.extname(filePath);
      res
        .status(200)
        .setHeader("Content-Type", MIME_TYPES[ext] || "application/octet-stream");
      res.send(readFileSync(filePath));
      return;
    }
    const indexFile = path.join(staticDir, "index.html");
    if (existsSync(indexFile)) {
      res.status(200).setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(readFileSync(indexFile));
      return;
    }
    next();
  });

  app.use((_req, res) => {
    res.status(404).json({ ok: false, error: "Not found" });
  });

  const server = http.createServer(app);
  const wssRelay = new WebSocketServer({ noServer: true });
  const wssOps = new WebSocketServer({ noServer: true });

  wssOps.on("connection", (ws) => {
    opsClients.add(ws);
    ws.on("close", () => opsClients.delete(ws));
  });

  wssRelay.on("connection", (ws) => {
    const session = new PilotageSession(llmConfig);
    let activeAbort: AbortController | null = null;
    let boundCallSid: string | null = null;

    ws.on("message", async (raw) => {
      let msg: IncomingRelayMessage;
      try {
        msg = JSON.parse(raw.toString()) as IncomingRelayMessage;
      } catch {
        return;
      }

      if (msg.type === "interrupt" && activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }

      const out = await session.handleMessage(msg, activeAbort?.signal);
      boundCallSid = out.receipt.callSid;
      sessions.set(boundCallSid, session);
      calls.set(boundCallSid, out.receipt);

      for (const evt of out.events) {
        broadcastOps({ type: "wire", event: evt });
      }
      broadcastOps({ type: "receipt", receipt: out.receipt });

      if (out.tokens.length > 0 && ws.readyState === WebSocket.OPEN) {
        const controller = new AbortController();
        activeAbort = controller;

        for (let i = 0; i < out.tokens.length; i++) {
          if (controller.signal.aborted || ws.readyState !== WebSocket.OPEN) {
            break;
          }
          const isLast = i === out.tokens.length - 1;
          const frame: OutgoingTextMessage = {
            type: "text",
            token: out.tokens[i],
            last: isLast
          };
          ws.send(JSON.stringify(frame));

          if (!isLast && tokenDelayMs > 0) {
            await new Promise<void>((resolve) => {
              const t = setTimeout(resolve, tokenDelayMs);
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

        if (activeAbort === controller) {
          activeAbort = null;
        }
      }

      if (out.endCall && out.handoff && ws.readyState === WebSocket.OPEN) {
        const endFrame: OutgoingEndMessage = {
          type: "end",
          handoffData: JSON.stringify(out.handoff)
        };
        ws.send(JSON.stringify(endFrame));
      }
    });

    ws.on("close", () => {
      if (activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }
    });
  });

  server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url || "/", "http://localhost").pathname;
    if (pathname === "/ws/conversation-relay") {
      wssRelay.handleUpgrade(req, socket, head, (ws) =>
        wssRelay.emit("connection", ws, req)
      );
      return;
    }
    if (pathname === "/ws/ops-feed") {
      wssOps.handleUpgrade(req, socket, head, (ws) =>
        wssOps.emit("connection", ws, req)
      );
      return;
    }
    socket.destroy();
  });

  const listenPort = config.port ?? Number(process.env.PORT ?? 8787);
  await new Promise<void>((resolve) => {
    server.listen(listenPort, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : listenPort;

  return {
    server,
    port: actualPort,
    getCalls: () => Array.from(calls.values()),
    getLastDispatchedWebhookPacket: () => lastDispatchedWebhookPacket,
    close: async () => {
      for (const c of opsClients) c.terminate();
      for (const c of wssRelay.clients) c.terminate();
      for (const c of wssOps.clients) c.terminate();
      wssRelay.close();
      wssOps.close();
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  };
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  startPortPilotServer().then((handle) => {
    console.log(
      `PortPilot Voice ConversationRelay server listening on http://127.0.0.1:${handle.port}`
    );
  });
}
