import {
  normalizeTranscriptionConfig,
  createTranscriptionSession as transcriptionSessionConfig,
  TRANSCRIPTION_MODEL,
} from '../shared/transcription.ts';

function transcriptionResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
    },
  });
}

// Only an expiring transcription credential crosses this boundary. The app's
// saved, encrypted API credential stays on the server, including on failures.
export async function createTranscriptionSession(
  request: Request,
  apiKey: string,
  fetchProvider: typeof fetch,
) {
  if (request.method !== 'POST')
    return transcriptionResponse({ error: 'Use POST to start transcription.' }, 405);
  if (!request.headers.get('Content-Type')?.startsWith('application/json'))
    return transcriptionResponse({ error: 'Send transcription settings as JSON.' }, 415);
  if (!apiKey)
    return transcriptionResponse(
      { error: 'Connect a model before starting AI transcription.', code: 'MODEL_NOT_CONFIGURED' },
      503,
    );
  let config;
  try {
    const reader = request.body?.getReader();
    if (!reader) throw Error('Transcription settings are required.');
    const chunks: Uint8Array[] = [];
    let sizeBytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      sizeBytes += value.byteLength;
      if (sizeBytes > 16000) {
        await reader.cancel();
        return transcriptionResponse({ error: 'Transcription settings are too large.' }, 413);
      }
      chunks.push(value);
    }
    const data = new Uint8Array(sizeBytes);
    let offset = 0;
    for (const chunk of chunks) {
      data.set(chunk, offset);
      offset += chunk.length;
    }
    config = normalizeTranscriptionConfig(JSON.parse(new TextDecoder().decode(data)));
  } catch (error) {
    return transcriptionResponse(
      { error: error instanceof Error ? error.message : 'Invalid transcription settings.' },
      400,
    );
  }
  try {
    const response = await fetchProvider('https://api.openai.com/v1/realtime/client_secrets', {
      method: 'POST',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]),
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expires_after: { anchor: 'created_at', seconds: 600 },
        session: transcriptionSessionConfig(config),
      }),
    });
    if (!response.ok) {
      const errors: Record<number, string> = {
        401: 'The saved model connection was rejected. Reconnect it in model settings.',
        403: 'This account cannot use streaming transcription. Choose Browser speech in speech settings.',
        404: 'Streaming transcription is unavailable for this account. Choose Browser speech in speech settings.',
        429: 'Transcription reached the account quota or rate limit. Try again shortly.',
      };
      return transcriptionResponse(
        {
          error:
            errors[response.status] ||
            'Could not start AI transcription. Try again or choose Browser speech in speech settings.',
        },
        response.status === 429 ? 429 : 502,
      );
    }
    const body: unknown = await response.json();
    if (
      !body ||
      typeof body !== 'object' ||
      !('value' in body) ||
      typeof body.value !== 'string' ||
      !('expires_at' in body) ||
      typeof body.expires_at !== 'number'
    )
      throw Error('Invalid transcription credential.');
    return transcriptionResponse({
      value: body.value,
      expiresAt: body.expires_at,
      model: TRANSCRIPTION_MODEL,
    });
  } catch (error) {
    if (request.signal.aborted)
      return transcriptionResponse({ error: 'Transcription was cancelled.' }, 499);
    return transcriptionResponse(
      {
        error:
          'Could not reach AI transcription. Try again or choose Browser speech in speech settings.',
      },
      502,
    );
  }
}
