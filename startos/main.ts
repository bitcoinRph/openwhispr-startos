import { i18n } from './i18n'
import { sdk } from './sdk'
import { storeJson } from './fileModels/store.json'
import { gatewayPort, webPort } from './utils'

export const main = sdk.setupMain(async ({ effects }) => {
  console.info(i18n('Starting OpenWhispr STT Server'))

  // Reactive read: changing the model, language or LLM settings restarts the
  // service
  const store = await storeJson.read((s) => s).const(effects)
  const token = store?.token ?? ''
  const model = store?.model ?? 'small'
  const language = store?.language ?? 'auto'

  const whisperSub = await sdk.SubContainer.of(
    effects,
    { imageId: 'openwhispr' },
    sdk.Mounts.of().mountVolume({
      volumeId: 'main',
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
  }
  if (store?.llmBaseUrl && store?.llmModel) {
    // LLM_PROMPT is left unset on purpose. The gateway's own cleanup prompt
    // tells the model not to answer questions found in the dictation, applies
    // the app's custom words and tone, and is the only prompt for which the
    // gateway rejects a cleanup that dropped a quarter of the words.
    gatewayEnv.LLM_BASE_URL = store.llmBaseUrl
    gatewayEnv.LLM_MODEL = store.llmModel
    // Gateway v13 fails /v1/text/* closed: with AUTH_ENABLED unset it answers
    // 403 text_routes_closed unless TEXT_ROUTES_OPEN is set, which would break
    // cleanup and edit. Opened only alongside a configured LLM, since the
    // gateway registers those routes solely when one is set.
    gatewayEnv.TEXT_ROUTES_OPEN = 'true'
  }

  return sdk.Daemons.of(effects)
    .addDaemon('whisper', {
      subcontainer: whisperSub,
      exec: {
        command: ['node', '/app/server.js'],
        env: {
          OW_TOKEN: token,
          OW_MODEL: model,
          OW_LANGUAGE: language,
          PORT: String(webPort),
        },
      },
      ready: {
        display: i18n('Speech-to-Text Engine'),
        fn: () =>
          sdk.healthCheck.checkPortListening(effects, webPort, {
            successMessage: i18n(
              'The transcription server is listening. On first start, transcription begins once the speech model finishes downloading.',
            ),
            errorMessage: i18n('The transcription server is not ready'),
          }),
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
})
