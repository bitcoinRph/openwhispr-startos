// Constants shared across the package codebase.

export const gatewayPort = 8080
export const webPort = 8081

/**
 * Speech models the engine can run. The id is the GGML file name without its
 * `ggml-` prefix and `.bin` suffix; ids starting with `parakeet-` run on
 * parakeet-server, the rest on whisper-server.
 */
export const speechModels = [
  'parakeet-tdt-0.6b-v3-q4_k',
  'parakeet-tdt-0.6b-v3-q8_0',
  'tiny',
  'base',
  'small',
  'medium',
  'large-v3-turbo-q5_0',
  'large-v3-turbo',
] as const

export type SpeechModel = (typeof speechModels)[number]

export const defaultModel: SpeechModel = 'parakeet-tdt-0.6b-v3-q4_k'

/**
 * Spoken languages offered for Whisper models, labelled in their own
 * language. `auto` makes Whisper detect the language of every recording.
 */
export const languages = {
  auto: 'Auto-detect',
  en: 'English',
  es: 'Español',
  de: 'Deutsch',
  fr: 'Français',
  pl: 'Polski',
  it: 'Italiano',
  pt: 'Português',
  nl: 'Nederlands',
  sv: 'Svenska',
  da: 'Dansk',
  no: 'Norsk',
  fi: 'Suomi',
  cs: 'Čeština',
  sk: 'Slovenčina',
  hu: 'Magyar',
  ro: 'Română',
  bg: 'Български',
  el: 'Ελληνικά',
  uk: 'Українська',
  ru: 'Русский',
  tr: 'Türkçe',
  ar: 'العربية',
  he: 'עברית',
  hi: 'हिन्दी',
  id: 'Bahasa Indonesia',
  vi: 'Tiếng Việt',
  th: 'ไทย',
  zh: '中文',
  ja: '日本語',
  ko: '한국어',
} as const

export type Language = keyof typeof languages

export const isSpeechModel = (value: unknown): value is SpeechModel =>
  speechModels.some((model) => model === value)

export const isLanguage = (value: unknown): value is Language =>
  typeof value === 'string' && value in languages
