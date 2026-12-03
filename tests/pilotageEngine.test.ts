import { describe, expect, it } from "vitest";
import { BRIDGE_SCENARIOS } from "../shared/maritimeScenarios.js";
import {
  allocateTugs,
  computeUkc,
  evaluatePilotage,
  extractMaritimeSignals,
  getDefaultConditions,
  getDefaultVessel,
  normalizeLanguage,
  PilotageSession,
  tokenizeForSpeech
} from "../shared/pilotageEngine.js";
import {
  maskMmsi,
  maskSatellitePhone,
  redactMaritimeText,
  sanitizeHandoffPacket
} from "../shared/redaction.js";

describe("Language normalization & tokenization", () => {
  it("normalizes Vietnamese variants to vi-VN", () => {
    expect(normalizeLanguage("vi")).toBe("vi-VN");
    expect(normalizeLanguage("vi-VN")).toBe("vi-VN");
  });

  it("normalizes Spanish variants to es-US", () => {
    expect(normalizeLanguage("es")).toBe("es-US");
    expect(normalizeLanguage("es-MX")).toBe("es-US");
  });

  it("defaults unknown languages to en-US", () => {
    expect(normalizeLanguage("fr-FR")).toBe("en-US");
    expect(normalizeLanguage(undefined)).toBe("en-US");
  });

  it("tokenizes spoken text with leading spaces after first word", () => {
    expect(tokenizeForSpeech("Cleared for berth B2")).toEqual([
      "Cleared",
      " for",
      " berth",
      " B2"
    ]);
  });
});

describe("UKC hydrographic physics & tug allocation", () => {
  it("computes UKC = Chart Depth + Tide Height - Static Draft - Squat/Swell accurately", () => {
    const cond = {
      ...getDefaultConditions("CAIMEP-DEEPWATER"),
      chartDepthM: 14.5,
      tideHeightM: 2.4,
      swellM: 0.5
    };
    const vessel = {
      ...getDefaultVessel(),
      vesselClass: "CONTAINER_ULCS" as const,
      dwtTonnes: 118000,
      staticDraftM: 13.4
    };
    const ukc = computeUkc(cond, vessel);
    // waterColumn = 16.90; squat = 0.45 + 0.25 + 0.35 = 1.05; netUkc = 16.90 - 13.40 - 1.05 = 2.45
    expect(ukc.waterColumnM).toBe(16.9);
    expect(ukc.squatAndSwellM).toBe(1.05);
    expect(ukc.netUkcM).toBe(2.45);
    expect(ukc.minRequiredUkcM).toBe(1.8);
    expect(ukc.ukcSafe).toBe(true);
  });

  it("flags unsafe UKC when low tide reduces margin below 1.80m for heavy ULCS", () => {
    const cond = {
      ...getDefaultConditions("CAIMEP-DEEPWATER"),
      chartDepthM: 14.5,
      tideHeightM: 0.2,
      swellM: 1.0
    };
    const vessel = {
      ...getDefaultVessel(),
      dwtTonnes: 110000,
      staticDraftM: 13.2
    };
    const ukc = computeUkc(cond, vessel);
    expect(ukc.ukcSafe).toBe(false);
    expect(ukc.netUkcM).toBeLessThan(1.8);
  });

  it("uses 1.50m minimum UKC for smaller general cargo vessels", () => {
    const cond = getDefaultConditions("CAIMEP-DEEPWATER");
    const vessel = {
      ...getDefaultVessel(),
      vesselClass: "GENERAL_CARGO" as const,
      dwtTonnes: 22000,
      staticDraftM: 10.0
    };
    const ukc = computeUkc(cond, vessel);
    expect(ukc.minRequiredUkcM).toBe(1.5);
    expect(ukc.ukcSafe).toBe(true);
  });

  it("allocates 1 tug for small general cargo in calm wind", () => {
    const cond = { ...getDefaultConditions(), crosswindKt: 10 };
    const vessel = {
      ...getDefaultVessel(),
      vesselClass: "GENERAL_CARGO" as const,
      dwtTonnes: 18000
    };
    expect(allocateTugs(vessel, cond, false).count).toBe(1);
  });

  it("escalates 2 base tugs to 3 when crosswind reaches 22+ knots", () => {
    const cond = { ...getDefaultConditions(), crosswindKt: 27 };
    const vessel = {
      ...getDefaultVessel(),
      vesselClass: "OIL_TANKER" as const,
      dwtTonnes: 74000
    };
    expect(allocateTugs(vessel, cond, false).count).toBe(3);
  });

  it("allocates 3 emergency tugs on PAN-PAN casualty regardless of vessel size", () => {
    const cond = { ...getDefaultConditions(), crosswindKt: 5 };
    const vessel = {
      ...getDefaultVessel(),
      vesselClass: "GENERAL_CARGO" as const,
      dwtTonnes: 15000
    };
    expect(allocateTugs(vessel, cond, true).count).toBe(3);
  });
});

describe("Fog-lock, crosswind hold, and emergency clearance rules", () => {
  it("enforces ANCHOR_HOLD fog-lock when visibility < 0.5 nm for LNG carrier", () => {
    const sc = BRIDGE_SCENARIOS.find((s) => s.id === "lng-fog-hold-en")!;
    const cond = { ...getDefaultConditions(sc.sectorId), ...sc.conditionsOverride };
    const res = evaluatePilotage({
      utterances: [sc.prompt],
      language: sc.language,
      conditions: cond,
      vessel: sc.vessel
    });
    expect(res.assessment.fogLocked).toBe(true);
    expect(res.assessment.status).toBe("ANCHOR_HOLD");
    expect(res.assessment.assignedBerth).toContain("Anchorage");
  });

  it("allows shallow general cargo (< 11m draft) when visibility is 0.45 nm", () => {
    const cond = { ...getDefaultConditions(), visibilityNm: 0.45 };
    const vessel = {
      ...getDefaultVessel(),
      vesselClass: "GENERAL_CARGO" as const,
      dwtTonnes: 18000,
      staticDraftM: 8.5
    };
    const res = evaluatePilotage({ conditions: cond, vessel });
    expect(res.assessment.fogLocked).toBe(false);
    expect(res.assessment.status).toBe("CLEARED_FOR_BERTH");
  });

  it("enforces ANCHOR_HOLD when crosswind >= 32 knots on ULCS/LNG", () => {
    const cond = { ...getDefaultConditions(), crosswindKt: 34 };
    const vessel = {
      ...getDefaultVessel(),
      vesselClass: "CONTAINER_ULCS" as const,
      dwtTonnes: 118000,
      staticDraftM: 12.0
    };
    const res = evaluatePilotage({ conditions: cond, vessel });
    expect(res.assessment.windRestricted).toBe(true);
    expect(res.assessment.status).toBe("ANCHOR_HOLD");
  });

  it("triggers PAN_PAN_TUG_DISPATCH on Vietnamese propulsion casualty", () => {
    const sc = BRIDGE_SCENARIOS.find((s) => s.id === "panpan-blackout-vi")!;
    const cond = { ...getDefaultConditions(sc.sectorId), ...sc.conditionsOverride };
    const res = evaluatePilotage({
      utterances: [sc.prompt],
      language: "vi-VN",
      conditions: cond,
      vessel: sc.vessel
    });
    expect(res.assessment.propulsionEmergency).toBe(true);
    expect(res.assessment.status).toBe("PAN_PAN_TUG_DISPATCH");
    expect(res.assessment.tugsAssigned).toBe(3);
    expect(res.assessment.captainInstruction).toContain("KHẨN CẤP PAN-PAN");
  });

  it("triggers PAN_PAN_TUG_DISPATCH on Spanish rudder/steering failure", () => {
    const cond = getDefaultConditions("PANAMA-PACIFIC-APPROACH");
    const vessel = getDefaultVessel();
    const res = evaluatePilotage({
      utterances: ["PAN-PAN falla de timón y pérdida de gobierno en canal"],
      language: "es-US",
      conditions: cond,
      vessel
    });
    expect(res.assessment.propulsionEmergency).toBe(true);
    expect(res.assessment.status).toBe("PAN_PAN_TUG_DISPATCH");
    expect(res.assessment.captainInstruction).toContain("Emergencia PAN-PAN");
  });

  it("extracts draft, visibility, crosswind, DWT, and pilot ladder from spoken prompt", () => {
    const sig = extractMaritimeSignals([
      "LNG vessel 95,000 DWT, draft 12.6 meters, visibility 0.3 nm, crosswind 26 knots, pilot ladder ready."
    ]);
    expect(sig.vesselClass).toBe("LNG_CARRIER");
    expect(sig.dwtTonnes).toBe(95000);
    expect(sig.draftM).toBe(12.6);
    expect(sig.visibilityNm).toBe(0.3);
    expect(sig.crosswindKt).toBe(26);
    expect(sig.pilotLadderMentioned).toBe(true);
  });
});

describe("PilotageSession state machine", () => {
  it("initializes vessel and hydrographic parameters from setup customParameters", async () => {
    const session = new PilotageSession();
    const out = await session.handleMessage({
      type: "setup",
      callSid: "CA-TEST-01",
      from: "+870773918442",
      customParameters: {
        language: "vi-VN",
        sectorId: "CAIMEP-DEEPWATER",
        vesselName: "MV Mekong Star",
        staticDraftM: "11.5",
        tideHeightM: "2.5"
      }
    });
    expect(out.receipt.callSid).toBe("CA-TEST-01");
    expect(out.receipt.language).toBe("vi-VN");
    expect(out.receipt.callerMasked).toBe("SAT-***-8442");
    expect(out.receipt.vessel.vesselName).toBe("MV Mekong Star");
    expect(out.receipt.assessment.ukc.netUkcM).toBeGreaterThan(2.0);
  });

  it("handles interrupt messages by incrementing bargeInCount and marking transcript", async () => {
    const session = new PilotageSession();
    await session.handleMessage({ type: "setup", callSid: "CA-INT-01" });
    await session.handleMessage({
      type: "prompt",
      voicePrompt: "Requesting berth clearance, draft 12.0 meters"
    });
    const interrupted = await session.handleMessage({
      type: "interrupt",
      durationUntilInterruptMs: 350
    });
    expect(interrupted.receipt.bargeInCount).toBe(1);
    expect(interrupted.receipt.callState).toBe("interrupted");
    expect(interrupted.receipt.transcript.some((t) => t.interrupted)).toBe(true);
  });

  it("routes DTMF 1 (Harbourmaster override), 2 (UKC), 3 (Pilot ladder), 9 (PAN-PAN)", async () => {
    const session = new PilotageSession();
    await session.handleMessage({ type: "setup", callSid: "CA-DTMF-01" });

    const d2 = await session.handleMessage({ type: "dtmf", digit: "2" });
    expect(d2.tokens.join("")).toContain("Chart depth");

    const d3 = await session.handleMessage({ type: "dtmf", digit: "3" });
    expect(d3.receipt.assessment.pilotLadderVerified).toBe(true);

    const d1 = await session.handleMessage({ type: "dtmf", digit: "1" });
    expect(d1.receipt.assessment.harbourmasterOverrideRequested).toBe(true);
    expect(d1.receipt.callState).toBe("escalated");

    const d9 = await session.handleMessage({ type: "dtmf", digit: "9" });
    expect(d9.receipt.assessment.status).toBe("PAN_PAN_TUG_DISPATCH");
    expect(d9.endCall).toBe(true);
    expect(d9.handoff?.tugsAssigned).toBe(3);
  });

  it("returns helpful guidance for unrecognized DTMF digits", async () => {
    const session = new PilotageSession();
    await session.handleMessage({ type: "setup", callSid: "CA-DTMF-BAD" });
    const res = await session.handleMessage({ type: "dtmf", digit: "7" });
    expect(res.tokens.join("")).toContain("unrecognized");
    expect(res.endCall).toBe(false);
  });

  it("recomputes UKC when updateTelemetry patches tide or draft", async () => {
    const session = new PilotageSession();
    await session.handleMessage({ type: "setup", callSid: "CA-TEL-01" });
    const updated = session.updateTelemetry({ tideHeightM: -0.4 }, { staticDraftM: 14.5 });
    expect(updated.assessment.status).toBe("ANCHOR_HOLD");
    expect(updated.assessment.ukc.ukcSafe).toBe(false);
  });
});

describe("AIS, Crew Credential & Sat-Phone Redaction", () => {
  it("masks Inmarsat/Iridium satellite and standard E.164 phone numbers", () => {
    expect(maskSatellitePhone("+870773918442")).toBe("SAT-***-8442");
    expect(maskSatellitePhone("+881632590418")).toBe("SAT-***-0418");
    expect(maskSatellitePhone("+14155550199")).toBe("***-***-0199");
    expect(maskSatellitePhone("")).toBe("***-***-0000");
  });

  it("masks 9-digit AIS MMSI numbers down to trailing 3 digits", () => {
    expect(maskMmsi("574001892")).toBe("***-***-892");
    expect(maskMmsi("368049211")).toBe("***-***-211");
  });

  it("redacts passport numbers, CDC crew IDs, inline MMSI, and satellite numbers", () => {
    const raw =
      "Master Passport PP-VN8841290, Crew ID CDC-884129, MMSI 636019884, callback +870773129884.";
    const res = redactMaritimeText(raw);
    expect(res.passportRedacted).toBeGreaterThanOrEqual(1);
    expect(res.crewIdRedacted).toBeGreaterThanOrEqual(1);
    expect(res.mmsiMasked).toBe(1);
    expect(res.satPhoneMasked).toBe(1);
    expect(res.redactedText).not.toContain("VN8841290");
    expect(res.redactedText).not.toContain("CDC-884129");
    expect(res.redactedText).not.toContain("636019884");
    expect(res.redactedText).not.toContain("870773129884");
  });

  it("produces complete RedactionAudit with safeForExternalDispatch=true", async () => {
    const session = new PilotageSession();
    await session.handleMessage({
      type: "setup",
      callSid: "CA-RED-01",
      from: "+870773129884",
      customParameters: { mmsi: "636019884" }
    });
    await session.handleMessage({
      type: "prompt",
      voicePrompt:
        "Bridge Master Passport PP-VN8841290, Crew ID CDC-884129, callback +870773129884."
    });
    const pending = session.buildPendingHandoff();
    const packet = sanitizeHandoffPacket(pending, "+870773129884");

    expect(packet.callerMasked).toBe("SAT-***-9884");
    expect(packet.mmsiMasked).toBe("***-***-884");
    expect(packet.redactedSummary).not.toContain("VN8841290");
    expect(packet.redactedSummary).not.toContain("CDC-771122");
    expect(packet.redactionAudit.safeForExternalDispatch).toBe(true);
    expect(packet.redactionAudit.redactionHash).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("Comprehensive maritime scenarios, boundaries & multilingual DTMF", () => {
  it("clears high-tide container vessel in clear-berth-en with 3 azimuth tugs", () => {
    const sc = BRIDGE_SCENARIOS.find((s) => s.id === "clear-berth-en")!;
    const cond = { ...getDefaultConditions(sc.sectorId), ...sc.conditionsOverride };
    const res = evaluatePilotage({
      utterances: [sc.prompt],
      language: sc.language,
      conditions: cond,
      vessel: sc.vessel
    });
    expect(res.assessment.status).toBe("CLEARED_FOR_BERTH");
    expect(res.assessment.tugsAssigned).toBe(3);
    expect(res.assessment.pilotLadderVerified).toBe(true);
  });

  it("clears 27kt crosswind tanker with escalated 3-tug escort", () => {
    const sc = BRIDGE_SCENARIOS.find((s) => s.id === "crosswind-tug-en")!;
    const cond = { ...getDefaultConditions(sc.sectorId), ...sc.conditionsOverride };
    const res = evaluatePilotage({
      utterances: [sc.prompt],
      language: sc.language,
      conditions: cond,
      vessel: sc.vessel
    });
    expect(res.assessment.status).toBe("CLEARED_FOR_BERTH");
    expect(res.assessment.tugsAssigned).toBe(3);
    expect(res.assessment.windRestricted).toBe(false);
  });

  it("holds Spanish ULCS with UKC deficit below 1.80m", () => {
    const sc = BRIDGE_SCENARIOS.find((s) => s.id === "rudder-hold-es")!;
    const cond = { ...getDefaultConditions(sc.sectorId), ...sc.conditionsOverride };
    const res = evaluatePilotage({
      utterances: [sc.prompt],
      language: sc.language,
      conditions: cond,
      vessel: sc.vessel
    });
    expect(res.assessment.status).toBe("ANCHOR_HOLD");
    expect(res.assessment.ukc.ukcSafe).toBe(false);
    expect(res.assessment.captainInstruction).toContain("mantenga fondeo");
  });

  it("handles negative low tide (-0.5m) reducing UKC safely", () => {
    const cond = { ...getDefaultConditions(), chartDepthM: 14.0, tideHeightM: -0.5, swellM: 0.4 };
    const vessel = { ...getDefaultVessel(), vesselClass: "GENERAL_CARGO" as const, dwtTonnes: 20000, staticDraftM: 11.8 };
    const ukc = computeUkc(cond, vessel);
    expect(ukc.waterColumnM).toBe(13.5);
    expect(ukc.ukcSafe).toBe(false);
  });

  it("passes UKC boundary at exact minimum margin 1.50m", () => {
    // chart 14.0 + tide 1.0 = 15.0; swell 0 -> squat 0.45 + 0.15 = 0.60; draft 12.90 -> netUkc = 1.50
    const cond = { ...getDefaultConditions(), chartDepthM: 14.0, tideHeightM: 1.0, swellM: 0 };
    const vessel = { ...getDefaultVessel(), vesselClass: "BULK_CARRIER" as const, dwtTonnes: 45000, staticDraftM: 12.9 };
    const ukc = computeUkc(cond, vessel);
    expect(ukc.netUkcM).toBe(1.5);
    expect(ukc.ukcSafe).toBe(true);
  });

  it("fails UKC boundary just below 1.50m (1.49m)", () => {
    const cond = { ...getDefaultConditions(), chartDepthM: 14.0, tideHeightM: 1.0, swellM: 0 };
    const vessel = { ...getDefaultVessel(), vesselClass: "BULK_CARRIER" as const, dwtTonnes: 45000, staticDraftM: 12.91 };
    const ukc = computeUkc(cond, vessel);
    expect(ukc.netUkcM).toBe(1.49);
    expect(ukc.ukcSafe).toBe(false);
  });

  it("keeps tug count at 2 when crosswind is 21 knots for 74k DWT tanker", () => {
    const cond = { ...getDefaultConditions(), crosswindKt: 21 };
    const vessel = { ...getDefaultVessel(), vesselClass: "OIL_TANKER" as const, dwtTonnes: 74000 };
    expect(allocateTugs(vessel, cond, false).count).toBe(2);
  });

  it("allows 31 knot crosswind without windRestricted hold", () => {
    const cond = { ...getDefaultConditions(), crosswindKt: 31, visibilityNm: 3.0 };
    const vessel = { ...getDefaultVessel(), vesselClass: "CONTAINER_ULCS" as const, dwtTonnes: 90000, staticDraftM: 12.0 };
    const res = evaluatePilotage({ conditions: cond, vessel });
    expect(res.assessment.windRestricted).toBe(false);
  });

  it("extracts Vietnamese spoken draft, crosswind, visibility, and pilot ladder", () => {
    const sig = extractMaritimeSignals([
      "Tàu báo mớn nước 12.5 mét, tầm nhìn 0.4 hải lý, gió ngang 24 knots, đã treo thang hoa tiêu."
    ]);
    expect(sig.draftM).toBe(12.5);
    expect(sig.visibilityNm).toBe(0.4);
    expect(sig.crosswindKt).toBe(24);
    expect(sig.pilotLadderMentioned).toBe(true);
  });

  it("extracts Spanish spoken draft, visibility, crosswind, and pilot ladder", () => {
    const sig = extractMaritimeSignals([
      "Buque con calado 13.1 metros, visibilidad 1.8 millas, viento 28 nudos, escala de práctico lista."
    ]);
    expect(sig.draftM).toBe(13.1);
    expect(sig.visibilityNm).toBe(1.8);
    expect(sig.crosswindKt).toBe(28);
    expect(sig.pilotLadderMentioned).toBe(true);
  });

  it("localizes DTMF 1, 2, 3, and invalid key in Vietnamese (vi-VN)", async () => {
    const session = new PilotageSession();
    await session.handleMessage({
      type: "setup",
      callSid: "CA-VI-DTMF",
      customParameters: { language: "vi-VN" }
    });
    const d1 = await session.handleMessage({ type: "dtmf", digit: "1" });
    expect(d1.tokens.join("")).toContain("Cảng vụ trưởng");
    const d2 = await session.handleMessage({ type: "dtmf", digit: "2" });
    expect(d2.tokens.join("")).toContain("UKC");
    const d3 = await session.handleMessage({ type: "dtmf", digit: "3" });
    expect(d3.tokens.join("")).toContain("thang hoa tiêu");
    const dBad = await session.handleMessage({ type: "dtmf", digit: "0" });
    expect(dBad.tokens.join("")).toContain("không hợp lệ");
  });

  it("localizes DTMF 1, 2, 3, and invalid key in Spanish (es-US)", async () => {
    const session = new PilotageSession();
    await session.handleMessage({
      type: "setup",
      callSid: "CA-ES-DTMF",
      customParameters: { language: "es-US" }
    });
    const d1 = await session.handleMessage({ type: "dtmf", digit: "1" });
    expect(d1.tokens.join("")).toContain("Capitán de Puerto");
    const d2 = await session.handleMessage({ type: "dtmf", digit: "2" });
    expect(d2.tokens.join("")).toContain("UKC");
    const d3 = await session.handleMessage({ type: "dtmf", digit: "3" });
    expect(d3.tokens.join("")).toContain("escala de práctico");
    const dBad = await session.handleMessage({ type: "dtmf", digit: "8" });
    expect(dBad.tokens.join("")).toContain("no asignado");
  });

  it("switches sector conditions cleanly when updateTelemetry changes sectorId", async () => {
    const session = new PilotageSession();
    await session.handleMessage({ type: "setup", callSid: "CA-SEC-01" });
    const patched = session.updateTelemetry({ sectorId: "HOUSTON-LNG-REACH" });
    expect(patched.conditions.sectorId).toBe("HOUSTON-LNG-REACH");
    expect(patched.conditions.visibilityNm).toBe(0.35);
    expect(patched.assessment.fogLocked).toBe(true);
  });

  it("redacts Spanish and Vietnamese passport/ID labels in redactMaritimeText", () => {
    const res = redactMaritimeText(
      "Pasaporte PP-ES1122334, ID Tripulante TRIP-99210, Hộ chiếu PP-VN4455667"
    );
    expect(res.passportRedacted).toBeGreaterThanOrEqual(2);
    expect(res.crewIdRedacted).toBeGreaterThanOrEqual(1);
    expect(res.redactedText).not.toContain("ES1122334");
    expect(res.redactedText).not.toContain("VN4455667");
  });

  it("computes deterministic redactionHash for identical payloads", () => {
    const base = {
      callSid: "CA-HASH",
      harborSector: "CAIMEP-DEEPWATER",
      language: "en-US" as const,
      callerMasked: "SAT-***-1111",
      vesselName: "MV Test",
      imoNumber: "9000001",
      mmsiMasked: "574001892",
      vesselClass: "BULK_CARRIER" as const,
      dwtTonnes: 50000,
      status: "CLEARED_FOR_BERTH" as const,
      ukc: computeUkc(getDefaultConditions(), getDefaultVessel()),
      tugsAssigned: 2,
      assignedBerth: "B1",
      pilotBoardingStation: "Alpha",
      fogLocked: false,
      windRestricted: false,
      propulsionEmergency: false,
      pilotLadderVerified: true,
      harbourmasterOverrideRequested: false,
      holdReasons: [],
      redactedSummary: "Clean summary",
      captainInstruction: "Proceed",
      harbourmasterAction: "Clear",
      dtmfHistory: [],
      bargeInCount: 0,
      dispatchedAt: "2026-12-03T00:00:00.000Z"
    };
    const p1 = sanitizeHandoffPacket(base, "+870773001111");
    const p2 = sanitizeHandoffPacket(base, "+870773001111");
    expect(p1.redactionAudit.redactionHash).toBe(p2.redactionAudit.redactionHash);
  });
});
