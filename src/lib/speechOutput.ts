import { mutateApiJson } from './apiClient.ts';

export interface Speaking {
  stop: () => void;
}

/**
 * Reads a text aloud with the voice model of the business's own computer. Without one, a voice
 * installed on this device is used; a browser's online voice never is, since that would send the
 * text outside. Resolves to null when nothing here can speak the language.
 */
export async function speakText(options: { text: string; lang: 'fa' | 'en'; token: string; onEnd: () => void }): Promise<Speaking | null> {
  const { text, lang, token, onEnd } = options;
  const answer = await mutateApiJson<{ audioDataUrl?: string }>({ url: '/api/ai/tts', method: 'POST', token, body: { text, lang } });
  if (answer.audioDataUrl) {
    const audio = new Audio(answer.audioDataUrl);
    audio.addEventListener('ended', onEnd);
    await audio.play();
    return { stop: () => audio.pause() };
  }
  const synth = typeof window === 'undefined' ? undefined : window.speechSynthesis;
  const voice = synth?.getVoices().find((item) => item.localService && item.lang.toLowerCase().startsWith(lang));
  if (!synth || !voice) return null;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  utterance.onend = onEnd;
  synth.speak(utterance);
  return { stop: () => synth.cancel() };
}
