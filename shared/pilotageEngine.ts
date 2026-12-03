import { HARBOR_SECTORS } from "./maritimeScenarios.js";
import { maskMmsi, maskSatellitePhone } from "./redaction.js";
import type {
  HandoffPayload,
  HydrographicConditions,
  IncomingRelayMessage,
  PilotageAssessment,
  PilotageCallReceipt,
  PilotageStatus,
  SupportedLanguage,
  TranscriptEntry,
  UkcCalculation,
  VesselClass,
  VesselProfile,
  WireFrameEvent
} from "./protocol.js";

export interface LlmConfig {
  provider: "deterministic" | "gemini" | "openai";
  apiKey?: string;
  model?: string;
}

export function normalizeLanguage(raw?: string): SupportedLanguage {
  const val = (raw || "").trim().toLowerCase();
  if (val.startsWith("vi")) return "vi-VN";
  if (val.startsWith("es")) return "es-US";
  return "en-US";
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function getDefaultConditions(sectorId?: string): HydrographicConditions {
  const found = HARBOR_SECTORS.find((s) => s.sectorId === sectorId);
  return found ? { ...found } : { ...HARBOR_SECTORS[0] };
}

export function getDefaultVessel(): VesselProfile {
  return {
    vesselName: "MV Pacific Horizon",
    imoNumber: "9841206",
    mmsi: "574001892",
    vesselClass: "CONTAINER_ULCS",
    dwtTonnes: 118000,
    staticDraftM: 13.4,
    berthRequested: "CMIT Berth B2"
  };
}

export function computeUkc(
  conditions: HydrographicConditions,
  vessel: VesselProfile
): UkcCalculation {
  const waterColumnM = round2(conditions.chartDepthM + conditions.tideHeightM);
  const classSquat =
    vessel.dwtTonnes >= 80000 ||
    vessel.vesselClass === "LNG_CARRIER" ||
    vessel.vesselClass === "CONTAINER_ULCS"
      ? 0.35
      : 0.15;
  const squatAndSwellM = round2(0.45 + 0.5 * conditions.swellM + classSquat);
  const netUkcM = round2(waterColumnM - vessel.staticDraftM - squatAndSwellM);
  const minRequiredUkcM =
    vessel.vesselClass === "LNG_CARRIER" ||
    vessel.vesselClass === "OIL_TANKER" ||
    vessel.dwtTonnes >= 80000
      ? 1.8
      : 1.5;

  const ukcSafe = netUkcM >= minRequiredUkcM;
  const formulaSummary = `${conditions.chartDepthM.toFixed(2)}m + ${conditions.tideHeightM.toFixed(2)}m - ${vessel.staticDraftM.toFixed(2)}m - ${squatAndSwellM.toFixed(2)}m = ${netUkcM.toFixed(2)}m`;

  return {
    chartDepthM: conditions.chartDepthM,
    tideHeightM: conditions.tideHeightM,
    waterColumnM,
    staticDraftM: vessel.staticDraftM,
    squatAndSwellM,
    netUkcM,
    minRequiredUkcM,
    ukcSafe,
    formulaSummary
  };
}

const EMERGENCY_TERMS = [
  "pan-pan",
  "pan pan",
  "mayday",
  "blackout",
  "engine failure",
  "propulsion lost",
  "lost propulsion",
  "steering failure",
  "lost steering",
  "rudder jam",
  "rudder failure",
  "adrift",
  "mất máy",
  "mất lái",
  "hỏng bánh lái",
  "hỏng động cơ",
  "trôi dạt",
  "khẩn cấp",
  "sin propulsión",
  "falla de timón",
  "pérdida de gobierno",
  "apagón",
  "sin máquina"
];

export interface PromptOverrides {
  draftM?: number;
  visibilityNm?: number;
  crosswindKt?: number;
  dwtTonnes?: number;
  vesselClass?: VesselClass;
  propulsionEmergency: boolean;
  pilotLadderMentioned: boolean;
  matchedTerms: string[];
}

export function extractMaritimeSignals(utterances: string[]): PromptOverrides {
  const combined = utterances.join(" \n ");
  const lower = combined.toLowerCase();

  const matchedTerms: string[] = [];
  for (const term of EMERGENCY_TERMS) {
    if (lower.includes(term)) {
      matchedTerms.push(term);
    }
  }

  let draftM: number | undefined;
  const draftMatch = combined.match(
    /(?:draft|mớn nước|calado)\s*(?:of|is|:)?\s*(\d{1,2}(?:\.\d{1,2})?)\s*(?:m|meter|meters|mét|metros)?/i
  );
  if (draftMatch) {
    const val = Number(draftMatch[1]);
    if (val >= 3 && val <= 25) draftM = val;
  }

  let visibilityNm: number | undefined;
  const visMatch = combined.match(
    /(?:visibility|tầm nhìn|visibilidad)\s*(?:of|is|:)?\s*(\d{1,2}(?:\.\d{1,2})?)\s*(?:nm|nautical miles|hải lý|millas)?/i
  );
  if (visMatch) {
    const val = Number(visMatch[1]);
    if (val >= 0 && val <= 20) visibilityNm = val;
  }

  let crosswindKt: number | undefined;
  const windMatch = combined.match(
    /(?:crosswind|wind|gió ngang|viento)\s*(?:gusting|of|is|:)?\s*(\d{1,2}(?:\.\d{1,2})?)\s*(?:kt|kts|knot|knots|nudos)?/i
  );
  if (windMatch) {
    const val = Number(windMatch[1]);
    if (val >= 0 && val <= 80) crosswindKt = val;
  }

  let dwtTonnes: number | undefined;
  const dwtMatch = combined.match(/(\d{2,3})[,.](\d{3})\s*dwt/i);
  if (dwtMatch) {
    dwtTonnes = Number(`${dwtMatch[1]}${dwtMatch[2]}`);
  }

  let vesselClass: VesselClass | undefined;
  if (/\blng\b/i.test(combined)) vesselClass = "LNG_CARRIER";
  else if (/\b(?:container|ulcs)\b/i.test(combined)) vesselClass = "CONTAINER_ULCS";
  else if (/\b(?:tanker|crude|oil)\b/i.test(combined)) vesselClass = "OIL_TANKER";
  else if (/\bbulk\b/i.test(combined)) vesselClass = "BULK_CARRIER";

  const pilotLadderMentioned =
    /\b(?:pilot ladder|thang hoa tiêu|escala de práctico)\b/i.test(combined);

  return {
    draftM,
    visibilityNm,
    crosswindKt,
    dwtTonnes,
    vesselClass,
    propulsionEmergency: matchedTerms.length > 0,
    pilotLadderMentioned,
    matchedTerms
  };
}

export function allocateTugs(
  vessel: VesselProfile,
  conditions: HydrographicConditions,
  propulsionEmergency: boolean
): { count: number; reason: string } {
  if (propulsionEmergency) {
    return {
      count: 3,
      reason: "3 emergency azimuth/salvage tugs dispatched for PAN-PAN propulsion or steering casualty."
    };
  }

  let count = 1;
  if (vessel.dwtTonnes >= 110000) {
    count = 3;
  } else if (
    vessel.dwtTonnes >= 30000 ||
    vessel.vesselClass === "LNG_CARRIER" ||
    vessel.vesselClass === "CONTAINER_ULCS"
  ) {
    count = 2;
  }

  const reasons: string[] = [`Base ${count} tug(s) for ${vessel.dwtTonnes.toLocaleString("en-US")} DWT ${vessel.vesselClass}`];

  if (conditions.crosswindKt >= 22 && count < 3) {
    count = Math.min(3, count + 1);
    reasons.push(`+1 escort tug for ${conditions.crosswindKt} kt beam crosswind`);
  }

  return {
    count,
    reason: reasons.join("; ")
  };
}

export interface EvaluatePilotageOptions {
  utterances?: string[];
  language?: SupportedLanguage;
  conditions: HydrographicConditions;
  vessel: VesselProfile;
  dtmfHistory?: string[];
  pilotLadderVerified?: boolean;
  harbourmasterOverrideRequested?: boolean;
}

export function evaluatePilotage(opts: EvaluatePilotageOptions): {
  assessment: PilotageAssessment;
  effectiveConditions: HydrographicConditions;
  effectiveVessel: VesselProfile;
} {
  const lang = opts.language ?? "en-US";
  const dtmfHistory = opts.dtmfHistory ?? [];
  const signals = extractMaritimeSignals(opts.utterances ?? []);

  const effectiveConditions: HydrographicConditions = {
    ...opts.conditions,
    visibilityNm: signals.visibilityNm ?? opts.conditions.visibilityNm,
    crosswindKt: signals.crosswindKt ?? opts.conditions.crosswindKt
  };

  const effectiveVessel: VesselProfile = {
    ...opts.vessel,
    staticDraftM: signals.draftM ?? opts.vessel.staticDraftM,
    dwtTonnes: signals.dwtTonnes ?? opts.vessel.dwtTonnes,
    vesselClass: signals.vesselClass ?? opts.vessel.vesselClass
  };

  const ukc = computeUkc(effectiveConditions, effectiveVessel);
  const isDeepDraftRestrictedClass =
    effectiveVessel.staticDraftM >= 11.0 ||
    effectiveVessel.vesselClass === "LNG_CARRIER" ||
    effectiveVessel.vesselClass === "CONTAINER_ULCS" ||
    effectiveVessel.vesselClass === "OIL_TANKER";

  const fogLocked = effectiveConditions.visibilityNm < 0.5 && isDeepDraftRestrictedClass;
  const windRestricted =
    effectiveConditions.crosswindKt >= 32 &&
    (effectiveVessel.vesselClass === "CONTAINER_ULCS" ||
      effectiveVessel.vesselClass === "LNG_CARRIER" ||
      effectiveVessel.dwtTonnes >= 70000);

  const propulsionEmergency = signals.propulsionEmergency || dtmfHistory.includes("9");
  const pilotLadderVerified = Boolean(opts.pilotLadderVerified || signals.pilotLadderMentioned || dtmfHistory.includes("3"));
  const harbourmasterOverrideRequested = Boolean(
    opts.harbourmasterOverrideRequested || dtmfHistory.includes("1")
  );

  const holdReasons: string[] = [];
  if (!ukc.ukcSafe) {
    holdReasons.push(
      `UKC ${ukc.netUkcM.toFixed(2)}m below ${ukc.minRequiredUkcM.toFixed(2)}m minimum margin`
    );
  }
  if (fogLocked) {
    holdReasons.push(
      `Visibility ${effectiveConditions.visibilityNm.toFixed(2)} nm < 0.50 nm fog-lock threshold`
    );
  }
  if (windRestricted) {
    holdReasons.push(
      `Crosswind ${effectiveConditions.crosswindKt} kt >= 32 kt transit limit`
    );
  }
  if (propulsionEmergency) {
    holdReasons.push("PAN-PAN propulsion/steering casualty declared");
  }

  let status: PilotageStatus = "CLEARED_FOR_BERTH";
  if (propulsionEmergency) {
    status = "PAN_PAN_TUG_DISPATCH";
  } else if (holdReasons.length > 0) {
    status = "ANCHOR_HOLD";
  }

  const tugPlan = allocateTugs(effectiveVessel, effectiveConditions, propulsionEmergency);
  const assignedBerth =
    status === "CLEARED_FOR_BERTH"
      ? effectiveVessel.berthRequested
      : status === "PAN_PAN_TUG_DISPATCH"
        ? "Emergency Escort Box / Bravo Salvage Anchorage"
        : "Outer Anchorage Charlie (Hold)";

  const pilotBoardingStation = `${effectiveConditions.sectorId} Pilot Station Alpha`;

  const captainInstruction = buildCaptainInstruction(lang, status, {
    vesselName: effectiveVessel.vesselName,
    ukc,
    tugsAssigned: tugPlan.count,
    assignedBerth,
    pilotBoardingStation,
    visibilityNm: effectiveConditions.visibilityNm,
    crosswindKt: effectiveConditions.crosswindKt,
    holdReasons,
    pilotLadderVerified,
    harbourmasterOverrideRequested
  });

  const harbourmasterAction =
    status === "PAN_PAN_TUG_DISPATCH"
      ? `IMMEDIATE PAN-PAN RESPONSE: Dispatch ${tugPlan.count} emergency azimuth tugs to ${effectiveVessel.vesselName}; clear channel traffic and alert Coast Guard / Harbourmaster.`
      : status === "ANCHOR_HOLD"
        ? `Maintain Anchor Hold at Outer Anchorage Charlie (${holdReasons.join("; ")}). ${harbourmasterOverrideRequested ? "Harbourmaster waiver review requested via DTMF 1." : "Re-evaluate on next tidal window."}`
        : `Clear ${effectiveVessel.vesselName} for ${assignedBerth} with ${tugPlan.count} azimuth tug(s) and net UKC ${ukc.netUkcM.toFixed(2)}m.`;

  return {
    effectiveConditions,
    effectiveVessel,
    assessment: {
      status,
      ukc,
      tugsAssigned: tugPlan.count,
      tugAssignmentReason: tugPlan.reason,
      assignedBerth,
      pilotBoardingStation,
      fogLocked,
      windRestricted,
      propulsionEmergency,
      pilotLadderVerified,
      harbourmasterOverrideRequested,
      holdReasons,
      matchedTerms: signals.matchedTerms,
      captainInstruction,
      harbourmasterAction,
      requiresImmediateDispatch: status === "PAN_PAN_TUG_DISPATCH" || harbourmasterOverrideRequested
    }
  };
}

function buildCaptainInstruction(
  lang: SupportedLanguage,
  status: PilotageStatus,
  ctx: {
    vesselName: string;
    ukc: UkcCalculation;
    tugsAssigned: number;
    assignedBerth: string;
    pilotBoardingStation: string;
    visibilityNm: number;
    crosswindKt: number;
    holdReasons: string[];
    pilotLadderVerified: boolean;
    harbourmasterOverrideRequested: boolean;
  }
): string {
  const ladderNoteEn = ctx.pilotLadderVerified
    ? "Pilot ladder clearance confirmed."
    : "Rig pilot ladder 1.5 meters above waterline on lee side.";

  if (lang === "vi-VN") {
    if (status === "PAN_PAN_TUG_DISPATCH") {
      return `KHẨN CẤP PAN-PAN đã tiếp nhận cho tàu ${ctx.vesselName}. Điều động ngay ${ctx.tugsAssigned} tàu lai dắt azimuth tiếp cận mạn tàu. Chuẩn bị neo dự phòng và giữ liên lạc kênh 12 VHF với Trực ban Cảng vụ.`;
    }
    if (status === "ANCHOR_HOLD") {
      return `Tàu ${ctx.vesselName} tạm giữ neo tại ${ctx.assignedBerth}. Lý do: ${ctx.holdReasons.join("; ")}. Độ sâu dự trữ dưới sống tàu UKC hiện tại ${ctx.ukc.netUkcM.toFixed(2)} mét (yêu cầu tối thiểu ${ctx.ukc.minRequiredUkcM.toFixed(2)} mét). Bấm phím 1 để xin Cảng vụ trưởng duyệt ngoại lệ hoặc phím 2 nghe lại thủy triều.`;
    }
    return `Tàu ${ctx.vesselName} được phép hành trình vào ${ctx.assignedBerth}. Độ sâu dự trữ UKC ${ctx.ukc.netUkcM.toFixed(2)} mét đạt chuẩn an toàn, bố trí ${ctx.tugsAssigned} tàu lai dắt hỗ trợ. Gió ngang ${ctx.crosswindKt} hải lý/giờ, tầm nhìn ${ctx.visibilityNm.toFixed(2)} hải lý. ${ctx.pilotLadderVerified ? "Đã xác nhận thang hoa tiêu." : "Bố trí thang hoa tiêu mạn khuất gió."}`;
  }

  if (lang === "es-US") {
    if (status === "PAN_PAN_TUG_DISPATCH") {
      return `Emergencia PAN-PAN confirmada para ${ctx.vesselName}. Despachando ${ctx.tugsAssigned} remolcadores azimuth de inmediato hacia su posición. Prepare fondeo de emergencia y mantenga escucha continua en canal 12 VHF.`;
    }
    if (status === "ANCHOR_HOLD") {
      return `${ctx.vesselName}, mantenga fondeo en ${ctx.assignedBerth}. Restricción activa: ${ctx.holdReasons.join("; ")}. Margen bajo quilla neto ${ctx.ukc.netUkcM.toFixed(2)} metros frente a mínimo ${ctx.ukc.minRequiredUkcM.toFixed(2)} metros. Presione 1 para revisión del Capitán de Puerto o 2 para tabla de marea.`;
    }
    return `${ctx.vesselName} autorizado para atraque en ${ctx.assignedBerth}. Margen bajo quilla UKC ${ctx.ukc.netUkcM.toFixed(2)} metros confirmado con ${ctx.tugsAssigned} remolcadores asignados. Viento cruzado ${ctx.crosswindKt} nudos, visibilidad ${ctx.visibilityNm.toFixed(2)} millas náuticas.`;
  }

  if (status === "PAN_PAN_TUG_DISPATCH") {
    return `PAN-PAN acknowledged for ${ctx.vesselName}. Dispatching ${ctx.tugsAssigned} emergency azimuth tugs immediately to your bearing. Stand by both anchors, transmit AIS emergency status, and maintain VHF Channel 12 watch with Harbourmaster Control.`;
  }
  if (status === "ANCHOR_HOLD") {
    return `${ctx.vesselName}, hold at ${ctx.assignedBerth}. Transit suspended: ${ctx.holdReasons.join("; ")}. Net UKC is ${ctx.ukc.netUkcM.toFixed(2)} meters versus ${ctx.ukc.minRequiredUkcM.toFixed(2)} meters required. Press 1 for Harbourmaster override request or 2 for tidal window details.`;
  }
  return `${ctx.vesselName} cleared for ${ctx.assignedBerth} with ${ctx.tugsAssigned} azimuth tugs assigned. Net UKC is ${ctx.ukc.netUkcM.toFixed(2)} meters (margin above ${ctx.ukc.minRequiredUkcM.toFixed(2)}m minimum), visibility ${ctx.visibilityNm.toFixed(2)} nm, crosswind ${ctx.crosswindKt} kt. ${ladderNoteEn}`;
}

function buildDtmfResponse(
  digit: string,
  lang: SupportedLanguage,
  assessment: PilotageAssessment,
  vessel: VesselProfile,
  conditions: HydrographicConditions
): string {
  if (digit === "9") {
    return assessment.captainInstruction;
  }

  if (digit === "1") {
    if (lang === "vi-VN") {
      return `Đã ghi nhận yêu cầu Cảng vụ trưởng duyệt tăng cường lai dắt cho tàu ${vessel.vesselName}. Hiện bố trí ${assessment.tugsAssigned} tàu lai dắt; trạng thái hiện tại: ${assessment.status}.`;
    }
    if (lang === "es-US") {
      return `Solicitud de autorización del Capitán de Puerto registrada para ${vessel.vesselName}. ${assessment.tugsAssigned} remolcadores en espera; estado actual: ${assessment.status}.`;
    }
    return `Harbourmaster override and tug escort request logged for ${vessel.vesselName}. ${assessment.tugsAssigned} azimuth tugs assigned; current clearance state is ${assessment.status}.`;
  }

  if (digit === "2") {
    const u = assessment.ukc;
    if (lang === "vi-VN") {
      return `Thông số thủy triều ${conditions.sectorName}: Độ sâu hải đồ ${u.chartDepthM.toFixed(2)} mét, triều cường cộng ${u.tideHeightM.toFixed(2)} mét, mớn nước ${u.staticDraftM.toFixed(2)} mét, trừ lún sóng ${u.squatAndSwellM.toFixed(2)} mét. Độ sâu dự trữ UKC thực tế còn ${u.netUkcM.toFixed(2)} mét.`;
    }
    if (lang === "es-US") {
      return `Lectura de marea en ${conditions.sectorName}: Profundidad carta ${u.chartDepthM.toFixed(2)} metros, marea ${u.tideHeightM.toFixed(2)} metros, calado ${u.staticDraftM.toFixed(2)} metros, squat y oleaje ${u.squatAndSwellM.toFixed(2)} metros. Margen UKC neto ${u.netUkcM.toFixed(2)} metros.`;
    }
    return `Tidal clearance for ${conditions.sectorName}: Chart depth ${u.chartDepthM.toFixed(2)}m plus tide ${u.tideHeightM.toFixed(2)}m minus draft ${u.staticDraftM.toFixed(2)}m and squat/swell ${u.squatAndSwellM.toFixed(2)}m equals net UKC ${u.netUkcM.toFixed(2)} meters (minimum ${u.minRequiredUkcM.toFixed(2)}m).`;
  }

  if (digit === "3") {
    if (lang === "vi-VN") {
      return `Đã xác nhận an toàn thang hoa tiêu và vùng neo cho tàu ${vessel.vesselName} tại ${assessment.pilotBoardingStation}. Bố trí thang mạn khuất gió cách mặt nước 1.5 mét.`;
    }
    if (lang === "es-US") {
      return `Verificación de escala de práctico y zona de fondeo confirmada para ${vessel.vesselName} en ${assessment.pilotBoardingStation}.`;
    }
    return `Pilot ladder and anchor clearance verified for ${vessel.vesselName} at ${assessment.pilotBoardingStation}. Maintain 1.5m freeboard clearance on lee side.`;
  }

  if (lang === "vi-VN") {
    return `Phím ${digit} không hợp lệ. Vui lòng bấm 1 xin Cảng vụ trưởng, 2 kiểm tra UKC thủy triều, 3 xác nhận thang hoa tiêu, hoặc 9 báo động PAN-PAN.`;
  }
  if (lang === "es-US") {
    return `Dígito ${digit} no asignado. Presione 1 para Capitán de Puerto, 2 para margen UKC, 3 para escala de práctico, o 9 para emergencia PAN-PAN.`;
  }
  return `Digit ${digit} unrecognized. Press 1 for Harbourmaster override, 2 for UKC tidal clearance, 3 for pilot ladder verification, or 9 for PAN-PAN emergency.`;
}

export async function generatePilotageReply(
  text: string,
  lang: SupportedLanguage,
  assessment: PilotageAssessment,
  llmConfig: LlmConfig = { provider: "deterministic" },
  signal?: AbortSignal
): Promise<string> {
  if (llmConfig.provider === "gemini" && llmConfig.apiKey) {
    try {
      const model = llmConfig.model || "gemini-2.5-flash";
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(llmConfig.apiKey)}`,
        {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: `You are PortPilot Voice, a concise VHF maritime harbor pilotage AI speaking in ${lang}. Status: ${assessment.status}, Net UKC: ${assessment.ukc.netUkcM}m, Tugs: ${assessment.tugsAssigned}, Berth: ${assessment.assignedBerth}. Captain said: "${text}". Give a brief 2-sentence VHF radio pilotage instruction matching this exact deterministic clearance.`
                  }
                ]
              }
            ]
          })
        }
      );
      if (res.ok) {
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const aiText = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (aiText) return aiText;
      }
    } catch {
      // Fallback safely to deterministic instruction
    }
  }

  return assessment.captainInstruction;
}

export function tokenizeForSpeech(text: string): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.map((w, idx) => (idx === 0 ? w : ` ${w}`));
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 6)}`;
}

export class PilotageSession {
  private callSid = `CA-PP-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
  private language: SupportedLanguage = "en-US";
  private callerMasked = "SAT-***-0000";
  private rawCallerPhone = "";
  private callState: PilotageCallReceipt["callState"] = "active";
  private conditions: HydrographicConditions = getDefaultConditions();
  private vessel: VesselProfile = getDefaultVessel();
  private pilotLadderVerified = false;
  private harbourmasterOverrideRequested = false;
  private utterances: string[] = [];
  private dtmfHistory: string[] = [];
  private bargeInCount = 0;
  private transcript: TranscriptEntry[] = [];
  private assessment: PilotageAssessment;
  private handoff: HandoffPayload | null = null;
  private updatedAt = new Date().toISOString();

  constructor(private readonly llmConfig: LlmConfig = { provider: "deterministic" }) {
    this.assessment = evaluatePilotage({
      language: this.language,
      conditions: this.conditions,
      vessel: this.vessel
    }).assessment;
  }

  updateTelemetry(
    conditionsPatch?: Partial<HydrographicConditions>,
    vesselPatch?: Partial<VesselProfile>
  ): PilotageCallReceipt {
    if (conditionsPatch) {
      if (conditionsPatch.sectorId && conditionsPatch.sectorId !== this.conditions.sectorId) {
        this.conditions = { ...getDefaultConditions(conditionsPatch.sectorId), ...conditionsPatch };
      } else {
        this.conditions = { ...this.conditions, ...conditionsPatch };
      }
    }
    if (vesselPatch) {
      this.vessel = { ...this.vessel, ...vesselPatch };
    }
    const evaluated = evaluatePilotage({
      utterances: this.utterances,
      language: this.language,
      conditions: this.conditions,
      vessel: this.vessel,
      dtmfHistory: this.dtmfHistory,
      pilotLadderVerified: this.pilotLadderVerified,
      harbourmasterOverrideRequested: this.harbourmasterOverrideRequested
    });
    this.assessment = evaluated.assessment;
    this.updatedAt = new Date().toISOString();
    return this.getReceipt();
  }

  getRawCallerPhone(): string {
    return this.rawCallerPhone;
  }

  getReceipt(): PilotageCallReceipt {
    return {
      callSid: this.callSid,
      language: this.language,
      callerMasked: this.callerMasked,
      callState: this.callState,
      conditions: { ...this.conditions },
      vessel: { ...this.vessel },
      assessment: { ...this.assessment },
      dtmfHistory: [...this.dtmfHistory],
      bargeInCount: this.bargeInCount,
      transcript: [...this.transcript],
      handoff: this.handoff ? { ...this.handoff } : null,
      updatedAt: this.updatedAt
    };
  }

  async handleMessage(
    msg: IncomingRelayMessage,
    signal?: AbortSignal
  ): Promise<{
    tokens: string[];
    endCall: boolean;
    handoff?: Omit<HandoffPayload, "redactionAudit">;
    events: WireFrameEvent[];
    receipt: PilotageCallReceipt;
  }> {
    const now = new Date().toISOString();
    const events: WireFrameEvent[] = [];

    if (msg.type === "setup") {
      this.callSid = msg.callSid || this.callSid;
      this.rawCallerPhone = msg.from || "";
      this.callerMasked = maskSatellitePhone(msg.from);
      const params = msg.customParameters || {};
      this.language = normalizeLanguage(params.language || params.lang);

      if (params.sectorId) {
        this.conditions = getDefaultConditions(params.sectorId);
      }
      if (params.chartDepthM !== undefined) this.conditions.chartDepthM = Number(params.chartDepthM);
      if (params.tideHeightM !== undefined) this.conditions.tideHeightM = Number(params.tideHeightM);
      if (params.visibilityNm !== undefined) this.conditions.visibilityNm = Number(params.visibilityNm);
      if (params.crosswindKt !== undefined) this.conditions.crosswindKt = Number(params.crosswindKt);
      if (params.swellM !== undefined) this.conditions.swellM = Number(params.swellM);

      if (params.vesselName) this.vessel.vesselName = params.vesselName;
      if (params.imoNumber) this.vessel.imoNumber = params.imoNumber;
      if (params.mmsi) this.vessel.mmsi = params.mmsi;
      if (params.vesselClass) this.vessel.vesselClass = params.vesselClass as VesselClass;
      if (params.dwtTonnes !== undefined) this.vessel.dwtTonnes = Number(params.dwtTonnes);
      if (params.staticDraftM !== undefined) this.vessel.staticDraftM = Number(params.staticDraftM);
      if (params.berthRequested) this.vessel.berthRequested = params.berthRequested;

      this.callState = "active";
      const evaluated = evaluatePilotage({
        language: this.language,
        conditions: this.conditions,
        vessel: this.vessel
      });
      this.assessment = evaluated.assessment;
      this.updatedAt = now;

      events.push({
        id: makeId("wire"),
        callSid: this.callSid,
        direction: "IN",
        eventType: "setup",
        summary: `VHF bridge session initialized (${this.language}, ${this.vessel.vesselName})`,
        payload: msg,
        timestamp: now
      });

      return {
        tokens: [],
        endCall: false,
        events,
        receipt: this.getReceipt()
      };
    }

    if (msg.type === "interrupt") {
      this.bargeInCount += 1;
      this.callState = "interrupted";
      this.updatedAt = now;

      const lastPilot = [...this.transcript].reverse().find((t) => t.role === "pilot");
      if (lastPilot) {
        lastPilot.interrupted = true;
      }

      this.transcript.push({
        id: makeId("tr"),
        role: "system",
        text: `VTS / Bridge barge-in detected (${msg.durationUntilInterruptMs ?? 0} ms) — TTS stream aborted.`,
        language: this.language,
        timestamp: now
      });

      events.push({
        id: makeId("wire"),
        callSid: this.callSid,
        direction: "IN",
        eventType: "interrupt",
        summary: "Bridge barge-in aborted active ConversationRelay TTS output",
        payload: msg,
        timestamp: now
      });

      return {
        tokens: [],
        endCall: false,
        events,
        receipt: this.getReceipt()
      };
    }

    if (msg.type === "dtmf") {
      const digit = (msg.digit || "").trim();
      this.dtmfHistory.push(digit);
      if (digit === "1") this.harbourmasterOverrideRequested = true;
      if (digit === "3") this.pilotLadderVerified = true;

      const evaluated = evaluatePilotage({
        utterances: this.utterances,
        language: this.language,
        conditions: this.conditions,
        vessel: this.vessel,
        dtmfHistory: this.dtmfHistory,
        pilotLadderVerified: this.pilotLadderVerified,
        harbourmasterOverrideRequested: this.harbourmasterOverrideRequested
      });
      this.assessment = evaluated.assessment;
      this.callState =
        digit === "9" || digit === "1" ? "escalated" : "active";

      this.transcript.push({
        id: makeId("tr"),
        role: "system",
        text: `DTMF key ${digit} received on VHF bridge console.`,
        language: this.language,
        timestamp: now
      });

      const replyText = buildDtmfResponse(
        digit,
        this.language,
        this.assessment,
        this.vessel,
        this.conditions
      );

      this.transcript.push({
        id: makeId("tr"),
        role: "pilot",
        text: replyText,
        language: this.language,
        timestamp: now
      });

      this.updatedAt = now;

      events.push({
        id: makeId("wire"),
        callSid: this.callSid,
        direction: "IN",
        eventType: "dtmf",
        summary: `DTMF digit '${digit}' -> ${this.assessment.status}`,
        payload: msg,
        timestamp: now
      });

      const tokens = tokenizeForSpeech(replyText);
      events.push({
        id: makeId("wire"),
        callSid: this.callSid,
        direction: "OUT",
        eventType: "text",
        summary: `Streamed ${tokens.length} TTS tokens (${this.language})`,
        payload: { tokenCount: tokens.length, status: this.assessment.status },
        timestamp: now
      });

      const shouldEnd = digit === "9";
      const handoff = shouldEnd ? this.buildPendingHandoff() : undefined;

      return {
        tokens,
        endCall: shouldEnd,
        handoff,
        events,
        receipt: this.getReceipt()
      };
    }

    // Prompt message
    if (msg.lang) {
      this.language = normalizeLanguage(msg.lang);
    }

    const promptText = (msg.voicePrompt || "").trim();
    this.utterances.push(promptText);
    this.transcript.push({
      id: makeId("tr"),
      role: "bridge",
      text: promptText,
      language: this.language,
      timestamp: now
    });

    const evaluated = evaluatePilotage({
      utterances: this.utterances,
      language: this.language,
      conditions: this.conditions,
      vessel: this.vessel,
      dtmfHistory: this.dtmfHistory,
      pilotLadderVerified: this.pilotLadderVerified,
      harbourmasterOverrideRequested: this.harbourmasterOverrideRequested
    });

    this.conditions = evaluated.effectiveConditions;
    this.vessel = evaluated.effectiveVessel;
    this.assessment = evaluated.assessment;
    this.pilotLadderVerified = evaluated.assessment.pilotLadderVerified;
    this.callState =
      this.assessment.status === "PAN_PAN_TUG_DISPATCH" ? "escalated" : "active";

    events.push({
      id: makeId("wire"),
      callSid: this.callSid,
      direction: "IN",
      eventType: "prompt",
      summary: `Bridge VHF prompt (${this.language}) -> ${this.assessment.status} (UKC ${this.assessment.ukc.netUkcM.toFixed(2)}m)`,
      payload: msg,
      timestamp: now
    });

    const replyText = await generatePilotageReply(
      promptText,
      this.language,
      this.assessment,
      this.llmConfig,
      signal
    );

    this.transcript.push({
      id: makeId("tr"),
      role: "pilot",
      text: replyText,
      language: this.language,
      timestamp: now
    });

    this.updatedAt = now;
    const tokens = tokenizeForSpeech(replyText);

    events.push({
      id: makeId("wire"),
      callSid: this.callSid,
      direction: "OUT",
      eventType: "text",
      summary: `Streamed ${tokens.length} TTS tokens (${this.assessment.tugsAssigned} tugs)`,
      payload: {
        status: this.assessment.status,
        netUkcM: this.assessment.ukc.netUkcM,
        tugsAssigned: this.assessment.tugsAssigned
      },
      timestamp: now
    });

    const shouldEnd = this.assessment.status === "PAN_PAN_TUG_DISPATCH";
    const handoff = shouldEnd ? this.buildPendingHandoff() : undefined;

    return {
      tokens,
      endCall: shouldEnd,
      handoff,
      events,
      receipt: this.getReceipt()
    };
  }

  buildPendingHandoff(): Omit<HandoffPayload, "redactionAudit"> {
    return {
      callSid: this.callSid,
      harborSector: this.conditions.sectorName,
      language: this.language,
      callerMasked: this.callerMasked,
      vesselName: this.vessel.vesselName,
      imoNumber: this.vessel.imoNumber,
      mmsiMasked: maskMmsi(this.vessel.mmsi),
      vesselClass: this.vessel.vesselClass,
      dwtTonnes: this.vessel.dwtTonnes,
      status: this.assessment.status,
      ukc: { ...this.assessment.ukc },
      tugsAssigned: this.assessment.tugsAssigned,
      assignedBerth: this.assessment.assignedBerth,
      pilotBoardingStation: this.assessment.pilotBoardingStation,
      fogLocked: this.assessment.fogLocked,
      windRestricted: this.assessment.windRestricted,
      propulsionEmergency: this.assessment.propulsionEmergency,
      pilotLadderVerified: this.assessment.pilotLadderVerified,
      harbourmasterOverrideRequested: this.assessment.harbourmasterOverrideRequested,
      holdReasons: [...this.assessment.holdReasons],
      redactedSummary: this.utterances.join(" | ") || "Harbourmaster & tug dispatch packet.",
      captainInstruction: this.assessment.captainInstruction,
      harbourmasterAction: this.assessment.harbourmasterAction,
      dtmfHistory: [...this.dtmfHistory],
      bargeInCount: this.bargeInCount,
      dispatchedAt: new Date().toISOString()
    };
  }
}
