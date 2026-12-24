const env = (name, fallback = '') => (process.env[name] ?? '').trim() || fallback;

function number(name, fallback) {
  const value = Number(env(name, String(fallback)));
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a positive number`);
  return value;
}

export const config = {
  instanceUrl: env('FLUXER_INSTANCE_URL'),
  botToken: env('FLUXER_BOT_TOKEN'),
  anthropicKey: env('ANTHROPIC_API_KEY'),
  summaryModel: env('SUMMARY_MODEL', 'claude-opus-5-6'),
  whisperUrl: env('WHISPER_URL', 'http://whisper:8000').replace(/\/$/, ''),
  whisperModel: env('WHISPER_MODEL', 'Systran/faster-whisper-small'),
  whisperLanguage: env('WHISPER_LANGUAGE'),
  command: env('COMMAND', '!scribe').toLowerCase(),
  liveCaptions: env('LIVE_CAPTIONS', 'true').toLowerCase() !== 'false',
  autoStopMs: number('AUTO_STOP_SECONDS', 10) * 1000,
  speechThreshold: number('SPEECH_THRESHOLD', 300),
  dataDir: env('DATA_DIR', '/data'),
};
