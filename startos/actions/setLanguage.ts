import { i18n } from '../i18n'
import { sdk } from '../sdk'
import { storeJson } from '../fileModels/store.json'
import { isLanguage, languages } from '../utils'

const { InputSpec, Value } = sdk

export const inputSpec = InputSpec.of({
  language: Value.select({
    name: i18n('Spoken Language'),
    description: i18n(
      'The language you dictate in. Whisper models transcribe faster with a fixed language, because auto-detect adds a detection pass to every recording. Parakeet detects the language itself and ignores this setting. A language chosen in the client app, for example in Diction, takes precedence.',
    ),
    default: 'auto',
    values: languages,
  }),
})

export const setLanguage = sdk.Action.withInput(
  'set-language',

  async ({ effects }) => ({
    name: i18n('Set Spoken Language'),
    description: i18n(
      'Choose the language you dictate in, or let the model detect it',
    ),
    warning: null,
    allowedStatuses: 'any',
    group: null,
    visibility: 'enabled',
  }),

  inputSpec,

  // Pre-fill with the current language
  async ({ effects }) => {
    const language = await storeJson.read((s) => s.language).once()
    return { language: isLanguage(language) ? language : ('auto' as const) }
  },

  // Save to store — the reactive read in main.ts restarts the service
  async ({ effects, input }) => {
    await storeJson.merge(effects, { language: input.language })
  },
)
