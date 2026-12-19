export const DEFAULT_LANG = 'en_US'

const dict = {
  // main.ts
  'Starting OpenWhispr STT Server': 0,
  'Speech-to-Text Engine': 1,
  'The transcription server is listening. On first start, transcription begins once the speech model finishes downloading.': 2,
  'The transcription server is not ready': 3,
  'Keyboard Gateway': 4,
  'The Diction keyboard gateway is ready': 5,
  'The Diction keyboard gateway is not ready': 6,

  // interfaces.ts
  'Web Recorder': 7,
  'Mobile-friendly recorder — open in Safari, record, and copy your transcript. Also serves the OpenAI-compatible transcription API.': 8,
  'Keyboard API': 9,
  'Enter this address in the Diction iOS keyboard app (Preferences → Mode → Self-Hosted) to dictate with your own server.': 10,

  // actions/getApiCredentials.ts
  'Get API Credentials': 11,
  'Retrieve the token used by the web recorder, iOS Shortcuts, and OpenAI-compatible clients': 12,
  'API Credentials': 13,
  'Paste this token into the web recorder settings, or send it as an "Authorization: Bearer" header to the transcription API. The Diction keyboard gateway holds it internally — the Diction app itself does not need it.': 14,
  'API Token': 15,

  // actions/selectModel.ts
  'Speech Model': 16,
  'Parakeet is the fastest model and covers English and 24 other European languages. Whisper models cover about 100 languages; larger ones are more accurate but slower. All models run 100% locally on your server.': 17,
  'Switching models downloads the new model on next start (75 MB – 1.6 GB). Transcription is unavailable until the download completes.': 18,
  'Select Speech Model': 19,
  'Choose which local speech recognition model to use for transcription': 20,

  // init/initializeService.ts
  'Retrieve your API token to use the web recorder, iOS Shortcuts, and API clients': 27,
  'Switch to the Parakeet model for much faster dictation in English and 24 other European languages': 32,

  // actions/setLanguage.ts
  'Spoken Language': 28,
  'The language you dictate in. If you always dictate in one language, choose it: a Whisper model can then no longer mistake a short recording or background noise for another language. Parakeet detects the language itself and ignores this setting. A language chosen in the client app, for example in Diction, takes precedence.': 29,
  'Set Spoken Language': 30,
  'Choose the language you dictate in, or let the model detect it': 31,
  'The transcription server is ready. Recent dictations were transcribed ${speed} times faster than real time.': 33,
  'The transcription server is ready, but other work on this server is taking processor time from it: during recent dictations the engine waited ${share}% of the time for a free processor core. Dictation is slower while that lasts.': 34,

  // actions/configureLlmCleanup.ts
  'Voice Editing': 35,
  'Makes the edit mode of the Diction keyboard work with this server. Spoken corrections are applied at once and need no AI model: "change Monday to Tuesday", "delete the last sentence", "I meant sale", or the words said again correctly. Turn this off to go back to the behaviour before version 0.3.0.': 36,
  'AI Model Address (optional)': 37,
  'Address of an OpenAI-compatible language model on your own network. It is used for instructions that need one, such as "make this more formal", and for the dictation cleanup of the Diction app. Ollama: http://<ollama-address>:11434/v1. Open WebUI: http://<open-webui-address>:8080/api, together with an API key. Leave empty to use voice editing without a model.': 38,
  'The address must start with http:// or https://': 39,
  'AI Model Name': 40,
  'The model to use, written exactly as the model server lists it, for example llama3.2:3b. It must already be downloaded on that server.': 41,
  'API Key (optional)': 42,
  'Only for a model server that asks for a key, such as Open WebUI (Settings > Account > API Keys). Ollama on its own needs none.': 43,
  'Configure AI Editing and Cleanup': 44,
  'Voice editing for the Diction keyboard, and the optional language model on your own network that it and dictation cleanup can use. Nothing leaves your network.': 45,

  // main.ts (voice editing health check)
  'Voice editing is not ready': 46,
  'Ready. Spoken corrections are applied at once, without an AI model: "change Monday to Tuesday", "delete the last sentence", or the words said again correctly. Instructions such as "make this more formal", and the app\'s Polish, AI chat, Write in and dictation cleanup, need a model: add one with the action Configure AI Editing and Cleanup.': 47,
  'Checking the AI model': 48,
  'Ready. Spoken corrections are applied at once; other instructions, Polish, AI chat, Write in and dictation cleanup go to ${model}.': 49,
  'Spoken corrections still work; instructions that need the AI model, and dictation cleanup, do not.': 50,
  'The AI model server at ${address} refused the request: the API key is missing or wrong. Enter it with the action Configure AI Editing and Cleanup.': 51,
  'The address ${address} answers, but not as an OpenAI-compatible model server. Check the path: for Ollama it ends in /v1, for Open WebUI in /api.': 52,
  'The AI model server at ${address} has no model named ${model}. Check the name with the action Configure AI Editing and Cleanup; the service logs list the models it has.': 53,
  'The certificate of ${address} is not trusted from inside this service. Use the http:// address of the model server.': 54,
  'The AI model server at ${address} cannot be reached. Check the address and that the server is running.': 55,
  'The AI model server at ${address} answered with an error. The service logs have the details.': 56,
  'The built-in voice editor is switched off in the action Configure AI Editing and Cleanup.': 57,
} as const

/**
 * Plumbing. DO NOT EDIT.
 */
export type I18nKey = keyof typeof dict
export type LangDict = Record<(typeof dict)[I18nKey], string>
export default dict
