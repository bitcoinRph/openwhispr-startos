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
  //
  // The task carries no `when` condition on purpose. StartOS 0.4.0-beta.9
  // evaluates an input-not-matches condition by taking a read lock on this
  // service, which the update holds for writing until init returns, so a
  // conditional task on our own action created here would never come back.
  // Without a condition the task simply clears the first time the action runs.
  if (kind === 'update') {
    const store = await storeJson.read((s) => s).once()
    if (!store?.parakeetOffered) {
      if (!store?.model?.startsWith('parakeet-')) {
        await sdk.action.createOwnTask(effects, selectModel, 'important', {
          reason: i18n(
            'Switch to the Parakeet model for much faster dictation in English and 24 other European languages',
          ),
          input: {
            kind: 'partial',
            accept: [{ model: defaultModel }],
            set: { model: defaultModel },
          },
        })
      }
      await storeJson.merge(effects, { parakeetOffered: true })
    }
  }

  // A critical task stops the service until its action has been run, and
  // StartOS marks it active again every time it is created. So it is raised
  // only where there is a token the user has not seen yet: on install and on
  // restore. An update keeps the token every client already holds and must
  // leave the service running.
  if (kind === 'install' || kind === 'restore') {
    await sdk.action.createOwnTask(effects, getApiCredentials, 'critical', {
      reason: i18n(
        'Retrieve your API token to use the web recorder, iOS Shortcuts, and API clients',
      ),
    })
  }
})
