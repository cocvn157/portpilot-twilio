export type SupportedLanguage = "en-US" | "vi-VN" | "es-US";

export type PilotageStatus =
  | "CLEARED_FOR_BERTH"
  | "ANCHOR_HOLD"
  | "PAN_PAN_TUG_DISPATCH";

export type VesselClass =
  | "LNG_CARRIER"
  | "CONTAINER_ULCS"
  | "BULK_CARRIER"
  | "OIL_TANKER"
  | "GENERAL_CARGO";

export type IncomingRelayMessage =
  | {
      type: "setup";
      callSid: string;
      from?: string;
      to?: string;
      customParameters?: Record<string, string>;
    }
  | {
      type: "prompt";
      voicePrompt: string;
      lang?: string;
    }
  | {
      type: "interrupt";
      utteranceUntilInterrupt?: string;
      durationUntilInterruptMs?: number;
    }
  | {
      type: "dtmf";
      digit: string;
    };

export interface OutgoingTextMessage {
  type: "text";
  token: string;
  last: boolean;
}

export interface OutgoingEndMessage {
  type: "end";
  handoffData?: string;
}

export interface OutgoingLanguageMessage {
  type: "language";
  ttsLanguage: SupportedLanguage;
  transcriptionLanguage: SupportedLanguage;
}

export type OutgoingRelayMessage =
  | OutgoingTextMessage
  | OutgoingEndMessage
  | OutgoingLanguageMessage;

export interface HydrographicConditions {
  sectorId: string;
  sectorName: string;
  chartDepthM: number;
  tideHeightM: number;
  visibilityNm: number;
  crosswindKt: number;
  swellM: number;
}

export interface VesselProfile {
  vesselName: string;
  imoNumber: string;
  mmsi: string;
  vesselClass: VesselClass;
  dwtTonnes: number;
  staticDraftM: number;
  berthRequested: string;
}

export interface UkcCalculation {
  chartDepthM: number;
  tideHeightM: number;
  waterColumnM: number;
  staticDraftM: number;
  squatAndSwellM: number;
  netUkcM: number;
  minRequiredUkcM: number;
  ukcSafe: boolean;
  formulaSummary: string;
}

export interface PilotageAssessment {
  status: PilotageStatus;
  ukc: UkcCalculation;
  tugsAssigned: number;
  tugAssignmentReason: string;
  assignedBerth: string;
  pilotBoardingStation: string;
  fogLocked: boolean;
  windRestricted: boolean;
  propulsionEmergency: boolean;
  pilotLadderVerified: boolean;
  harbourmasterOverrideRequested: boolean;
  holdReasons: string[];
  matchedTerms: string[];
  captainInstruction: string;
  harbourmasterAction: string;
  requiresImmediateDispatch: boolean;
}

export interface RedactionAudit {
  passportRedacted: number;
  crewIdRedacted: number;
  satPhoneMasked: number;
  mmsiMasked: number;
  safeForExternalDispatch: boolean;
  redactionHash: string;
  auditedAt: string;
}

export interface HandoffPayload {
  callSid: string;
  harborSector: string;
  language: SupportedLanguage;
  callerMasked: string;
  vesselName: string;
  imoNumber: string;
  mmsiMasked: string;
  vesselClass: VesselClass;
  dwtTonnes: number;
  status: PilotageStatus;
  ukc: UkcCalculation;
  tugsAssigned: number;
  assignedBerth: string;
  pilotBoardingStation: string;
  fogLocked: boolean;
  windRestricted: boolean;
  propulsionEmergency: boolean;
  pilotLadderVerified: boolean;
  harbourmasterOverrideRequested: boolean;
  holdReasons: string[];
  redactedSummary: string;
  captainInstruction: string;
  harbourmasterAction: string;
  dtmfHistory: string[];
  bargeInCount: number;
  redactionAudit: RedactionAudit;
  dispatchedAt: string;
}

export interface TranscriptEntry {
  id: string;
  role: "bridge" | "pilot" | "system";
  text: string;
  language: SupportedLanguage;
  timestamp: string;
  interrupted?: boolean;
}

export interface WireFrameEvent {
  id: string;
  callSid: string;
  direction: "IN" | "OUT" | "SYS";
  eventType: string;
  summary: string;
  payload: unknown;
  timestamp: string;
}

export interface PilotageCallReceipt {
  callSid: string;
  language: SupportedLanguage;
  callerMasked: string;
  callState: "active" | "interrupted" | "escalated" | "completed";
  conditions: HydrographicConditions;
  vessel: VesselProfile;
  assessment: PilotageAssessment;
  dtmfHistory: string[];
  bargeInCount: number;
  transcript: TranscriptEntry[];
  handoff: HandoffPayload | null;
  updatedAt: string;
}
