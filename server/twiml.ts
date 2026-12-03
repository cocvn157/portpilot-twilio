import { createHmac, timingSafeEqual } from "node:crypto";
import { normalizeLanguage } from "../shared/pilotageEngine.js";
import type { HandoffPayload, SupportedLanguage } from "../shared/protocol.js";

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export interface TwimlRelayOptions {
  wsUrl: string;
  handoffActionUrl: string;
  language?: string;
  sectorId?: string;
  welcomeGreeting?: string;
}

const DEFAULT_GREETINGS: Record<SupportedLanguage, string> = {
  "en-US":
    "PortPilot Voice harbor control on VHF Channel 12. Report vessel draft, DWT, and berth request, or press 1 for Harbourmaster override, 2 for UKC tidal margin, 3 for pilot ladder check, or 9 for PAN-PAN propulsion emergency.",
  "vi-VN":
    "Đài Hoa tiêu Cảng vụ PortPilot Voice kênh 12 xin nghe. Vui lòng báo mớn nước, trọng tải và cầu bến, hoặc bấm phím 1 xin Cảng vụ trưởng, phím 2 kiểm tra độ sâu UKC, phím 3 xác nhận thang hoa tiêu, phím 9 báo động PAN-PAN.",
  "es-US":
    "Control Portuario PortPilot Voice en canal 12 VHF. Informe calado, tonelaje y muelle solicitado, o presione 1 para Capitán de Puerto, 2 para margen UKC, 3 para escala de práctico o 9 para emergencia PAN-PAN."
};

export function buildConversationRelayTwiml(opts: TwimlRelayOptions): string {
  const lang = normalizeLanguage(opts.language);
  const sectorId = opts.sectorId || "CAIMEP-DEEPWATER";
  const greeting = opts.welcomeGreeting || DEFAULT_GREETINGS[lang];

  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${escapeXml(opts.handoffActionUrl)}">
    <ConversationRelay url="${escapeXml(opts.wsUrl)}" welcomeGreeting="${escapeXml(greeting)}" ttsProvider="Google" transcriptionProvider="Deepgram" language="${escapeXml(lang)}" interruptible="true" dtmfDetection="true">
      <Language code="en-US" ttsProvider="Google" transcriptionProvider="Deepgram" />
      <Language code="vi-VN" ttsProvider="Google" transcriptionProvider="Deepgram" />
      <Language code="es-US" ttsProvider="Google" transcriptionProvider="Deepgram" />
      <Parameter name="language" value="${escapeXml(lang)}" />
      <Parameter name="sectorId" value="${escapeXml(sectorId)}" />
    </ConversationRelay>
  </Connect>
</Response>`;
}

export function buildHandoffTwiml(
  handoff: HandoffPayload | null,
  harbourmasterNumber: string
): string {
  const dialNumber = escapeXml(harbourmasterNumber);
  if (!handoff) {
    return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="alice">Transferring vessel bridge call to the duty Harbourmaster and Tug Dispatch desk.</Say>
  <Dial>${dialNumber}</Dial>
</Response>`;
  }

  const vessel = escapeXml(handoff.vesselName);
  const tugs = escapeXml(String(handoff.tugsAssigned));

  if (handoff.status === "PAN_PAN_TUG_DISPATCH") {
    return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="alice">Priority PAN-PAN tug dispatch for ${vessel}. ${tugs} emergency azimuth tugs are en route. Connecting bridge immediately to Harbourmaster Command.</Say>
  <Dial>${dialNumber}</Dial>
</Response>`;
  }

  const statusText = escapeXml(handoff.status.replace(/_/g, " "));
  const berth = escapeXml(handoff.assignedBerth);
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="alice">Connecting ${statusText} pilotage packet for ${vessel}, berth ${berth}, with ${tugs} tugs assigned to the duty Harbourmaster.</Say>
  <Dial>${dialNumber}</Dial>
</Response>`;
}

export function computeTwilioSignature(
  authToken: string,
  fullUrl: string,
  params: Record<string, string>
): string {
  const sortedKeys = Object.keys(params).sort();
  let data = fullUrl;
  for (const key of sortedKeys) {
    data += key + params[key];
  }
  return createHmac("sha1", authToken).update(data, "utf-8").digest("base64");
}

export function verifyTwilioSignature(
  authToken: string,
  fullUrl: string,
  params: Record<string, string>,
  headerSignature: string | undefined
): boolean {
  if (!authToken || !headerSignature) return false;
  const expected = computeTwilioSignature(authToken, fullUrl, params);
  const a = Buffer.from(expected, "utf-8");
  const b = Buffer.from(headerSignature.trim(), "utf-8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
