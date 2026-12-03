import type {
  HydrographicConditions,
  SupportedLanguage,
  VesselProfile
} from "./protocol.js";

export const LANGUAGE_LABELS: Record<SupportedLanguage, string> = {
  "en-US": "English (VHF Ch 12)",
  "vi-VN": "Tiếng Việt (Hoa tiêu Cảng)",
  "es-US": "Español (Práctico de Puerto)"
};

export const HARBOR_SECTORS: HydrographicConditions[] = [
  {
    sectorId: "CAIMEP-DEEPWATER",
    sectorName: "Cái Mép Deepwater Channel",
    chartDepthM: 14.5,
    tideHeightM: 2.3,
    visibilityNm: 3.4,
    crosswindKt: 14,
    swellM: 0.6
  },
  {
    sectorId: "HOUSTON-LNG-REACH",
    sectorName: "Houston Ship Channel — Bayport Reach",
    chartDepthM: 14.2,
    tideHeightM: 0.9,
    visibilityNm: 0.35,
    crosswindKt: 18,
    swellM: 0.5
  },
  {
    sectorId: "PANAMA-PACIFIC-APPROACH",
    sectorName: "Balboa Pacific Breakwater Approach",
    chartDepthM: 15.8,
    tideHeightM: 1.6,
    visibilityNm: 2.8,
    crosswindKt: 27,
    swellM: 1.2
  }
];

export interface BridgeScenarioPreset {
  id: string;
  label: string;
  language: SupportedLanguage;
  sectorId: string;
  vessel: VesselProfile;
  conditionsOverride?: Partial<HydrographicConditions>;
  callerPhone: string;
  prompt: string;
  expectedOutcome: string;
}

export const BRIDGE_SCENARIOS: BridgeScenarioPreset[] = [
  {
    id: "clear-berth-en",
    label: "Clear High-Tide Container",
    language: "en-US",
    sectorId: "CAIMEP-DEEPWATER",
    vessel: {
      vesselName: "MV Pacific Horizon",
      imoNumber: "9841206",
      mmsi: "574001892",
      vesselClass: "CONTAINER_ULCS",
      dwtTonnes: 118000,
      staticDraftM: 13.4,
      berthRequested: "CMIT Berth B2"
    },
    conditionsOverride: {
      chartDepthM: 14.5,
      tideHeightM: 2.4,
      visibilityNm: 4.0,
      crosswindKt: 12,
      swellM: 0.5
    },
    callerPhone: "+870773918442",
    prompt:
      "PortPilot VTS, MV Pacific Horizon inbound for CMIT Berth B2. Draft 13.4 meters, 118,000 DWT container carrier, pilot ladder rigged starboard side 1.5m above water.",
    expectedOutcome: "CLEARED_FOR_BERTH with 3 azimuth tugs"
  },
  {
    id: "lng-fog-hold-en",
    label: "LNG Fog-Lock Anchor Hold",
    language: "en-US",
    sectorId: "HOUSTON-LNG-REACH",
    vessel: {
      vesselName: "LNG Sabine Crest",
      imoNumber: "9795410",
      mmsi: "368049211",
      vesselClass: "LNG_CARRIER",
      dwtTonnes: 94000,
      staticDraftM: 12.1,
      berthRequested: "LNG Terminal Jetty 1"
    },
    conditionsOverride: {
      chartDepthM: 14.2,
      tideHeightM: 0.9,
      visibilityNm: 0.35,
      crosswindKt: 16,
      swellM: 0.5
    },
    callerPhone: "+881632590418",
    prompt:
      "VTS control, LNG Sabine Crest at sea buoy. Static draft 12.1 meters, dense advection fog visibility 0.35 nautical miles. Requesting inward transit clearance.",
    expectedOutcome: "ANCHOR_HOLD (fog-lock < 0.5 nm)"
  },
  {
    id: "crosswind-tug-en",
    label: "27kt Crosswind 3-Tug Escort",
    language: "en-US",
    sectorId: "PANAMA-PACIFIC-APPROACH",
    vessel: {
      vesselName: "MT Meridian Crude",
      imoNumber: "9614428",
      mmsi: "352008417",
      vesselClass: "OIL_TANKER",
      dwtTonnes: 74000,
      staticDraftM: 12.4,
      berthRequested: "Oil Pier West 4"
    },
    conditionsOverride: {
      chartDepthM: 15.8,
      tideHeightM: 1.8,
      visibilityNm: 2.5,
      crosswindKt: 27,
      swellM: 1.0
    },
    callerPhone: "+17135550194",
    prompt:
      "Harbor control, MT Meridian Crude approaching breakwater. Tanker 74,000 DWT, draft 12.4m, gusting 27 knot beam crosswind. How many tugs assigned?",
    expectedOutcome: "CLEARED_FOR_BERTH with 3 tugs (crosswind >= 22kt)"
  },
  {
    id: "panpan-blackout-vi",
    label: "PAN-PAN Mất Máy (VI)",
    language: "vi-VN",
    sectorId: "CAIMEP-DEEPWATER",
    vessel: {
      vesselName: "MV Saigon Pioneer",
      imoNumber: "9528814",
      mmsi: "574891204",
      vesselClass: "BULK_CARRIER",
      dwtTonnes: 56000,
      staticDraftM: 11.2,
      berthRequested: "Phao số 0 / Bến SSIT"
    },
    conditionsOverride: {
      chartDepthM: 14.5,
      tideHeightM: 1.5,
      visibilityNm: 2.2,
      crosswindKt: 19,
      swellM: 0.8
    },
    callerPhone: "+84909555148",
    prompt:
      "PAN-PAN, tàu Saigon Pioneer bị mất máy chính và hỏng bánh lái gần phao số 2, mớn nước 11.2 mét, yêu cầu tàu lai dắt khẩn cấp ngay.",
    expectedOutcome: "PAN_PAN_TUG_DISPATCH with 3 emergency tugs"
  },
  {
    id: "rudder-hold-es",
    label: "Bajo Calado / Falla Timón (ES)",
    language: "es-US",
    sectorId: "PANAMA-PACIFIC-APPROACH",
    vessel: {
      vesselName: "MV Pacífico Sur",
      imoNumber: "9430187",
      mmsi: "371902335",
      vesselClass: "CONTAINER_ULCS",
      dwtTonnes: 88000,
      staticDraftM: 14.8,
      berthRequested: "Muelle 7 Balboa"
    },
    conditionsOverride: {
      chartDepthM: 15.2,
      tideHeightM: 0.4,
      visibilityNm: 1.9,
      crosswindKt: 21,
      swellM: 1.1
    },
    callerPhone: "+50765550182",
    prompt:
      "Práctico de puerto, buque Pacífico Sur con calado 14.8 metros solicita atraque en Muelle 7, reporte margen bajo quilla actual.",
    expectedOutcome: "ANCHOR_HOLD (UKC deficit < 1.80m)"
  },
  {
    id: "ais-redaction-en",
    label: "AIS & Crew PII Redaction Test",
    language: "en-US",
    sectorId: "CAIMEP-DEEPWATER",
    vessel: {
      vesselName: "MV Northern Valour",
      imoNumber: "9712304",
      mmsi: "636019884",
      vesselClass: "GENERAL_CARGO",
      dwtTonnes: 24500,
      staticDraftM: 9.6,
      berthRequested: "Terminal East 3"
    },
    conditionsOverride: {
      chartDepthM: 14.5,
      tideHeightM: 2.1,
      visibilityNm: 4.5,
      crosswindKt: 10,
      swellM: 0.4
    },
    callerPhone: "+870773129884",
    prompt:
      "Bridge Master reporting MMSI 636019884, Passport PP-VN8841290, Crew ID CDC-884129, private Inmarsat callback +870773129884. Requesting Berth East 3 clearance.",
    expectedOutcome: "CLEARED_FOR_BERTH + Passport/CrewID/Inmarsat/MMSI redacted"
  }
];
