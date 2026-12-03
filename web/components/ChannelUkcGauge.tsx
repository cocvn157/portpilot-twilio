import type {
  HydrographicConditions,
  PilotageAssessment,
  VesselProfile
} from "../../shared/protocol.js";

interface ChannelUkcGaugeProps {
  conditions: HydrographicConditions;
  vessel: VesselProfile;
  assessment: PilotageAssessment;
}

export function ChannelUkcGauge({
  conditions,
  vessel,
  assessment
}: ChannelUkcGaugeProps) {
  const { ukc, status, tugsAssigned, fogLocked, windRestricted } = assessment;

  // Map vertical meters (0m at water surface down to seabed max 20m) onto SVG coordinates
  const maxDepthScale = Math.max(19, Math.ceil(ukc.waterColumnM + 1.5));
  const svgWidth = 560;
  const svgHeight = 232;
  const topY = 30;
  const seabedY = 196;
  const pxPerMeter = (seabedY - topY) / maxDepthScale;

  const waterSurfaceY = topY;
  const chartDatumY = topY + Math.max(0, ukc.tideHeightM) * pxPerMeter;
  const keelY = topY + ukc.staticDraftM * pxPerMeter;
  const squatBottomY = Math.min(seabedY - 2, keelY + ukc.squatAndSwellM * pxPerMeter);
  const minSafeLineY = Math.max(topY + 12, seabedY - ukc.minRequiredUkcM * pxPerMeter);

  const ukcAccent =
    status === "PAN_PAN_TUG_DISPATCH"
      ? "#B91C1C"
      : status === "ANCHOR_HOLD"
        ? "#B45309"
        : "#0369A1";

  const waterFill =
    status === "PAN_PAN_TUG_DISPATCH"
      ? "#FEF2F2"
      : status === "ANCHOR_HOLD"
        ? "#FFFBEB"
        : "#F0F9FF";

  return (
    <div className="ukc-gauge-card">
      <div className="ukc-gauge-head">
        <div>
          <div className="panel-title">Admiralty bathymetry &amp; UKC cross-section</div>
          <div className="panel-subtitle">
            {conditions.sectorName} · Chart {ukc.chartDepthM.toFixed(2)} m + Tide{" "}
            {ukc.tideHeightM >= 0 ? "+" : ""}
            {ukc.tideHeightM.toFixed(2)} m
          </div>
        </div>
        <div className="ukc-formula-chip" title="UKC = Chart Depth + Tide Height - Static Draft - Squat/Swell">
          UKC {ukc.netUkcM.toFixed(2)} m
        </div>
      </div>

      <svg
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className="ukc-svg"
        role="img"
        aria-label={`Under-keel clearance cross section: ${ukc.netUkcM.toFixed(2)} meters net clearance`}
      >
        {/* Sky / Above Waterline */}
        <rect x="0" y="0" width={svgWidth} height={waterSurfaceY} fill="#F8FAFC" />

        {/* Water Column */}
        <rect
          x="0"
          y={waterSurfaceY}
          width={svgWidth}
          height={seabedY - waterSurfaceY}
          fill={waterFill}
        />

        {/* Depth grid lines every 4m */}
        {[4, 8, 12, 16].map((m) => {
          const y = topY + m * pxPerMeter;
          if (y >= seabedY - 8) return null;
          return (
            <g key={m}>
              <line
                x1="56"
                y1={y}
                x2={svgWidth - 16}
                y2={y}
                stroke="#CBD5E1"
                strokeWidth="1"
                strokeDasharray="3 4"
              />
              <text x="12" y={y + 4} className="svg-mono-label">
                {m.toFixed(0)}m
              </text>
            </g>
          );
        })}

        {/* Waterline & Chart Datum */}
        <line
          x1="56"
          y1={waterSurfaceY}
          x2={svgWidth - 16}
          y2={waterSurfaceY}
          stroke="#0369A1"
          strokeWidth="2"
        />
        <text x="12" y={waterSurfaceY + 4} className="svg-mono-accent">
          WL 0m
        </text>

        {ukc.tideHeightM > 0.15 && (
          <g>
            <line
              x1="56"
              y1={chartDatumY}
              x2="132"
              y2={chartDatumY}
              stroke="#64748B"
              strokeWidth="1"
              strokeDasharray="2 3"
            />
            <text x="60" y={chartDatumY - 4} className="svg-mono-muted">
              Datum +{ukc.tideHeightM.toFixed(1)}m
            </text>
          </g>
        )}

        {/* Vessel Superstructure & Submerged Hull */}
        <g>
          {/* Bridge & Funnel above waterline */}
          <rect
            x="208"
            y="8"
            width="148"
            height={waterSurfaceY - 8}
            rx="2"
            fill="#0F172A"
          />
          <rect x="220" y="13" width="28" height="8" rx="1" fill="#E2E8F0" />
          <rect x="256" y="13" width="38" height="8" rx="1" fill="#CBD5E1" />
          <rect x="330" y="6" width="12" height="20" rx="1" fill="#334155" />

          {/* Submerged Hull down to static draft */}
          <path
            d={`M 184 ${waterSurfaceY} L 382 ${waterSurfaceY} L 368 ${keelY} L 198 ${keelY} Z`}
            fill="#1E293B"
            stroke="#0F172A"
            strokeWidth="1.5"
          />
          <text x="283" y={Math.max(waterSurfaceY + 16, (waterSurfaceY + keelY) / 2 + 4)} textAnchor="middle" className="svg-hull-label">
            {vessel.vesselName} · Draft {ukc.staticDraftM.toFixed(2)}m
          </text>
        </g>

        {/* Squat & Dynamic Swell Envelope */}
        <rect
          x="198"
          y={keelY}
          width="170"
          height={Math.max(4, squatBottomY - keelY)}
          fill={ukcAccent}
          fillOpacity="0.18"
          stroke={ukcAccent}
          strokeWidth="1"
          strokeDasharray="3 2"
        />
        <text x="378" y={keelY + 9} className="svg-mono-muted">
          Squat/swell -{ukc.squatAndSwellM.toFixed(2)}m
        </text>

        {/* Minimum Required UKC Threshold Line */}
        <line
          x1="56"
          y1={minSafeLineY}
          x2={svgWidth - 16}
          y2={minSafeLineY}
          stroke={ukc.ukcSafe ? "#15803D" : "#B91C1C"}
          strokeWidth="1.5"
          strokeDasharray="6 4"
        />
        <text
          x={svgWidth - 18}
          y={minSafeLineY - 5}
          textAnchor="end"
          className="svg-mono-label"
          fill={ukc.ukcSafe ? "#15803D" : "#B91C1C"}
        >
          Min UKC {ukc.minRequiredUkcM.toFixed(2)}m
        </text>

        {/* Net UKC Dimension Bracket */}
        <line
          x1="166"
          y1={squatBottomY}
          x2="166"
          y2={seabedY}
          stroke={ukcAccent}
          strokeWidth="2"
        />
        <line x1="160" y1={squatBottomY} x2="172" y2={squatBottomY} stroke={ukcAccent} strokeWidth="2" />
        <line x1="160" y1={seabedY} x2="172" y2={seabedY} stroke={ukcAccent} strokeWidth="2" />
        <rect
          x="74"
          y={Math.min(seabedY - 18, (squatBottomY + seabedY) / 2 - 9)}
          width="84"
          height="16"
          rx="3"
          fill={waterFill}
        />
        <text
          x="154"
          y={Math.min(seabedY - 6, (squatBottomY + seabedY) / 2 + 3)}
          textAnchor="end"
          className="svg-mono-accent"
          fill={ukcAccent}
        >
          Net {ukc.netUkcM.toFixed(2)}m
        </text>

        {/* Dredged Seabed */}
        <rect x="0" y={seabedY} width={svgWidth} height={svgHeight - seabedY} fill="#E2E8F0" />
        <line x1="0" y1={seabedY} x2={svgWidth} y2={seabedY} stroke="#475569" strokeWidth="2" />
        <text x="12" y={seabedY + 18} className="svg-mono-label">
          Seabed {ukc.waterColumnM.toFixed(2)}m total water column
        </text>
        <text x={svgWidth - 14} y={seabedY + 18} textAnchor="end" className="svg-mono-muted">
          Tugs: {tugsAssigned} · {fogLocked ? "Fog lock active" : windRestricted ? "Wind hold" : "Channel open"}
        </text>
      </svg>
    </div>
  );
}
