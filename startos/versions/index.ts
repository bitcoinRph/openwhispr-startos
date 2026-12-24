import { VersionGraph } from '@start9labs/start-sdk'
import { current, v0_3_1_0 } from './current'

export const versionGraph = VersionGraph.of({
  current,
  other: [v0_3_1_0],
})
