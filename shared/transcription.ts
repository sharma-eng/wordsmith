export const TRANSCRIPTION_MODEL = 'gpt-live-transcribe';
export const TRANSCRIPTION_GLOSSARY_LIMIT = 64;
export const TRANSCRIPTION_TERM_LIMIT = 96;
export const TRANSCRIPTION_CONTEXT_LIMIT = 2000;

export interface TranscriptionConfig {
  /** An empty language asks the service to recognize the spoken language. */
  language: string;
  glossary: string[];
  context: string;
}

export interface TranscriptionCredential {
  value: string;
  /** Unix seconds, matching the provider's expires_at field. */
  expiresAt: number;
}

function configRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function normalizeTranscriptionConfig(value: unknown): TranscriptionConfig {
  const input = configRecord(value);
  const suppliedLanguage = input.language === undefined ? 'en' : input.language;
  if (typeof suppliedLanguage !== 'string') throw Error('Choose a transcription language.');
  const language = suppliedLanguage.trim().toLowerCase();
  if (language && language !== 'auto' && !/^[a-z]{2,3}(?:-[a-z]{2,4})?$/.test(language))
    throw Error('Use a supported language code or Auto.');

  const suppliedGlossary = input.glossary ?? [];
  const terms =
    typeof suppliedGlossary === 'string' ? suppliedGlossary.split(/[,\r\n]+/) : suppliedGlossary;
  if (!Array.isArray(terms)) throw Error('Enter glossary terms separated by commas or new lines.');
  const glossary: string[] = [];
  const seen = new Set<string>();
  for (const term of terms) {
    if (typeof term !== 'string') throw Error('Each glossary term must be text.');
    const cleaned = term.trim();
    if (!cleaned) continue;
    if (cleaned.length > TRANSCRIPTION_TERM_LIMIT)
      throw Error(`Keep each glossary term under ${TRANSCRIPTION_TERM_LIMIT + 1} characters.`);
    if (/[<>\r\n\u0000-\u001f\u007f]/.test(cleaned))
      throw Error(
        'Glossary terms cannot contain angle brackets, line breaks or control characters.',
      );
    const normalized = cleaned.replace(/\s+/g, ' ');
    const key = normalized.toLocaleLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      glossary.push(normalized);
    }
  }
  if (glossary.length > TRANSCRIPTION_GLOSSARY_LIMIT)
    throw Error(`Use at most ${TRANSCRIPTION_GLOSSARY_LIMIT} glossary terms.`);

  return {
    language: language === 'auto' ? '' : language,
    glossary,
    context:
      typeof input.context === 'string'
        ? input.context
            .replace(/\u0000/g, '')
            .trim()
            .slice(-TRANSCRIPTION_CONTEXT_LIMIT)
        : '',
  };
}

export function createTranscriptionSession(config: TranscriptionConfig) {
  const normalized = normalizeTranscriptionConfig(config);
  return {
    type: 'transcription' as const,
    audio: {
      input: {
        transcription: {
          model: TRANSCRIPTION_MODEL,
          delay: 'medium' as const,
          ...(normalized.language ? { languages: [normalized.language] } : {}),
          ...(normalized.glossary.length ? { keywords: normalized.glossary } : {}),
          ...(normalized.context ? { prompt: normalized.context } : {}),
        },
        turn_detection: null,
      },
    },
  };
}
