import { z } from '@start9labs/start-sdk'
import { i18n } from './i18n'
import { sdk } from './sdk'
import { storeJson } from './fileModels/store.json'
import { gatewayPort, webPort } from './utils'

// The part of the shim's /health reply the dashboard reports.
const engineSpeed = z.object({
  speed: z.object({
    // seconds of audio per second of computing, over the last 30 requests
    realtimeFactor: z.number().positive(),
    // share of the time the engine's threads waited for a free CPU core
    waitingForCpu: z.number(),
  }),
})

// From this share on, the dashboard says other work is slowing the engine.
// It is 0 on an idle server; one other busy process on a four-core machine
// measured 0.24.
const waitingWorthReporting = 0.1

// What the engine health check says once the server is listening: how fast
// recent dictations ran, or that other work on the server is slowing them.
// Null until there is a measurement, and on any error, so that this can only
// ever add detail to the health check and never fail it.
const speedMessage = async (): Promise<string | null> => {
  try {
    const res = await fetch(`http://localhost:${webPort}/health`, {
      signal: AbortSignal.timeout(2000),
    })
    const parsed = engineSpeed.safeParse(await res.json())
    if (!parsed.success) return null
    const { realtimeFactor, waitingForCpu } = parsed.data.speed
    return waitingForCpu >= waitingWorthReporting
      ? i18n(
          'The transcription server is ready, but other work on this server is taking processor time from it: during recent dictations the engine waited ${share}% of the time for a free processor core. Dictation is slower while that lasts.',
          { share: Math.round(waitingForCpu * 100) },
        )
      : i18n(
          'The transcription server is ready. Recent dictations were transcribed ${speed} times faster than real time.',
          { speed: Math.round(realtimeFactor * 10) / 10 },
        )
  } catch {
    return null
  }
}

// The part of the shim's /health reply about voice editing.
const editingState = z.object({
  editing: z.object({
    model: z.string().nullable(),
    // null until the model server has been asked
    modelReachable: z.boolean().nullable(),
    problem: z.string().nullable(),
  }),
})

type Health =
  | { result: 'success' | 'starting'; message: string | null }
  | { result: 'failure' | 'loading'; message: string }

// What the Voice Editing health check says. A model that is configured but
// does not answer fails the check and says why: until 0.3.0 that failure was
// silent, and the app's edit button simply did nothing.
const editingHealth = async (
  model: string,
  address: string,
): Promise<Health> => {
  try {
    const res = await fetch(`http://localhost:${webPort}/health`, {
      signal: AbortSignal.timeout(2000),
    })
    const parsed = editingState.safeParse(await res.json())
    if (!parsed.success) {
      return { result: 'failure', message: i18n('Voice editing is not ready') }
    }
    const { modelReachable, problem } = parsed.data.editing
    if (!model) {
      return {
        result: 'success',
        message: i18n(
          'Ready. Spoken corrections are applied at once, without an AI model: "change Monday to Tuesday", "delete the last sentence", or the words said again correctly. Instructions such as "make this more formal", and the app\'s Polish, AI chat, Write in and dictation cleanup, need a model: add one with the action Configure AI Editing and Cleanup.',
        ),
      }
    }
    if (modelReachable === null) {
      return { result: 'loading', message: i18n('Checking the AI model') }
    }
    if (modelReachable) {
      return {
        result: 'success',
        message: i18n(
          'Ready. Spoken corrections are applied at once; other instructions, Polish, AI chat, Write in and dictation cleanup go to ${model}.',
          { model },
        ),
      }
    }
    const rulesStillWork = i18n(
      'Spoken corrections still work; instructions that need the AI model, and dictation cleanup, do not.',
    )
    const reason =
      problem === 'unauthorized'
        ? i18n(
            'The AI model server at ${address} refused the request: the API key is missing or wrong. Enter it with the action Configure AI Editing and Cleanup.',
            { address },
          )
        : problem === 'not_found'
          ? i18n(
              'The address ${address} answers, but not as an OpenAI-compatible model server. Check the path: for Ollama it ends in /v1, for Open WebUI in /api.',
              { address },
            )
          : problem === 'model_missing'
            ? i18n(
                'The AI model server at ${address} has no model named ${model}. Check the name with the action Configure AI Editing and Cleanup; the service logs list the models it has.',
                { address, model },
              )
            : problem === 'certificate'
              ? i18n(
                  'The certificate of ${address} is not trusted from inside this service. Use the http:// address of the model server.',
                  { address },
                )
              : problem === 'unreachable'
                ? i18n(
                    'The AI model server at ${address} cannot be reached. Check the address and that the server is running.',
                    { address },
                  )
                : i18n(
                    'The AI model server at ${address} answered with an error. The service logs have the details.',
                    { address },
                  )
    return { result: 'failure', message: `${reason} ${rulesStillWork}` }
  } catch {
    return { result: 'failure', message: i18n('Voice editing is not ready') }
  }
}

export const main = sdk.setupMain(async ({ effects }) => {
  console.info(i18n('Starting OpenWhispr STT Server'))

  // Reactive read: changing the model, language or LLM settings restarts the
  // service
  const store = await storeJson.read((s) => s).const(effects)
  const token = store?.token ?? ''
  const model = store?.model ?? 'small'
  const language = store?.language ?? 'auto'
  const llmBaseUrl = store?.llmBaseUrl?.trim() ?? ''
  const llmModel = store?.llmModel?.trim() ?? ''
  const llmApiKey = store?.llmApiKey?.trim() ?? ''
  const llmConfigured = llmBaseUrl !== '' && llmModel !== ''
  const voiceEditing = store?.voiceEditing !== false

  const whisperSub = await sdk.SubContainer.of(
    effects,
    { imageId: 'openwhispr' },
    sdk.Mounts.of().mountVolume({
      volume: sdk.volumes.main,
      subpath: null,
      mountpoint: '/data',
      readonly: false,
    }),
    'openwhispr-sub',
  )

  const gatewaySub = await sdk.SubContainer.of(
    effects,
    { imageId: 'gateway' },
    sdk.Mounts.of(),
    'gateway-sub',
  )

  const gatewayEnv: Record<string, string> = {
    GATEWAY_PORT: String(gatewayPort),
    // Daemons share the service's network namespace, so the gateway reaches
    // the whisper shim over localhost.
    CUSTOM_BACKEND_URL: `http://localhost:${webPort}`,
    CUSTOM_BACKEND_AUTH: `Bearer ${token}`,
    CUSTOM_BACKEND_NEEDS_WAV: 'true',
    CUSTOM_BACKEND_CANONICAL_ID: `ggml-${model}`,
    // Transcribe each stretch of speech as soon as a pause ends it, instead of
    // the whole recording after the user stops. Only the audio since the last
    // pause is left at the end, so the wait no longer grows with the length of
    // the dictation. The gateway falls back to one request for the whole
    // recording whenever a segment fails or the engine cannot keep up.
    DICTION_SEGMENTED_FINAL: 'true',
    // Send the text so far while the user is still talking, for clients that
    // ask for it (the Diction app's "Live text" setting).
    DICTION_PREVIEW: 'chunked',
    // Live-text requests go to their own path on the shim, which is how the
    // shim knows nobody is waiting on them: a dictation's final text is never
    // queued behind one.
    DICTION_PREVIEW_URL: `http://localhost:${webPort}/preview`,
    DICTION_PREVIEW_AUTH: `Bearer ${token}`,
  }
  if (model.startsWith('parakeet-')) {
    // The gateway ends a segment at the first pause after this much speech
    // (8 s unless told otherwise). Parakeet transcribes 4 s pieces as well as
    // 8 s ones: 50 and 49 word errors in 1665 words, with the same
    // punctuation. Less audio is then left to transcribe when the user stops
    // (0.67 s of work instead of 0.94 s on the same recordings), and a
    // dictation that ends in a pause is usually finished before the tap.
    // Whisper needs the longer pieces: 4 s cost it 14 more errors in the same
    // 1665 words and more computing, so it keeps the gateway's own value.
    gatewayEnv.DICTION_SEGMENT_MIN_MS = '4000'
  }
  const whisperEnv: Record<string, string> = {
    OW_TOKEN: token,
    OW_MODEL: model,
    OW_LANGUAGE: language,
    PORT: String(webPort),
  }
  if (voiceEditing) {
    // The gateway's "language model" is the shim. Voice edits are carried out
    // there, most of them by rule in a millisecond; what needs a real model,
    // and everything that is not an edit, the shim passes on to the user's
    // model when one is configured. The gateway therefore reports edit mode
    // and Writing Tools to the app whether or not there is a model, and the
    // app's edit button has something to talk to.
    gatewayEnv.LLM_BASE_URL = `http://localhost:${webPort}/llm/v1`
    gatewayEnv.LLM_MODEL = llmModel || 'openwhispr-editor'
    gatewayEnv.LLM_API_KEY = token
    // The edit prompts are markers the shim recognises an edit by. LLM_PROMPT
    // (cleanup) is left unset on purpose: the gateway's own cleanup prompt
    // tells the model not to answer questions found in the dictation, applies
    // the app's custom words and tone, and is the only prompt for which the
    // gateway rejects a cleanup that dropped a quarter of the words.
    gatewayEnv.LLM_PROMPT_EDIT = '[openwhispr:edit]'
    gatewayEnv.LLM_PROMPT_EDIT_SELECTED = '[openwhispr:edit-selected]'
    // The gateway fails /v1/text/* closed (403 text_routes_closed) unless
    // this is set, which would break edit and cleanup from the app.
    gatewayEnv.TEXT_ROUTES_OPEN = 'true'
    if (llmConfigured) {
      whisperEnv.OW_LLM_BASE_URL = llmBaseUrl
      whisperEnv.OW_LLM_MODEL = llmModel
      if (llmApiKey) whisperEnv.OW_LLM_API_KEY = llmApiKey
    } else {
      // The app's chat needs a real model. Without one the gateway would
      // offer chat and send it to the shim, which has no answer.
      gatewayEnv.CHAT_PROVIDER = 'off'
      // The same for the vocabulary judge (gateway v17: which retyped words
      // belong in My Words). Off, the app is told so and does not ask.
      gatewayEnv.DICTION_VOCAB_JUDGE = '0'
    }
  } else if (llmConfigured) {
    // Voice editing switched off: the gateway talks to the model itself, as
    // it did before 0.3.0.
    gatewayEnv.LLM_BASE_URL = llmBaseUrl
    gatewayEnv.LLM_MODEL = llmModel
    if (llmApiKey) gatewayEnv.LLM_API_KEY = llmApiKey
    gatewayEnv.TEXT_ROUTES_OPEN = 'true'
  }

  return sdk.Daemons.of(effects)
    .addDaemon('whisper', {
      subcontainer: whisperSub,
      exec: {
        command: ['node', '/app/server.js'],
        env: whisperEnv,
      },
      ready: {
        display: i18n('Speech-to-Text Engine'),
        fn: async () => {
          const listening = await sdk.healthCheck.checkPortListening(
            effects,
            webPort,
            {
              successMessage: i18n(
                'The transcription server is listening. On first start, transcription begins once the speech model finishes downloading.',
              ),
              errorMessage: i18n('The transcription server is not ready'),
            },
          )
          if (listening.result !== 'success') return listening
          const message = await speedMessage()
          return message ? { ...listening, message } : listening
        },
      },
      requires: [],
    })
    .addDaemon('gateway', {
      subcontainer: gatewaySub,
      exec: {
        command: sdk.useEntrypoint(),
        env: gatewayEnv,
      },
      ready: {
        display: i18n('Keyboard Gateway'),
        fn: () =>
          sdk.healthCheck.checkPortListening(effects, gatewayPort, {
            successMessage: i18n('The Diction keyboard gateway is ready'),
            errorMessage: i18n('The Diction keyboard gateway is not ready'),
          }),
      },
      requires: ['whisper'],
    })
    .addHealthCheck('editing', {
      ready: {
        display: i18n('Voice Editing'),
        fn: async () =>
          voiceEditing
            ? editingHealth(llmConfigured ? llmModel : '', llmBaseUrl)
            : {
                result: 'disabled' as const,
                message: i18n(
                  'The built-in voice editor is switched off in the action Configure AI Editing and Cleanup.',
                ),
              },
      },
      requires: ['whisper'],
    })
})
