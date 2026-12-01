import { getErrorMessage } from '../shared/errors.ts';
import type {
  Environment,
  ExecutionContext,
  StaticAsset,
  ModelConnection,
  SavedConnectionState,
} from './types.ts';
import type { Drawing, QualityImage } from '../shared/scene.ts';
import { getGenerationSettings } from './generation-settings.ts';
import { validateScene, sceneText } from '../client/scene.ts';
import { validateRichScene, richLayouts } from '../client/rich-scene.ts';
import { validateBehaviorScene } from '../client/behaviors.ts';
import { validateExplanationScene } from '../client/explanations.ts';
import {
  freeformLimits,
  validateFreeformScene,
  validateFreeformDrawing,
} from '../client/freeform.ts';
import { validateQualityImage, validateQualityCandidate } from '../client/visual-quality.ts';
import { visualModelRoutes, visualReasoning } from './model-routing.ts';
import {
  readRememberedConnection,
  rememberConnection,
  forgetConnectionCookie,
  readAppConnection,
  saveAppConnection,
  forgetAppConnection,
} from './connection-store.ts';
import { handleTraffic, recordTrafficDrawing } from './traffic.ts';
import { createTranscriptionSession } from './transcription.ts';
import { validateComponentManifests } from '../shared/components.ts';
function createJsonResponse(value: unknown, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      ...extraHeaders,
    },
  });
}
export async function handleRequest(
  request: Request,
  environment: Environment = {},
  fetchProvider: typeof fetch = fetch,
  staticAssets: Record<string, StaticAsset> = {},
  executionContext?: ExecutionContext,
) {
  const requestUrl = new URL(request.url);
  // Sites supplies the verified identity headers. Link visitors share the
  // saved model/quota; changing that connection remains an owner operation.
  const siteOwnerEmail =
    typeof environment.CANVAS_OWNER_EMAIL === 'string'
      ? environment.CANVAS_OWNER_EMAIL.trim().toLowerCase()
      : '';
  const canManageModelConnection =
    !siteOwnerEmail ||
    request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase() === siteOwnerEmail;
  if (
    requestUrl.pathname === '/api/connection' &&
    ['POST', 'DELETE'].includes(request.method) &&
    !canManageModelConnection
  )
    return createJsonResponse(
      {
        error: 'Only the canvas owner can change the shared model connection.',
      },
      403,
    );
  if (
    requestUrl.pathname.startsWith('/api/') &&
    request.headers.get('Origin') &&
    request.headers.get('Origin') !== requestUrl.origin
  )
    return createJsonResponse(
      {
        error: 'Request origin is not allowed.',
      },
      403,
    );
  if (requestUrl.pathname.startsWith('/api/traffic')) {
    return await handleTraffic(
      request,
      environment,
      Boolean(siteOwnerEmail && canManageModelConnection),
    );
  }
  let browserConnection: ModelConnection | null = null;
  let savedConnectionState: SavedConnectionState = {
    available: false,
    initialized: false,
    connection: null,
  };
  if (requestUrl.pathname.startsWith('/api/')) {
    browserConnection = await readRememberedConnection(request, environment);
    try {
      savedConnectionState = await readAppConnection(request, environment);
    } catch {
      return createJsonResponse(
        {
          error: 'The saved app connection is temporarily unavailable. Please try again.',
          code: 'APP_CONNECTION_UNAVAILABLE',
        },
        503,
      );
    }
    if (
      canManageModelConnection &&
      !environment.OPENAI_API_KEY &&
      savedConnectionState.available &&
      !savedConnectionState.initialized &&
      browserConnection
    ) {
      try {
        await saveAppConnection(
          request,
          environment,
          browserConnection.key,
          browserConnection.model,
        );
        savedConnectionState = {
          available: true,
          initialized: true,
          connection: browserConnection,
        };
      } catch {
        return createJsonResponse(
          {
            error: 'Your connection could not be saved for the app. Please try again.',
          },
          503,
        );
      }
    }
  }
  const modelConnection = savedConnectionState.available
    ? savedConnectionState.connection
    : browserConnection;
  if (requestUrl.pathname === '/api/config' && request.method === 'GET') {
    const headers: Record<string, string> = {};
    if (browserConnection && savedConnectionState.available)
      headers['Set-Cookie'] = forgetConnectionCookie();
    else if (browserConnection && !environment.OPENAI_API_KEY) {
      try {
        headers['Set-Cookie'] = (await rememberConnection(
          request,
          environment,
          browserConnection.key,
          browserConnection.model,
        ))!;
      } catch {}
    }
    return createJsonResponse(
      {
        configured: Boolean(environment.OPENAI_API_KEY || modelConnection),
        canManageModel: canManageModelConnection,
        trafficOwner: Boolean(siteOwnerEmail && canManageModelConnection),
        trafficEnabled: Boolean(environment.DB),
        provider: 'OpenAI',
        model: environment.OPENAI_API_KEY
          ? environment.OPENAI_MODEL || 'gpt-4.1-mini'
          : modelConnection?.model || 'gpt-4.1-mini',
        visual_models: visualModelRoutes(environment),
        visual_review: 'scoped-pixels',
        transcription: 'realtime',
        connectionSource: environment.OPENAI_API_KEY
          ? 'server'
          : modelConnection
            ? savedConnectionState.available
              ? 'app'
              : 'browser'
            : 'none',
        rememberingEnabled: Boolean(environment.OPENAI_API_KEY || environment.CANVAS_COOKIE_SECRET),
        appStorageReady: savedConnectionState.available,
        setupRequired: !environment.OPENAI_API_KEY && !modelConnection,
      },
      200,
      headers,
    );
  }
  if (requestUrl.pathname === '/api/connection' && request.method === 'DELETE') {
    if (request.headers.get('Origin') && request.headers.get('Origin') !== requestUrl.origin)
      return createJsonResponse(
        {
          error: 'Request origin is not allowed.',
        },
        403,
      );
    try {
      await forgetAppConnection(environment);
    } catch {
      return createJsonResponse(
        {
          error: 'The app connection could not be removed. Please try again.',
        },
        503,
      );
    }
    return createJsonResponse(
      {
        forgotten: true,
        configured: Boolean(environment.OPENAI_API_KEY),
        model: environment.OPENAI_MODEL || 'gpt-4.1-mini',
        connectionSource: environment.OPENAI_API_KEY ? 'server' : 'none',
      },
      200,
      {
        'Set-Cookie': forgetConnectionCookie(),
      },
    );
  }
  if (requestUrl.pathname === '/api/transcription/session') {
    return createTranscriptionSession(
      request,
      environment.OPENAI_API_KEY || modelConnection?.key || '',
      fetchProvider,
    );
  }
  const isConnectionCheck = requestUrl.pathname === '/api/connection';
  const isRefinementRequest = requestUrl.pathname === '/api/refine';
  const isReviewRequest = requestUrl.pathname === '/api/review';
  if (
    isConnectionCheck ||
    requestUrl.pathname === '/api/scene' ||
    isRefinementRequest ||
    isReviewRequest
  ) {
    if (request.method !== 'POST')
      return createJsonResponse(
        {
          error: 'Use POST for diagram generation.',
        },
        405,
      );
    if (request.headers.get('Origin') && request.headers.get('Origin') !== requestUrl.origin)
      return createJsonResponse(
        {
          error: 'Request origin is not allowed.',
        },
        403,
      );
    if (!request.headers.get('Content-Type')?.startsWith('application/json'))
      return createJsonResponse(
        {
          error: 'Send JSON.',
        },
        415,
      );
    const maximumRequestBytes = isRefinementRequest || isReviewRequest ? 8 * 1024 * 1024 : 384000;
    if (Number(request.headers.get('Content-Length') || 0) > maximumRequestBytes)
      return createJsonResponse(
        {
          error: 'Transcript, drawing or image too large.',
        },
        413,
      );
    let requestBody;
    try {
      const requestReader = request.body?.getReader();
      if (!requestReader)
        return createJsonResponse(
          {
            error: 'A transcript is required.',
          },
          400,
        );
      const requestChunks: Uint8Array[] = [];
      let requestSizeBytes = 0;
      for (;;) {
        const { value, done } = await requestReader.read();
        if (done) break;
        requestSizeBytes += value.byteLength;
        if (requestSizeBytes > maximumRequestBytes) {
          await requestReader.cancel();
          return createJsonResponse(
            {
              error: 'Transcript, drawing or image too large.',
            },
            413,
          );
        }
        requestChunks.push(value);
      }
      const data = new Uint8Array(requestSizeBytes);
      let writeOffset = 0;
      for (const chunk of requestChunks) {
        data.set(chunk, writeOffset);
        writeOffset += chunk.length;
      }
      requestBody = JSON.parse(new TextDecoder().decode(data));
    } catch {
      return createJsonResponse(
        {
          error: 'Invalid request body.',
        },
        400,
      );
    }
    if (
      !requestBody ||
      typeof requestBody !== 'object' ||
      Array.isArray(requestBody) ||
      (!isConnectionCheck &&
        (typeof requestBody.transcript !== 'string' || !requestBody.transcript.trim()))
    )
      return createJsonResponse(
        {
          error: 'A transcript is required.',
        },
        400,
      );
    if (!isConnectionCheck && requestBody.transcript.length > 24000)
      return createJsonResponse(
        {
          error: 'This session is full. Export the diagram, then start a new session.',
        },
        413,
      );
    const suppliedKeyAllowed =
      canManageModelConnection &&
      (isConnectionCheck || !savedConnectionState.available || !savedConnectionState.initialized);
    const apiKey =
      environment.OPENAI_API_KEY ||
      (isConnectionCheck &&
      typeof requestBody.sessionKey === 'string' &&
      requestBody.sessionKey.trim()
        ? requestBody.sessionKey.trim()
        : modelConnection?.key) ||
      (suppliedKeyAllowed && typeof requestBody.sessionKey === 'string'
        ? requestBody.sessionKey.trim()
        : '');
    if (!apiKey)
      return createJsonResponse(
        {
          error:
            'Connect an OpenAI model to interpret your speech. No model API credential is configured.',
          code: 'MODEL_NOT_CONFIGURED',
        },
        503,
      );
    if (apiKey.length > 512)
      return createJsonResponse(
        {
          error: 'Invalid API credential.',
        },
        400,
      );
    const isComponentRequest = !isConnectionCheck && requestBody.visualProtocol === 7;
    const isPixelQualityRequest =
      !isConnectionCheck && (requestBody.visualProtocol === 6 || isComponentRequest);
    let componentManifests;
    try {
      componentManifests = isComponentRequest
        ? validateComponentManifests(requestBody.components ?? [])
        : [];
    } catch {
      return createJsonResponse({ error: 'The offered visual components are invalid.' }, 400);
    }
    if (isReviewRequest && !isPixelQualityRequest)
      return createJsonResponse(
        {
          error: 'Visual review requires the current pixel-backed protocol.',
        },
        400,
      );
    const modelRole = isPixelQualityRequest
      ? isReviewRequest
        ? 'review'
        : isRefinementRequest
          ? 'refine'
          : 'main'
      : null;
    const modelName = modelRole
      ? String(visualModelRoutes(environment)[modelRole])
      : environment.OPENAI_API_KEY
        ? environment.OPENAI_MODEL || 'gpt-4.1-mini'
        : String(requestBody.model || modelConnection?.model || 'gpt-4.1-mini');
    if (!/^[a-zA-Z0-9._:-]{1,100}$/.test(modelName))
      return createJsonResponse(
        {
          error: 'Invalid model name.',
        },
        400,
      );
    const isFreeformRequest =
      !isConnectionCheck &&
      (requestBody.visualProtocol === 5 || isPixelQualityRequest || isRefinementRequest);
    let refinementScope: Drawing | null = null;
    let currentImage: QualityImage | null = null;
    let candidateImage: QualityImage | null = null;
    let candidateScope: Drawing | null = null;
    if (isRefinementRequest || isReviewRequest) {
      try {
        refinementScope = validateFreeformDrawing(requestBody.scope);
        if (
          requestBody.scope_id !== refinementScope!.id ||
          !Number.isInteger(requestBody.base_version) ||
          requestBody.base_version < 1 ||
          requestBody.base_version > 1000000
        )
          throw Error();
      } catch {
        return createJsonResponse(
          {
            error: 'The drawing refinement scope is invalid.',
          },
          400,
        );
      }
      if (isPixelQualityRequest) {
        try {
          currentImage = validateQualityImage(requestBody.current_image);
          if (isReviewRequest) {
            candidateImage = validateQualityImage(requestBody.candidate_image);
            candidateScope = validateQualityCandidate(
              refinementScope,
              requestBody.candidate_scope,
              requestBody.base_version,
            );
          }
        } catch (error) {
          return createJsonResponse(
            {
              error: getErrorMessage(error),
              code: 'VISUAL_REVIEW_INPUT_INVALID',
            },
            400,
          );
        }
      }
    }
    const isExplanationRequest = !isConnectionCheck && requestBody.visualProtocol === 4;
    const isBehaviorRequest =
      !isConnectionCheck && (requestBody.visualProtocol === 3 || isExplanationRequest);
    const isRichSceneRequest =
      !isConnectionCheck && (requestBody.visualProtocol === 2 || isBehaviorRequest);
    let previous;
    try {
      previous = isFreeformRequest
        ? validateFreeformScene(
            requestBody.previous?.type === 'freeform'
              ? requestBody.previous
              : {
                  title: '',
                  type: 'freeform',
                  drawings: [],
                },
          )
        : isExplanationRequest && Array.isArray(requestBody.previous?.illustrations)
          ? validateExplanationScene(requestBody.previous)
          : isBehaviorRequest && Array.isArray(requestBody.previous?.behaviors)
            ? validateBehaviorScene(requestBody.previous)
            : isRichSceneRequest && Array.isArray(requestBody.previous?.groups)
              ? validateRichScene(requestBody.previous)
              : validateScene(requestBody.previous);
    } catch {
      previous = {
        title: '',
        type: 'flow',
        nodes: [],
        edges: [],
      };
    }
    if (isRichSceneRequest && !previous.nodes.length) previous.title = '';
    const layout = (isRichSceneRequest
      ? ['auto', ...richLayouts]
      : ['auto', 'flow', 'architecture', 'mindmap', 'cards']
    ).includes(requestBody.layout)
      ? requestBody.layout
      : 'auto';
    const isSemanticRequest =
      !isConnectionCheck &&
      (requestBody.visualProtocol === 1 || isRichSceneRequest || isFreeformRequest);
    const changeStart =
      Number.isInteger(requestBody.changeStart) &&
      requestBody.changeStart >= 0 &&
      requestBody.changeStart <= requestBody.transcript?.length
        ? requestBody.changeStart
        : 0;
    const previousDrawings = previous.drawings ?? [];
    const visualInput: Record<string, unknown> =
      isRefinementRequest || isReviewRequest
        ? {
            scope_id: refinementScope!.id,
            base_version: requestBody.base_version,
            scope: refinementScope,
            ...(isReviewRequest
              ? {
                  candidate_scope: candidateScope,
                  changed: requestBody.changed === true,
                }
              : {}),
            pass: Number.isInteger(requestBody.pass)
              ? Math.min(3, Math.max(1, requestBody.pass))
              : 1,
            context:
              requestBody.context && typeof requestBody.context === 'object'
                ? {
                    title: sceneText(requestBody.context.title).slice(0, 120),
                    scope_description: refinementScope!.description,
                    neighboring_scopes: Array.isArray(requestBody.context.neighboring_scopes)
                      ? requestBody.context.neighboring_scopes
                          .slice(0, 4)
                          .map((n: { id?: unknown; label?: unknown; description?: unknown }) => ({
                            id: sceneText(n.id).slice(0, 80),
                            label: sceneText(n.label).slice(0, 100),
                            description: sceneText(n.description).slice(0, 600),
                          }))
                      : [],
                  }
                : {},
            previous_visual_findings:
              isPixelQualityRequest &&
              requestBody.feedback &&
              typeof requestBody.feedback === 'object'
                ? JSON.stringify(requestBody.feedback).slice(0, 8000)
                : '',
            recent_context: requestBody.transcript.slice(-6000),
          }
        : isSemanticRequest
          ? {
              requested_layout: layout,
              previous_scene: isFreeformRequest
                ? {
                    title: previous.title,
                    type: 'freeform',
                    drawings: previousDrawings,
                  }
                : previous,
              ...(isFreeformRequest
                ? {
                    workspace_budget: {
                      maximum_drawings: freeformLimits.scopes,
                      remaining_drawings: freeformLimits.scopes - previousDrawings.length,
                      maximum_primitives: freeformLimits.total,
                      remaining_primitives:
                        freeformLimits.total -
                        previousDrawings.reduce(
                          (total, drawing) => total + drawing.primitives.length,
                          0,
                        ),
                      coordinate_extent: freeformLimits.extent,
                    },
                  }
                : {}),
              change_type: ['addition', 'revision', 'presentation'].includes(requestBody.changeType)
                ? requestBody.changeType
                : 'revision',
              recent_context: requestBody.transcript.slice(
                Math.max(0, changeStart - 2400),
                changeStart,
              ),
              latest_change: requestBody.transcript.slice(changeStart),
            }
          : {
              requested_layout: layout,
              previous_scene: previous,
              transcript: requestBody.transcript,
            };
    visualInput.appearance = {
      mode: requestBody.appearance === 'dark' ? 'dark' : 'light',
      color_policy:
        'Vector colors are canonical. The renderer adapts ink/surfaces and contrast for this appearance while preserving semantic hues. Judge the actual supplied pixels; do not infer facts from theme colors.',
    };
    if (
      isFreeformRequest &&
      !isRefinementRequest &&
      !isReviewRequest &&
      typeof requestBody.drawingRepair?.reason === 'string' &&
      typeof requestBody.drawingRepair?.rejectedPatch === 'string'
    )
      visualInput.correction_request = {
        validation_error: sceneText(requestBody.drawingRepair.reason).slice(0, 600),
        rejected_patch: requestBody.drawingRepair.rejectedPatch.slice(0, 24000),
      };
    if (isComponentRequest && !isRefinementRequest && !isReviewRequest)
      visualInput.reusable_components = componentManifests;
    const userContent =
      isPixelQualityRequest && (isRefinementRequest || isReviewRequest)
        ? [
            {
              type: 'input_text',
              text: JSON.stringify(visualInput) + '\nCURRENT drawing pixels:',
            },
            {
              type: 'input_image',
              image_url: currentImage!.data_url,
              detail: 'high',
            },
            ...(isReviewRequest
              ? [
                  {
                    type: 'input_text',
                    text: 'CANDIDATE drawing pixels. Compare these rendered pixels against CURRENT and the protected brief:',
                  },
                  {
                    type: 'input_image',
                    image_url: candidateImage!.data_url,
                    detail: 'high',
                  },
                ]
              : []),
          ]
        : JSON.stringify(visualInput);
    const generationSettings = getGenerationSettings({
      isPixelQualityRequest,
      isReviewRequest,
      isRefinementRequest,
      isFreeformRequest,
      isExplanationRequest,
      isBehaviorRequest,
      isRichSceneRequest,
      isSemanticRequest,
      isComponentRequest,
      componentManifests,
    });
    let providerResponse;
    try {
      providerResponse = await fetchProvider('https://api.openai.com/v1/responses', {
        method: 'POST',
        signal: AbortSignal.any([
          request.signal,
          AbortSignal.timeout(isPixelQualityRequest ? 85000 : 35000),
        ]),
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(
          isConnectionCheck
            ? {
                model: modelName,
                store: false,
                max_output_tokens: 32,
                input: 'Reply with the single word ready.',
              }
            : {
                model: modelName,
                stream: true,
                store: false,
                ...(isPixelQualityRequest
                  ? visualReasoning(modelName, modelRole, environment)
                  : {}),
                ...((isBehaviorRequest || isFreeformRequest) && /^gpt-4\.1(?:-|$)/.test(modelName)
                  ? {
                      temperature: 0.2,
                    }
                  : {}),
                max_output_tokens: generationSettings.maximumOutputTokens,
                instructions: generationSettings.modelInstructions,
                input: [
                  {
                    role: 'user',
                    content: userContent,
                  },
                ],
                text: {
                  format: {
                    type: 'json_schema',
                    name: generationSettings.responseFormatName,
                    strict: true,
                    schema: generationSettings.responseSchema,
                  },
                },
              },
        ),
      });
    } catch (error) {
      return createJsonResponse(
        {
          error:
            error instanceof Error && error.name === 'TimeoutError'
              ? 'The model timed out. Try again.'
              : 'Could not reach the model. Check the connection and try again.',
        },
        502,
      );
    }
    if (!providerResponse.ok) {
      const status = providerResponse.status;
      let providerCode = '';
      try {
        providerCode = (await providerResponse.json()).error?.code || '';
      } catch {}
      const messages: Record<number, string> = {
        401: 'The API key was rejected. Reconnect with a valid key.',
        403: 'This API key cannot access the model.',
        404: 'That model is unavailable to this API key. Choose another model.',
        429: 'The model account has reached a quota or rate limit. Check billing or try again shortly.',
      };
      const creditError = [
        'insufficient_quota',
        'credit_balance_exhausted',
        'organization_spend_limit_exceeded',
        'project_spend_limit_exceeded',
        'organization_usage_limit_exceeded',
      ].includes(providerCode);
      const error = creditError
        ? 'This API account has no available credit or has reached a spending limit. Check its API billing and limits, then try again.'
        : messages[status] ||
          'The model could not complete the request. Check the selected model and try again.';
      return createJsonResponse(
        {
          error,
          upstream_status: status,
        },
        [401, 403, 404, 429].includes(status) ? status : 502,
      );
    }
    if (isConnectionCheck) {
      let result: {
        status?: string;
        output?: { type?: string; content?: { type?: string; text?: string }[] }[];
      };
      try {
        result = await providerResponse.json();
      } catch {
        return createJsonResponse(
          {
            error: 'The model returned an unreadable connection check. Try again.',
          },
          502,
        );
      }
      const hasText =
        Array.isArray(result?.output) &&
        result.output.some(
          (item) =>
            item.type === 'message' &&
            item.content?.some((content) => content.type === 'output_text' && content.text),
        );
      if (result.status !== 'completed' || !hasText)
        return createJsonResponse(
          {
            error:
              'The model did not complete the connection check. Try again or choose another model.',
          },
          502,
        );
      if (environment.OPENAI_API_KEY)
        return createJsonResponse({
          connected: true,
          model: modelName,
          remembered: true,
          connectionSource: 'server',
        });
      if (savedConnectionState.available) {
        try {
          await saveAppConnection(request, environment, apiKey, modelName);
        } catch {
          return createJsonResponse(
            {
              error: 'The key worked, but the app connection could not be saved. Please try again.',
            },
            503,
          );
        }
        return createJsonResponse(
          {
            connected: true,
            model: modelName,
            remembered: true,
            connectionSource: 'app',
          },
          200,
          {
            'Set-Cookie': forgetConnectionCookie(),
          },
        );
      }
      let cookie;
      try {
        cookie = await rememberConnection(request, environment, apiKey, modelName);
      } catch {
        return createJsonResponse(
          {
            error: 'The key worked, but this browser connection could not be saved. Try again.',
          },
          503,
        );
      }
      return createJsonResponse(
        {
          connected: true,
          model: modelName,
          ...(cookie
            ? {
                remembered: true,
                connectionSource: 'browser',
              }
            : {}),
        },
        200,
        cookie
          ? {
              'Set-Cookie': cookie,
            }
          : {},
      );
    }
    const connectionHeaders: Record<string, string> = {};
    // Existing open tabs can migrate their verified in-memory key without re-entry.
    if (
      canManageModelConnection &&
      !environment.OPENAI_API_KEY &&
      savedConnectionState.available &&
      !savedConnectionState.initialized
    ) {
      try {
        await saveAppConnection(request, environment, apiKey, modelName);
      } catch {
        /* The live stream can continue if storage is temporarily unavailable. */
      }
    } else if (
      !environment.OPENAI_API_KEY &&
      !savedConnectionState.available &&
      !browserConnection &&
      environment.CANVAS_COOKIE_SECRET
    ) {
      try {
        connectionHeaders['Set-Cookie'] = (await rememberConnection(
          request,
          environment,
          apiKey,
          modelName,
        ))!;
      } catch {
        /* Keep the live diagram working if persistence is temporarily unavailable. */
      }
    }
    if (requestUrl.pathname === '/api/scene') {
      const traffic = recordTrafficDrawing(request, environment).catch(() => {});
      if (executionContext?.waitUntil) executionContext.waitUntil(traffic);
      else await traffic;
    }
    return new Response(providerResponse.body, {
      headers: {
        ...connectionHeaders,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Model': modelName,
        ...(isPixelQualityRequest
          ? {
              'X-Visual-Protocol': isComponentRequest ? '7' : '6',
              'X-Model-Role': modelRole!,
            }
          : {}),
      },
    });
  }
  if (requestUrl.pathname.startsWith('/api/'))
    return createJsonResponse(
      {
        error: 'Not found.',
      },
      404,
    );
  if (!['GET', 'HEAD'].includes(request.method))
    return new Response('Method not allowed', {
      status: 405,
    });
  const staticFile = staticAssets[requestUrl.pathname];
  if (!staticFile)
    return new Response('Not found', {
      status: 404,
    });
  const payload = staticFile.base64
    ? Uint8Array.from(atob(staticFile.base64), (char) => char.charCodeAt(0))
    : staticFile.content;
  return new Response(request.method === 'HEAD' ? null : payload, {
    headers: {
      'Content-Type': staticFile.type,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' https://api.openai.com wss://api.openai.com; object-src 'none'; base-uri 'self'",
    },
  });
}
