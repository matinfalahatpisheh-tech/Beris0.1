export function pickSupportedAudioMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return undefined;
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // Continue trying next candidate
    }
  }
  return undefined;
}

/** Recording goes to the business's own speech model; a browser's own recognition would send it outside. */
export function canRecordAudio(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia) && typeof MediaRecorder !== 'undefined';
}

export function describeVoiceUnavailable(rulesOnly: boolean, lang: 'fa' | 'en'): string {
  if (rulesOnly) {
    return lang === 'en'
      ? 'The built-in rules do not understand voice. Choose Beris AI in Settings, or type.'
      : 'قواعد داخلی صدا را نمی‌فهمد. در تنظیمات هوش مصنوعی بریس را انتخاب کنید یا تایپ کنید.';
  }
  return lang === 'en' ? 'This browser cannot record audio; please type.' : 'ضبط صدا در این مرورگر ممکن نیست؛ لطفاً تایپ کنید.';
}

export function describeVoiceError(err: unknown, lang: 'fa' | 'en' = 'fa'): string {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
  const code = err && typeof err === 'object' && 'error' in err ? String((err as { error?: unknown }).error) : '';
  const key = code || name;

  if (key === 'NotAllowedError' || key === 'PermissionDeniedError' || key === 'not-allowed' || key === 'service-not-allowed') {
    return lang === 'en'
      ? 'Microphone access is blocked. Please allow microphone permission in your browser settings.'
      : 'دسترسی به میکروفون مسدود است. لطفاً از تنظیمات مرورگر اجازه دسترسی به میکروفون را بدهید.';
  }
  if (key === 'NotFoundError' || key === 'DevicesNotFoundError' || key === 'audio-capture') {
    return lang === 'en'
      ? 'No microphone was detected on this device.'
      : 'میکروفونی روی دستگاه پیدا نشد یا در دسترس نیست.';
  }
  if (key === 'no-speech') {
    return lang === 'en'
      ? 'No speech was detected. Please speak closer to the microphone.'
      : 'صدایی شنیده نشد؛ لطفاً نزدیک‌تر به میکروفون و واضح‌تر صحبت کنید.';
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return lang === 'en'
    ? 'Voice capture failed. Please type your command instead.'
    : 'ضبط یا تشخیص صدا ناموفق بود. لطفاً دستور را تایپ کنید.';
}
