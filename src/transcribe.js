import { config } from './config.js';

/** Have the Whisper server download the model if it doesn't have it yet. */
export async function ensureModel() {
  const url = `${config.whisperUrl}/v1/models/${config.whisperModel}`;
  if ((await fetch(url)).ok) return;
  console.log(`downloading speech model ${config.whisperModel}; the first start can take a few minutes`);
  const res = await fetch(url, { method: 'POST' });
  if (!res.ok) throw new Error(`Whisper ${res.status}: ${(await res.text()).slice(0, 300)}`);
  console.log('speech model ready');
}

/** Transcribe one WAV with the local Whisper server (OpenAI-compatible endpoint). */
export async function transcribe(wav) {
  const form = new FormData();
  form.set('model', config.whisperModel);
  form.set('response_format', 'json');
  if (config.whisperLanguage) form.set('language', config.whisperLanguage);
  form.set('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');

  const res = await fetch(`${config.whisperUrl}/v1/audio/transcriptions`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(240_000),
  });
  if (!res.ok) throw new Error(`Whisper ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return ((await res.json()).text ?? '').trim();
}
