import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'
import { sdk } from '../sdk'

export const current = VersionInfo.of({
  version: '0.2.1:0',
  releaseNotes: {
    en_US:
      'Dictation stays fast when your server is busy, and text arrives sooner after you stop. Transcription no longer slows down several-fold while other services are using the processor. The engine drops a live-text request the moment you stop instead of finishing it first, and with Parakeet it transcribes shorter stretches while you speak, so less is left at the end. Whisper with automatic language detection no longer does part of its work twice, and its live text no longer stalls on some phrases. Engine memory and thread use stay level over long sessions. The Speech-to-Text Engine health check now shows the current transcription speed and says when other work on the server is taking processor time from the engine.',
    es_ES:
      'El dictado sigue siendo rápido cuando tu servidor está ocupado, y el texto llega antes al parar. La transcripción ya no se vuelve varias veces más lenta mientras otros servicios usan el procesador. El motor abandona una petición de texto en vivo en cuanto paras, en lugar de terminarla primero, y con Parakeet transcribe tramos más cortos mientras hablas, de modo que queda menos al final. Whisper con detección automática de idioma ya no hace dos veces parte de su trabajo, y su texto en vivo ya no se atasca en algunas frases. La memoria y los hilos del motor se mantienen estables en sesiones largas. La comprobación de estado del motor de voz a texto muestra ahora la velocidad de transcripción actual y avisa cuando otras tareas del servidor le quitan tiempo de procesador al motor.',
    de_DE:
      'Das Diktieren bleibt schnell, wenn dein Server ausgelastet ist, und der Text kommt nach dem Stoppen früher. Die Transkription wird nicht mehr um ein Mehrfaches langsamer, während andere Dienste den Prozessor nutzen. Die Engine bricht eine Live-Text-Anfrage sofort ab, wenn du stoppst, statt sie erst zu Ende zu rechnen, und transkribiert mit Parakeet kürzere Abschnitte, während du sprichst, sodass am Ende weniger übrig bleibt. Whisper mit automatischer Spracherkennung erledigt einen Teil seiner Arbeit nicht mehr doppelt, und sein Live-Text bleibt bei manchen Sätzen nicht mehr hängen. Speicher- und Thread-Verbrauch der Engine bleiben auch in langen Sitzungen konstant. Die Zustandsprüfung der Sprache-zu-Text-Engine zeigt jetzt die aktuelle Transkriptionsgeschwindigkeit und meldet, wenn andere Aufgaben auf dem Server der Engine Prozessorzeit nehmen.',
    pl_PL:
      'Dyktowanie pozostaje szybkie, gdy serwer jest zajęty, a tekst pojawia się szybciej po zatrzymaniu. Transkrypcja nie zwalnia już kilkukrotnie, gdy inne usługi korzystają z procesora. Silnik porzuca żądanie tekstu na żywo w chwili zatrzymania, zamiast najpierw je kończyć, a z Parakeet transkrybuje krótsze fragmenty, gdy jeszcze mówisz, więc na koniec zostaje mniej. Whisper z automatycznym wykrywaniem języka nie wykonuje już części pracy dwukrotnie, a jego tekst na żywo nie zacina się już na niektórych frazach. Zużycie pamięci i liczba wątków silnika pozostają stałe podczas długich sesji. Kontrola stanu silnika zamiany mowy na tekst pokazuje teraz bieżącą szybkość transkrypcji i informuje, gdy inne zadania na serwerze zabierają silnikowi czas procesora.',
    fr_FR:
      'La dictée reste rapide quand votre serveur est occupé, et le texte arrive plus tôt après l’arrêt. La transcription ne devient plus plusieurs fois plus lente pendant que d’autres services utilisent le processeur. Le moteur abandonne une requête de texte en direct dès que vous arrêtez, au lieu de la terminer d’abord, et avec Parakeet il transcrit des passages plus courts pendant que vous parlez, si bien qu’il en reste moins à la fin. Whisper avec détection automatique de la langue ne fait plus une partie de son travail deux fois, et son texte en direct ne se bloque plus sur certaines phrases. La mémoire et les threads du moteur restent stables pendant les longues sessions. Le contrôle d’état du moteur de reconnaissance vocale affiche désormais la vitesse de transcription actuelle et signale quand d’autres tâches sur le serveur prennent du temps de processeur au moteur.',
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
