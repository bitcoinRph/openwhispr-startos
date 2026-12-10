import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'
import { sdk } from '../sdk'

export const v0_1_10_0 = VersionInfo.of({
  version: '0.1.10:0',
  releaseNotes: {
    en_US:
      'Review OpenWhispr v1.12.5 compatibility, update whisper.cpp to v1.9.6 (null-safe language detection on the ggml 1.0 core) and move the Diction gateway to v16.1, keeping keyless dictation from the Diction app working.',
    es_ES:
      'Revisa la compatibilidad con OpenWhispr v1.12.5, actualiza whisper.cpp a v1.9.6 (detección de idioma segura frente a nulos sobre el núcleo ggml 1.0) y lleva la pasarela Diction a v16.1, manteniendo el dictado sin clave desde la app Diction.',
    de_DE:
      'Prüft die OpenWhispr-v1.12.5-Kompatibilität, aktualisiert whisper.cpp auf v1.9.6 (nullsichere Spracherkennung auf dem ggml-1.0-Kern) und hebt das Diction-Gateway auf v16.1 an, wobei das schlüssellose Diktat aus der Diction-App weiter funktioniert.',
    pl_PL:
      'Sprawdza zgodność z OpenWhispr v1.12.5, aktualizuje whisper.cpp do v1.9.6 (bezpieczne wykrywanie języka na rdzeniu ggml 1.0) i podnosi bramę Diction do v16.1, zachowując dyktowanie bez klucza z aplikacji Diction.',
    fr_FR:
      "Vérifie la compatibilité OpenWhispr v1.12.5, met à jour whisper.cpp vers v1.9.6 (détection de langue sûre face aux valeurs nulles sur le cœur ggml 1.0) et passe la passerelle Diction en v16.1, en conservant la dictée sans clé depuis l'app Diction.",
  },
  migrations: {
    up: async ({ effects }) => {
      const status = await effects.getStatus({})
      if (status?.desired.main !== 'stopped') {
        await sdk.restart(effects)
      }
    },
    down: IMPOSSIBLE,
  },
})
