import { i18n } from '../i18n'
import { sdk } from '../sdk'
import { storeJson } from '../fileModels/store.json'

const { InputSpec, Value } = sdk

export const inputSpec = InputSpec.of({
  voiceEditing: Value.toggle({
    name: i18n('Voice Editing'),
    description: i18n(
      'Makes the edit mode of the Diction keyboard work with this server. Spoken corrections are applied at once and need no AI model: "change Monday to Tuesday", "delete the last sentence", "I meant sale", or the words said again correctly. Turn this off to go back to the behaviour before version 0.3.0.',
    ),
    default: true,
  }),
  llmBaseUrl: Value.text({
    name: i18n('AI Model Address (optional)'),
    description: i18n(
      'Address of an OpenAI-compatible language model on your own network. It is used for instructions that need one, such as "make this more formal", and for the dictation cleanup of the Diction app. Ollama: http://<ollama-address>:11434/v1. Open WebUI: http://<open-webui-address>:8080/api, together with an API key. Leave empty to use voice editing without a model.',
    ),
    default: null,
    required: false,
    placeholder: 'http://ollama.startos:11434/v1',
    patterns: [
      {
        regex: '^\\s*https?://\\S+\\s*$',
        description: i18n('The address must start with http:// or https://'),
      },
    ],
  }),
  llmModel: Value.text({
    name: i18n('AI Model Name'),
    description: i18n(
      'The model to use, written exactly as the model server lists it, for example llama3.2:3b. It must already be downloaded on that server.',
    ),
    default: null,
    required: false,
    placeholder: 'llama3.2:3b',
  }),
  llmApiKey: Value.text({
    name: i18n('API Key (optional)'),
    description: i18n(
      'Only for a model server that asks for a key, such as Open WebUI (Settings > Account > API Keys). Ollama on its own needs none.',
    ),
    default: null,
    required: false,
    masked: true,
  }),
})

export const configureLlmCleanup = sdk.Action.withInput(
  // The id predates voice editing; changing it would orphan the action on
  // servers that already have the service.
  'configure-llm-cleanup',

  async ({ effects }) => ({
    name: i18n('Configure AI Editing and Cleanup'),
    description: i18n(
      'Voice editing for the Diction keyboard, and the optional language model on your own network that it and dictation cleanup can use. Nothing leaves your network.',
    ),
    warning: null,
    allowedStatuses: 'any',
    group: null,
    visibility: 'enabled',
  }),

  inputSpec,

  // Pre-fill with current values
  async ({ effects }) => {
    const store = await storeJson.read((s) => s).once()
    return {
      voiceEditing: store?.voiceEditing !== false,
      llmBaseUrl: store?.llmBaseUrl || null,
      llmModel: store?.llmModel || null,
      llmApiKey: store?.llmApiKey || null,
    }
  },

  // Save to store — the reactive read in main.ts restarts the service. An
  // emptied field is stored as an empty string, which main.ts reads as unset.
  async ({ effects, input }) => {
    await storeJson.merge(effects, {
      voiceEditing: input.voiceEditing,
      llmBaseUrl: input.llmBaseUrl?.trim() ?? '',
      llmModel: input.llmModel?.trim() ?? '',
      llmApiKey: input.llmApiKey?.trim() ?? '',
    })
  },
)
