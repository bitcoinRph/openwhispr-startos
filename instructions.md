# OpenWhispr STT Server

Private speech-to-text on your Start9 server, powered by [whisper.cpp](https://github.com/ggml-org/whisper.cpp)
running NVIDIA Parakeet or OpenAI Whisper models. **Everything runs locally** — the speech model is
downloaded once to your server, and your audio never leaves it. No cloud transcription service is
ever contacted.

First steps:

1. Run the **Get API Credentials** action and copy your API token.
2. Start the service. On first start it downloads the selected speech model (75 MB – 1.6 GB).
   Transcription becomes available when the download finishes (watch the service logs, or check
   `GET /health` on the Web Recorder address).
3. Optionally run **Select Speech Model** and **Set Spoken Language** — see
   [Speed and accuracy](#7-speed-and-accuracy).

## 1. iPhone keyboard (recommended) — dictate in any app

Get Wispr Flow–style dictation directly inside Telegram, iMessage, or any other app — for example to
talk to your Hermes Agent — backed entirely by your own server:

1. Install **Diction** from the App Store (free, iOS 17+).
2. In the Diction app: **Preferences → Mode → Self-Hosted**, and enter this service's **Keyboard API**
   address (shown on the service's Interfaces page).
3. iOS **Settings → General → Keyboard → Keyboards → Add New Keyboard → Diction**, then enable
   **Allow Full Access** (required for the keyboard to reach your server).
4. In any app, switch to the Diction keyboard, tap the mic, and dictate. The audio goes to your
   Start9, is transcribed there, and the text is typed into the field.
5. Optional: turn on **Live text** in the Diction app (Home → Keyboard) to see your words while you
   are still talking. The setting appears in recent versions of the app.

The Diction gateway on this service runs open-source ([MIT](https://github.com/omachala/diction)).
It talks to the local speech engine over localhost and holds your API token internally — you don't
need to enter the token in the Diction app.

> **Note**: the gateway endpoint itself accepts unauthenticated requests (Diction's self-hosted mode
> has no API-key slot — its cloud auth is subscription-based). Keep the Keyboard API address on your
> LAN, Tailscale, or Tor — don't port-forward it to the public internet. The transcription engine's
> own API (Web Recorder address) always requires your token.

## 2. Web Recorder (PWA)

1. Open the **Web Recorder** address in Safari on your iPhone.
2. Tap **Share → Add to Home Screen** to install it like an app.
3. On first use, paste your API token (from **Get API Credentials**) — it's remembered on the device.
4. Tap the mic to record, tap again to transcribe, then **Copy** and paste anywhere — e.g. into your
   Telegram or iMessage chat with Hermes.

## 3. iOS Shortcut (hands-free, Action Button / Back Tap)

Create a Shortcut that records, transcribes on your server, and copies the text:

1. **Record Audio** (tap to stop).
2. **Get Contents of URL**:
   - URL: `<Web Recorder address>/v1/audio/transcriptions`
   - Method: `POST`
   - Headers: `Authorization` = `Bearer <your token>`
   - Request Body: **Form**, add field `file` (type File) = **Recorded Audio**
3. **Get Dictionary Value** — key `text`.
4. **Copy to Clipboard**.

Bind the Shortcut to the Action Button or Back Tap, dictate, then paste into any chat.

## 4. Reaching your server from your iPhone

- **At home (LAN)**: use the `.local` address. The Diction app and Shortcuts accept plain `http` on
  private networks; for the Web Recorder in Safari (microphone requires a secure context), use the
  `https` LAN address after installing your Start9 root CA on the iPhone.
- **Away from home**: **Tailscale is recommended** — install it on the iPhone and on StartOS, then use
  the Tailscale address everywhere (works for Diction, PWA, Shortcuts, and the desktop app).
- **Tor**: the `.onion` addresses work for the Web Recorder and Shortcuts through Orbot, but not for
  the Diction app or the OpenWhispr desktop app.

## 5. Other clients (all local)

- **OpenWhispr desktop app**: Settings → transcription mode **Self-Hosted**, base URL = the Web
  Recorder address, API key = your token. (Or "LAN" mode pointing at the same address — it uses the
  native whisper.cpp `/inference` endpoint.)
- **Open WebUI**: Admin Settings → Audio → Speech-to-Text → OpenAI-compatible, URL = `<Web Recorder
  address>/v1`, API key = your token. Voice input in Open WebUI then uses this server instead of
  OpenAI.
- **Anything that speaks the OpenAI transcription API**: `POST <Web Recorder address>/v1/audio/transcriptions`
  with `Authorization: Bearer <token>` and a multipart `file` field.

## 6. Voice editing and AI cleanup

**Voice editing** is how you fix text without retyping it. In the Diction app turn on **Writing
Tools**, then in any text field put the cursor in (or select) what you want changed, tap the
keyboard's edit button and say the correction. It works out of the box; nothing needs configuring.

What you can say, in English, with no AI model involved (the answer comes back in about a second):

- **Replace**: "change Monday to Friday", "swap the red one for the blue one", "it should say
  Thursday, not Tuesday", "put quarter to four where it says half past three", "everywhere it says
  Jess make it Jessica".
- **Correct a misheard word**: "I meant sale", "the name is spelled Sean", or just the right words.
- **Say it again**: repeat the sentence or the few words the way you wanted them. The service finds
  the stretch of text you are correcting and replaces it, keeping the capital letter and the full
  stop where they were.
- **Delete**: "delete the last sentence", "scrap the last four words", "take milk off the list",
  "cut the middle sentence".
- **Capitals**: "capitalise new zealand", "put no glass bottles in all caps", "make that lower case".
- **Insert**: "add see you soon at the end", "put please before send", "add insect repellent to the
  list".
- **Punctuation**: "put a comma after rains", "make it a question", "end it with an exclamation
  mark".
- **With text selected**: say what should be there instead ("half past seven"), or a command about
  the selection ("all caps", "make that the 3rd of March instead").

If the service does not understand an instruction, the text is left exactly as it was: nothing is
typed and nothing is guessed. Rephrase, or connect a model for the instructions that need one.

**Instructions that need judgement** ("make it more formal", "shorten this", "fix the grammar",
"translate to Spanish", instructions in other languages) need a language model. This is optional
and uses only a model on your own network:

1. Run the action **Configure AI Editing and Cleanup**.
2. **Address**: your model server. For Ollama on StartOS `http://ollama.startos:11434/v1`; for Open
   WebUI its address followed by `/api`. If you leave the path off, the service tries `/v1` and
   `/api` itself.
3. **Model**: the model's name exactly as the server lists it, for example `llama3.2:3b`.
4. **API key**: only if the server asks for one. Open WebUI does (Settings → Account → API keys);
   Ollama does not.

The **Voice Editing** health check then shows whether the model answers, and if not, why (wrong
address, missing API key, no model by that name). A small model is enough because the service only
asks it for what its own rules cannot do: a 3B model that fits in 2–3 GB of memory handled most
such instructions in testing. Larger models follow instructions more reliably and are slower; an
edit has to finish within about 20 seconds or the keyboard gives up on it.

**AI cleanup** uses the same model. With one connected, the Diction keyboard's "enhance" mode
polishes transcripts: it fixes grammar and punctuation, removes filler words and applies your
custom words. A question you dictate stays a question: the model is told to clean it, never to
answer it. If a cleanup comes back with a quarter of your words missing, it is discarded and you
get the plain transcript. Without a model, "enhance" returns the transcript as it was.

**Diction 17 features that use the same model.** With a model connected, these also work against
your server; without one they do nothing:

- **Polish**: one tap in the keyboard fixes spelling, grammar and punctuation in text you typed by
  hand. It needs Diction 17 or later with **Full Access** allowed for the keyboard and **Writing
  Tools** switched on. The app checks what your server can do when you open Writing Tools, and
  again after an hour.
- **Write in**: choose a language in the app and your dictation is written in it, whatever
  language you spoke. The translation is done by your model, so its quality is your model's; if
  the answer is not a plausible translation you get your words as you spoke them.
- **AI chat** in the keyboard talks to your model.
- **My Words suggestions**: the app asks the model which of your corrections are worth saving as
  custom words. The gateway allows 15 seconds for this, so a small model on a slow machine may not
  answer in time; nothing is lost, the suggestions simply do not appear.

Your text and your spoken instructions are processed on your server and are not written to its
logs; the log records only that an edit happened and how long it took.

## 7. Speed and accuracy

- **Model** (**Select Speech Model**). **Parakeet TDT v3** is the default on new installs and by
  far the fastest choice for Bulgarian, Croatian, Czech, Danish, Dutch, English, Estonian,
  Finnish, French, German, Greek, Hungarian, Italian, Latvian, Lithuanian, Maltese, Polish,
  Portuguese, Romanian, Russian, Slovak, Slovenian, Spanish, Swedish and Ukrainian. It recognises
  the language by itself and writes punctuation and capitals. For any other language (Arabic,
  Chinese, Hindi, Japanese, Korean, Turkish, …) pick a **Whisper** model: `small` is a good
  balance; `large-v3-turbo` is the most accurate but takes several times longer than the recording
  itself on a small server. A service updated from an earlier version keeps the
  model it had and shows a task offering the switch.
- **Language** (**Set Spoken Language**, Whisper models only). Choose your language if you dictate
  in one; leave auto-detect if you switch between several. Auto-detect costs no extra time, but a
  fixed language cannot be guessed wrong on a short or noisy recording. A language selected in the
  Diction app takes precedence.
- **Long dictations.** The keyboard gateway transcribes each stretch of speech as soon as you pause,
  so when you stop only the last few seconds are left to do. The wait no longer grows with the
  length of the recording.
- **Custom words.** Names and jargon you add to Diction's custom words are passed to Whisper models
  as spelling hints. Parakeet takes no hints; with Parakeet they are applied by AI cleanup (next
  section) when you have it configured.
- **Processor.** The engine uses every physical core, up to 8. Transcription speed scales with the
  speed of your server's CPU; no GPU is used.
- **When the server is busy.** Transcription shares the processor with everything else on your
  server. While another service is working hard, dictation takes longer; it returns to full speed
  when that work ends. The **Speech-to-Text Engine** health check on the service page shows how
  fast recent dictations were transcribed (for example "12.4 times faster than real time") and
  says so when other work on the server is taking processor time from the engine, with the share
  of the time the engine spent waiting for a free processor core. The service logs have one line
  per dictation with its length and how long the engine took.
- **Whisper and background noise.** With the language on auto-detect, a recording that contains
  only noise can keep a Whisper model busy for half a minute, because it guesses a language from
  the noise and tries to write it down. Choosing your language in **Set Spoken Language** (or in
  the Diction app) avoids this. Parakeet is not affected.
