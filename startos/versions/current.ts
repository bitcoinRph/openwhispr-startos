import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'
import { sdk } from '../sdk'

export const current = VersionInfo.of({
  version: '0.2.0:0',
  releaseNotes: {
    en_US:
      'Much faster dictation. Adds the NVIDIA Parakeet TDT v3 speech model (Select Speech Model), sizes the work Whisper does to each recording instead of a fixed 30 seconds, uses every CPU core, and transcribes long dictations while you are still speaking so only the last few seconds are left when you stop. Adds a Set Spoken Language action and live text for the Diction keyboard. AI cleanup now uses the Diction gateway’s own prompt, which never answers a dictated question.',
    es_ES:
      'Dictado mucho más rápido. Añade el modelo de voz NVIDIA Parakeet TDT v3 (Seleccionar modelo de voz), ajusta el trabajo de Whisper a cada grabación en lugar de a 30 segundos fijos, usa todos los núcleos de la CPU y transcribe los dictados largos mientras sigues hablando, de modo que al parar solo quedan los últimos segundos. Añade la acción Establecer idioma hablado y texto en vivo para el teclado Diction. La limpieza con IA usa ahora el prompt propio de la pasarela Diction, que nunca responde a una pregunta dictada.',
    de_DE:
      'Deutlich schnelleres Diktieren. Fügt das Sprachmodell NVIDIA Parakeet TDT v3 hinzu (Sprachmodell auswählen), passt die Arbeit von Whisper an jede Aufnahme an statt an feste 30 Sekunden, nutzt alle CPU-Kerne und transkribiert lange Diktate, während du noch sprichst, sodass beim Stoppen nur die letzten Sekunden übrig sind. Neu sind die Aktion Gesprochene Sprache festlegen und Live-Text für die Diction-Tastatur. Die KI-Bereinigung nutzt jetzt den eigenen Prompt des Diction-Gateways, der eine diktierte Frage nie beantwortet.',
    pl_PL:
      'Znacznie szybsze dyktowanie. Dodaje model mowy NVIDIA Parakeet TDT v3 (Wybierz model mowy), dopasowuje pracę Whispera do każdego nagrania zamiast do stałych 30 sekund, używa wszystkich rdzeni procesora i transkrybuje długie dyktanda, gdy jeszcze mówisz, więc po zatrzymaniu zostaje tylko kilka ostatnich sekund. Dodaje akcję Ustaw język mówiony i tekst na żywo dla klawiatury Diction. Czyszczenie AI używa teraz własnego promptu bramy Diction, który nigdy nie odpowiada na podyktowane pytanie.',
    fr_FR:
      'Dictée bien plus rapide. Ajoute le modèle vocal NVIDIA Parakeet TDT v3 (Sélectionner le modèle vocal), adapte le travail de Whisper à chaque enregistrement au lieu de 30 secondes fixes, utilise tous les cœurs du processeur et transcrit les longues dictées pendant que vous parlez encore, si bien qu’à l’arrêt il ne reste que les dernières secondes. Ajoute l’action Définir la langue parlée et le texte en direct pour le clavier Diction. Le nettoyage par IA utilise désormais le prompt propre à la passerelle Diction, qui ne répond jamais à une question dictée.',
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
