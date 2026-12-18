import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'
import { sdk } from '../sdk'

export const current = VersionInfo.of({
  version: '0.3.0:0',
  releaseNotes: {
    en_US:
      'Voice editing works. The edit button in the Diction keyboard now has something to answer it: say “change Monday to Friday”, “delete the last sentence”, “I meant sale”, or simply say a sentence again the way you wanted it, and the text is corrected in about a second, on your server, with no language model at all. Edits that need judgement (“make it more formal”, “shorten this”) use your own language model if you connect one; the action is now called Configure AI Editing and Cleanup, takes an API key (Open WebUI needs one) and finds the right address path by itself. A new Voice Editing health check says whether the model answers and, if not, why. Dictation itself is unchanged.',
    es_ES:
      'La edición por voz funciona. El botón de edición del teclado Diction ya tiene quien le responda: di «cambia lunes por viernes», «borra la última frase», «quería decir venta», o simplemente repite una frase como la querías, y el texto se corrige en alrededor de un segundo, en tu servidor, sin ningún modelo de lenguaje. Las ediciones que requieren criterio («hazlo más formal», «acórtalo») usan tu propio modelo de lenguaje si conectas uno; la acción se llama ahora Configurar edición y limpieza con IA, acepta una clave de API (Open WebUI la necesita) y encuentra sola la ruta correcta de la dirección. Una nueva comprobación de estado, Edición por voz, indica si el modelo responde y, si no, por qué. El dictado en sí no cambia.',
    de_DE:
      'Das Bearbeiten per Sprache funktioniert. Die Bearbeiten-Taste der Diction-Tastatur bekommt jetzt eine Antwort: Sag „ändere Montag in Freitag“, „lösche den letzten Satz“, „ich meinte Verkauf“ oder sprich einen Satz einfach noch einmal so, wie du ihn haben wolltest, und der Text wird in etwa einer Sekunde korrigiert, auf deinem Server und ganz ohne Sprachmodell. Bearbeitungen, die Urteilsvermögen brauchen („mach es förmlicher“, „kürze das“), nutzen dein eigenes Sprachmodell, wenn du eines verbindest; die Aktion heißt jetzt „KI-Bearbeitung und -Bereinigung konfigurieren“, nimmt einen API-Schlüssel entgegen (Open WebUI braucht einen) und findet den richtigen Adresspfad selbst. Eine neue Zustandsprüfung „Sprachbearbeitung“ zeigt, ob das Modell antwortet und, falls nicht, warum. Das Diktieren selbst bleibt unverändert.',
    pl_PL:
      'Edycja głosowa działa. Przycisk edycji w klawiaturze Diction ma teraz komu odpowiadać: powiedz „zmień poniedziałek na piątek”, „usuń ostatnie zdanie”, „chodziło mi o sprzedaż” albo po prostu powtórz zdanie tak, jak miało brzmieć, a tekst zostanie poprawiony w około sekundę, na twoim serwerze, bez żadnego modelu językowego. Zmiany wymagające oceny („bardziej oficjalnie”, „skróć to”) korzystają z twojego własnego modelu językowego, jeśli go podłączysz; akcja nazywa się teraz „Skonfiguruj edycję i czyszczenie AI”, przyjmuje klucz API (Open WebUI go wymaga) i sama znajduje właściwą ścieżkę adresu. Nowa kontrola stanu „Edycja głosowa” pokazuje, czy model odpowiada, a jeśli nie, to dlaczego. Samo dyktowanie się nie zmienia.',
    fr_FR:
      'L’édition vocale fonctionne. Le bouton d’édition du clavier Diction obtient désormais une réponse : dites « remplace lundi par vendredi », « supprime la dernière phrase », « je voulais dire vente », ou redites simplement une phrase comme vous la vouliez, et le texte est corrigé en une seconde environ, sur votre serveur, sans aucun modèle de langage. Les modifications qui demandent du jugement (« rends-le plus formel », « raccourcis ça ») utilisent votre propre modèle de langage si vous en connectez un ; l’action s’appelle maintenant « Configurer l’édition et le nettoyage par IA », accepte une clé d’API (Open WebUI en exige une) et trouve seule le bon chemin de l’adresse. Un nouveau contrôle d’état « Édition vocale » indique si le modèle répond et, sinon, pourquoi. La dictée elle-même ne change pas.',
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
