import { utils } from '@start9labs/start-sdk'
import { i18n } from '../i18n'
import { sdk } from '../sdk'
import { storeJson } from '../fileModels/store.json'
import { getApiCredentials } from '../actions/getApiCredentials'
import { selectModel } from '../actions/selectModel'
import { defaultModel } from '../utils'

export const initializeService = sdk.setupOnInit(async (effects, kind) => {
  if (kind === null) return // container rebuild — nothing to do

  if (kind === 'install') {
    const token = utils.getDefaultString({
      charset: 'a-z,A-Z,0-9',
      len: 32,
    })
    await storeJson.write(effects, {
      token,
      model: defaultModel,
      parakeetOffered: true,
    })
  }

  // Installs that predate the Parakeet model keep the model they chose. Offer
  // the switch once, as a task that opens Select Speech Model with Parakeet
  // filled in, and leave the decision (and the 416 MB download) to the user.
  if (kind === 'update') {
    const store = await storeJson.read((s) => s).once()
    if (!store?.parakeetOffered) {
      if (!store?.model?.startsWith('parakeet-')) {
        await sdk.action.createOwnTask(effects, selectModel, 'important', {
          reason: i18n(
            'Switch to the Parakeet model for much faster dictation in English and 24 other European languages',
          ),
          input: { kind: 'partial', value: { model: defaultModel } },
          when: { condition: 'input-not-matches', once: true },
        })
      }
      await storeJson.merge(effects, { parakeetOffered: true })
    }
  }

  // Runs on both install and restore
  await sdk.action.createOwnTask(effects, getApiCredentials, 'critical', {
    reason: i18n(
      'Retrieve your API token to use the web recorder, iOS Shortcuts, and API clients',
    ),
  })
})
