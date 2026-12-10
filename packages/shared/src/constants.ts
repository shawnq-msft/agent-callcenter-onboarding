export const DEFAULTS = {
  VOICELIVE_MODEL: "gpt-realtime-2.1",
  VOICELIVE_VOICE_TYPE: "azure-standard" as const,
  VOICELIVE_VOICE_NAME: "zh-CN-Xiaoke:DragonHDFlashLatestNeural",
  VOICELIVE_API_VERSION: "2026-07-15",
  SIMULATOR_MODEL: "gpt-realtime-mini",
  SIMULATOR_VOICE_NAME: "zh-CN-Yunxi:DragonHDFlashLatestNeural",
  DECISION_DEPLOYMENT: "Microsoft-Decision-1",
  DECISION_ALT_DEPLOYMENT: "Microsoft-Decision-1.1",
  FOUNDRY_LLM_DEPLOYMENT: "gpt-5.4",
  SPEECH_API_VERSION: "2024-11-15",
  ROUTING_MODE: "pre_turn_gate" as const,
  SWITCH_THRESHOLD: 0.65,
  SWITCH_MARGIN: 0.15,
  SWITCH_GATE_THRESHOLD: 0.55,
  ESCALATION_THRESHOLD: 0.80,
  HISTORY_WINDOW_TURNS: 8,
  PLAYBACK_WAIT_BUFFER_MS: 5000,
  PLAYBACK_WAIT_MAX_MS: 90000,
  SAMPLE_RATE_HZ: 24000,
  TELEPHONY_SAMPLE_RATE_HZ: 16000,
  DEFAULT_SNR_DB: 18
} as const;

export const REQUIRED_PROMPT_SECTIONS = [
  "【身份与背景】",
  "【可用工具】",
  "【对话准则】",
  "【交接与边界】"
] as const;
