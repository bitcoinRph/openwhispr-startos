import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'
import { sdk } from '../sdk'

export const v0_3_1_0 = VersionInfo.of({
  version: '0.3.1:0',
  releaseNotes: {
    en_US:
      'Ready for Diction 17. The built-in Diction gateway is now v17.0, the one released with the Diction 17 app. With your own language model connected (Configure AI Editing and Cleanup), the app’s new features work against your server: Polish (one tap fixes text you typed), Write in (dictation is written in the language you choose), AI chat in the keyboard, and My Words suggestions. Three faults that the new gateway exposed are fixed: with Write in set and no model, the line “(Write in: German)” could be typed after your dictation; with a model, every Write in translation was thrown away; and without a model the app was offered My Words suggestions that always failed. A Polish answer that copies the text around your selection is now cut back to the selection. Dictation, voice editing and cleanup are unchanged, and nothing needs reconfiguring.',
    es_ES:
      'Listo para Diction 17. La pasarela Diction integrada es ahora la v17.0, la publicada con la app Diction 17. Con tu propio modelo de lenguaje conectado (Configurar edición y limpieza con IA), las novedades de la app funcionan con tu servidor: Polish (un toque corrige el texto que escribiste), Write in (el dictado se escribe en el idioma que elijas), el chat de IA en el teclado y las sugerencias de My Words. Se corrigen tres fallos que la nueva pasarela dejó al descubierto: con Write in activado y sin modelo, la línea «(Write in: German)» podía escribirse tras tu dictado; con modelo, todas las traducciones de Write in se descartaban; y sin modelo se ofrecían a la app sugerencias de My Words que siempre fallaban. Una respuesta de Polish que copia el texto que rodea tu selección se recorta ahora a la selección. El dictado, la edición por voz y la limpieza no cambian, y no hay que volver a configurar nada.',
    de_DE:
      'Bereit für Diction 17. Das eingebaute Diction-Gateway ist jetzt v17.0, die Version, die mit der App Diction 17 erschienen ist. Mit deinem eigenen Sprachmodell (KI-Bearbeitung und -Bereinigung konfigurieren) funktionieren die neuen Funktionen der App mit deinem Server: Polish (ein Tipp korrigiert getippten Text), Write in (das Diktat wird in der gewählten Sprache geschrieben), der KI-Chat in der Tastatur und die Vorschläge für My Words. Drei Fehler, die das neue Gateway sichtbar gemacht hat, sind behoben: Mit Write in und ohne Modell konnte die Zeile „(Write in: German)“ hinter dein Diktat getippt werden; mit Modell wurde jede Übersetzung verworfen; und ohne Modell wurden der App Vorschläge für My Words angeboten, die immer fehlschlugen. Eine Polish-Antwort, die den Text um deine Auswahl herum mitkopiert, wird jetzt auf die Auswahl gekürzt. Diktat, Bearbeiten per Sprache und Bereinigung bleiben unverändert, und es muss nichts neu eingerichtet werden.',
    pl_PL:
      'Gotowe na Diction 17. Wbudowana bramka Diction to teraz v17.0, wydana razem z aplikacją Diction 17. Po podłączeniu własnego modelu językowego (Skonfiguruj edycję i czyszczenie AI) nowe funkcje aplikacji działają z twoim serwerem: Polish (jedno dotknięcie poprawia wpisany tekst), Write in (dyktowany tekst jest zapisywany w wybranym języku), czat AI w klawiaturze oraz podpowiedzi My Words. Naprawiono trzy błędy, które ujawniła nowa bramka: przy włączonym Write in i bez modelu po dyktowanym tekście mogła zostać wpisana linia „(Write in: German)”; z modelem każde tłumaczenie było odrzucane; a bez modelu aplikacji oferowano podpowiedzi My Words, które zawsze kończyły się błędem. Odpowiedź Polish, która kopiuje tekst wokół zaznaczenia, jest teraz przycinana do zaznaczenia. Dyktowanie, edycja głosowa i czyszczenie pozostają bez zmian i niczego nie trzeba konfigurować ponownie.',
    fr_FR:
      'Prêt pour Diction 17. La passerelle Diction intégrée est désormais la v17.0, celle publiée avec l’application Diction 17. Avec votre propre modèle de langage connecté (Configurer l’édition et le nettoyage par IA), les nouveautés de l’application fonctionnent avec votre serveur : Polish (un geste corrige le texte que vous avez tapé), Write in (la dictée est écrite dans la langue choisie), le chat IA dans le clavier et les suggestions de My Words. Trois défauts révélés par la nouvelle passerelle sont corrigés : avec Write in activé et sans modèle, la ligne « (Write in: German) » pouvait être tapée après votre dictée ; avec un modèle, chaque traduction était rejetée ; et sans modèle, l’application se voyait proposer des suggestions de My Words qui échouaient toujours. Une réponse de Polish qui recopie le texte autour de votre sélection est maintenant ramenée à la sélection. La dictée, l’édition vocale et le nettoyage sont inchangés, et rien n’est à reconfigurer.',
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

export const current = VersionInfo.of({
  version: '0.3.1:1',
  releaseNotes: {
    en_US:
      'Package-only update: builds the package with StartOS SDK 5.0.1, which fixes published advisories in the SDK (zod and fast-xml-parser). Needs StartOS 0.4.3 or later. No change to transcription, models, settings or your API token.',
    es_ES:
      'Actualización solo del paquete: compila el paquete con el SDK 5.0.1 de StartOS, que corrige avisos publicados en el SDK (zod y fast-xml-parser). Requiere StartOS 0.4.3 o posterior. No cambian la transcripción, los modelos, los ajustes ni su token de API.',
    de_DE:
      'Reines Paket-Update: baut das Paket mit dem StartOS-SDK 5.0.1, das veröffentlichte Sicherheitshinweise im SDK (zod und fast-xml-parser) behebt. Benötigt StartOS 0.4.3 oder neuer. Transkription, Modelle, Einstellungen und Ihr API-Token bleiben unverändert.',
    pl_PL:
      'Aktualizacja tylko pakietu: buduje pakiet z SDK StartOS 5.0.1, które usuwa opublikowane luki w SDK (zod i fast-xml-parser). Wymaga StartOS 0.4.3 lub nowszego. Transkrypcja, modele, ustawienia i token API bez zmian.',
    fr_FR:
      'Mise à jour du paquet uniquement : construit le paquet avec le SDK StartOS 5.0.1, qui corrige des avis publiés dans le SDK (zod et fast-xml-parser). Nécessite StartOS 0.4.3 ou plus récent. La transcription, les modèles, les réglages et votre jeton d’API ne changent pas.',
  },
  migrations: {
    // Packaging-only change: no data migration in either direction.
    up: async () => {},
    down: async () => {},
  },
})
