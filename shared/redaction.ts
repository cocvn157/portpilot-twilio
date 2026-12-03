import type { HandoffPayload, RedactionAudit } from "./protocol.js";

// Redacts crew passports, seafarer CDC/crew IDs, and private satellite/callback numbers.
const PASSPORT_REGEX =
  /\b(?:PASSPORT|PP|HỘ CHIẾU|PASAPORTE)\s*(?:NO\.?|NUMBER|#|:)?\s*[A-Z]{1,3}-?[0-9]{5,9}\b|\b[A-Z]{1,2}[0-9]{7,8}\b/gi;

const CREW_ID_REGEX =
  /\b(?:CDC|CREW(?:\s*ID)?|SEAFARER(?:\s*ID)?|SIRB|MÃ THUYỀN VIÊN|ID TRIPULANTE)\s*(?:#|:|-|NO\.?)?\s*[A-Z0-9-]{4,14}\b/gi;

const SAT_PHONE_REGEX =
  /(?:\+?(?:870|8816|8817|882|1|44|84|34|65)[-\s.]?)?(?:\(?\d{3}\)?[-\s.]?\d{3,4}[-\s.]?\d{4})\b|\+\d{8,15}\b/g;

const MMSI_INLINE_REGEX = /\bMMSI\s*(?:#|:)?\s*(\d{9})\b/gi;

export function maskSatellitePhone(rawPhone?: string): string {
  if (!rawPhone || !rawPhone.trim()) return "***-***-0000";
  const digits = rawPhone.replace(/\D/g, "");
  if (digits.length < 4) return "***-***-0000";
  const last4 = digits.slice(-4);
  return digits.startsWith("870") || digits.startsWith("881")
    ? `SAT-***-${last4}`
    : `***-***-${last4}`;
}

export function maskMmsi(rawMmsi?: string): string {
  if (!rawMmsi || !rawMmsi.trim()) return "***-***-000";
  if (/^\*{3}-\*{3}-\d{3}$/.test(rawMmsi.trim())) return rawMmsi.trim();
  const digits = rawMmsi.replace(/\D/g, "");
  if (digits.length < 4) return "***-***-000";
  return `***-***-${digits.slice(-3)}`;
}

function deterministicHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`;
}

export interface TextRedactionResult {
  redactedText: string;
  passportRedacted: number;
  crewIdRedacted: number;
  satPhoneMasked: number;
  mmsiMasked: number;
}

export function redactMaritimeText(text: string): TextRedactionResult {
  let passportRedacted = 0;
  let crewIdRedacted = 0;
  let satPhoneMasked = 0;
  let mmsiMasked = 0;

  let output = text.replace(PASSPORT_REGEX, () => {
    passportRedacted += 1;
    return "[REDACTED-PASSPORT]";
  });

  output = output.replace(CREW_ID_REGEX, () => {
    crewIdRedacted += 1;
    return "[REDACTED-CREW-ID]";
  });

  output = output.replace(MMSI_INLINE_REGEX, (_match, mmsiDigits: string) => {
    mmsiMasked += 1;
    return `MMSI ${maskMmsi(mmsiDigits)}`;
  });

  output = output.replace(SAT_PHONE_REGEX, (match) => {
    const digits = match.replace(/\D/g, "");
    if (digits.length < 7) return match;
    satPhoneMasked += 1;
    return maskSatellitePhone(match);
  });

  return {
    redactedText: output,
    passportRedacted,
    crewIdRedacted,
    satPhoneMasked,
    mmsiMasked
  };
}

export function sanitizeHandoffPacket(
  payload: Omit<HandoffPayload, "redactionAudit">,
  rawCallerPhone?: string
): HandoffPayload {
  const summaryRes = redactMaritimeText(payload.redactedSummary);
  const instructionRes = redactMaritimeText(payload.captainInstruction);
  const actionRes = redactMaritimeText(payload.harbourmasterAction);

  const callerMasked = rawCallerPhone
    ? maskSatellitePhone(rawCallerPhone)
    : payload.callerMasked && !/\d{6,}/.test(payload.callerMasked)
      ? payload.callerMasked
      : maskSatellitePhone(payload.callerMasked);

  const mmsiMasked = maskMmsi(payload.mmsiMasked);
  const phoneCount =
    summaryRes.satPhoneMasked +
    instructionRes.satPhoneMasked +
    actionRes.satPhoneMasked +
    (rawCallerPhone ? 1 : 0);

  const mmsiCount =
    summaryRes.mmsiMasked +
    instructionRes.mmsiMasked +
    actionRes.mmsiMasked +
    (payload.mmsiMasked ? 1 : 0);

  const audit: RedactionAudit = {
    passportRedacted:
      summaryRes.passportRedacted +
      instructionRes.passportRedacted +
      actionRes.passportRedacted,
    crewIdRedacted:
      summaryRes.crewIdRedacted +
      instructionRes.crewIdRedacted +
      actionRes.crewIdRedacted,
    satPhoneMasked: phoneCount,
    mmsiMasked: mmsiCount,
    safeForExternalDispatch: true,
    redactionHash: deterministicHash(
      `${payload.callSid}|${summaryRes.redactedText}|${callerMasked}|${mmsiMasked}`
    ),
    auditedAt: new Date().toISOString()
  };

  return {
    ...payload,
    callerMasked,
    mmsiMasked,
    redactedSummary: summaryRes.redactedText,
    captainInstruction: instructionRes.redactedText,
    harbourmasterAction: actionRes.redactedText,
    redactionAudit: audit
  };
}
