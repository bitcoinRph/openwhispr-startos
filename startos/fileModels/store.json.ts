import { FileHelper, z } from '@start9labs/start-sdk'
import { sdk } from '../sdk'

const shape = z.looseObject({
  token: z.string().optional().catch(undefined),
  model: z.string().optional().catch('small'),
  language: z.string().optional().catch('auto'),
  llmBaseUrl: z.string().optional().catch(undefined),
  llmModel: z.string().optional().catch(undefined),
  // For a model server that asks for a key. Kept on the service's own volume
  // like the API token, and never logged.
  llmApiKey: z.string().optional().catch(undefined),
  // The built-in voice editor is on unless this is false.
  voiceEditing: z.boolean().optional().catch(undefined),
  // Set once an update has offered the Parakeet model, so it is offered once.
  parakeetOffered: z.boolean().optional().catch(undefined),
})

export const storeJson = FileHelper.json(
  { base: sdk.volumes.main, subpath: 'store.json' },
  shape,
)
