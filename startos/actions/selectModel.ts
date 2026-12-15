import { i18n } from '../i18n'
import { sdk } from '../sdk'
import { storeJson } from '../fileModels/store.json'
import { defaultModel, isSpeechModel } from '../utils'

const { InputSpec, Value } = sdk

export const inputSpec = InputSpec.of({
  model: Value.select({
    name: i18n('Speech Model'),
    description: i18n(
      'Parakeet is the fastest model and covers English and 24 other European languages. Whisper models cover about 100 languages; larger ones are more accurate but slower. All models run 100% locally on your server.',
    ),
    warning: i18n(
      'Switching models downloads the new model on next start (75 MB – 1.6 GB). Transcription is unavailable until the download completes.',
    ),
    default: defaultModel,
    values: {
      'parakeet-tdt-0.6b-v3-q4_k':
        'Parakeet TDT v3 (416 MB — recommended: fastest, 25 European languages)',
      'parakeet-tdt-0.6b-v3-q8_0':
        'Parakeet TDT v3, 8-bit (670 MB — less compressed, slower)',
      tiny: 'Whisper tiny (75 MB — fastest Whisper, lowest accuracy)',
      base: 'Whisper base (142 MB — fast, modest accuracy)',
      small: 'Whisper small (466 MB — balanced, about 100 languages)',
      medium: 'Whisper medium (1.5 GB — more accurate, slow)',
      'large-v3-turbo-q5_0':
        'Whisper large-v3-turbo, compressed (574 MB — accurate, very slow on a CPU)',
      'large-v3-turbo':
        'Whisper large-v3-turbo (1.6 GB — accurate, very slow on a CPU)',
    },
  }),
})

export const selectModel = sdk.Action.withInput(
  'select-model',

  async ({ effects }) => ({
    name: i18n('Select Speech Model'),
    description: i18n(
      'Choose which local speech recognition model to use for transcription',
    ),
    warning: null,
    allowedStatuses: 'any',
    group: null,
    visibility: 'enabled',
  }),

  inputSpec,

  // Pre-fill with the current model
  async ({ effects }) => {
    const model = await storeJson.read((s) => s.model).once()
    return { model: isSpeechModel(model) ? model : defaultModel }
  },

  // Save to store — the reactive read in main.ts restarts the service
  async ({ effects, input }) => {
    await storeJson.merge(effects, { model: input.model })
  },
)
