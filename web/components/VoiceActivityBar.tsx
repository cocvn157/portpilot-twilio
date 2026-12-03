import type { PilotageStatus } from "../../shared/protocol.js";

interface VoiceActivityBarProps {
  streaming: boolean;
  interrupted: boolean;
  status: PilotageStatus;
}

const BAR_HEIGHTS = [10, 16, 22, 14, 24, 18, 12, 20, 14, 18, 24, 14, 10, 16, 20, 12];

export function VoiceActivityBar({
  streaming,
  interrupted,
  status
}: VoiceActivityBarProps) {
  const toneClass =
    status === "PAN_PAN_TUG_DISPATCH"
      ? "tone-danger"
      : status === "ANCHOR_HOLD"
        ? "tone-amber"
        : "tone-teal";

  return (
    <div
      className={`voice-bar ${streaming ? "is-active" : ""} ${interrupted ? "is-interrupted" : ""} ${toneClass}`}
      aria-label={
        streaming
          ? "ConversationRelay TTS streaming"
          : interrupted
            ? "Bridge barge-in interrupted"
            : "VHF channel standby"
      }
    >
      <div className="voice-bars-row">
        {BAR_HEIGHTS.map((h, idx) => (
          <span
            key={idx}
            className="voice-bar-tick"
            style={{
              height: streaming ? `${h}px` : "6px",
              transitionDelay: `${idx * 15}ms`
            }}
          />
        ))}
      </div>
      <span className="voice-bar-caption">
        {streaming
          ? "Streaming TTS tokens"
          : interrupted
            ? "Barge-in interrupted"
            : "VHF Channel 12 standby"}
      </span>
    </div>
  );
}
