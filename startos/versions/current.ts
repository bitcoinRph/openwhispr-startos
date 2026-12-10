import { VersionInfo } from '@start9labs/start-sdk'

export const current = VersionInfo.of({
  version: '0.1.10:1',
  releaseNotes: {
    en_US:
      'Prepare the OpenWhispr v0.1.10 runtime for a repository-specific stable publisher identity. No service configuration or stored credential format changes.',
  },
  migrations: {},
}).satisfies('0.1.10:0')
