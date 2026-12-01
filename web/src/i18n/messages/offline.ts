// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// Offline use and installation (KOF-395): the reload prompt, the top bar's
// Install button and the engine hint when the app is not stored yet.
export const offlineMessages = defineMessages({
  updateReady: {
    en: "A new version of KoFEM is ready.",
    de: "Eine neue Version von KoFEM ist bereit.",
    fr: "Une nouvelle version de KoFEM est prête.",
    it: "È pronta una nuova versione di KoFEM.",
    es: "Hay una nueva versión de KoFEM lista.",
    pt: "Uma nova versão do KoFEM está pronta.",
  },
  updateMismatch: {
    en: "KoFEM was updated in another tab. Reload to keep the app and its engine on the same version.",
    de: "KoFEM wurde in einem anderen Tab aktualisiert. Laden Sie neu, damit App und Engine dieselbe Version haben.",
    fr: "KoFEM a été mis à jour dans un autre onglet. Rechargez pour que l'application et son moteur aient la même version.",
    it: "KoFEM è stato aggiornato in un'altra scheda. Ricarica per avere l'app e il suo motore alla stessa versione.",
    es: "KoFEM se actualizó en otra pestaña. Recarga para que la aplicación y su motor tengan la misma versión.",
    pt: "O KoFEM foi atualizado em outra aba. Recarregue para manter o app e seu motor na mesma versão.",
  },
  reload: {
    en: "Reload",
    de: "Neu laden",
    fr: "Recharger",
    it: "Ricarica",
    es: "Recargar",
    pt: "Recarregar",
  },
  confirmReload: {
    en: "Reload now? Unsaved changes will be lost — save the current analysis first if you want to keep it.",
    de: "Jetzt neu laden? Nicht gespeicherte Änderungen gehen verloren – speichern Sie die aktuelle Analyse zuerst, wenn Sie sie behalten möchten.",
    fr: "Recharger maintenant ? Les modifications non enregistrées seront perdues — enregistrez d'abord l'analyse en cours si vous voulez la conserver.",
    it: "Ricaricare ora? Le modifiche non salvate andranno perse — salva prima l'analisi corrente se vuoi conservarla.",
    es: "¿Recargar ahora? Se perderán los cambios no guardados: guarda primero el análisis actual si quieres conservarlo.",
    pt: "Recarregar agora? As alterações não salvas serão perdidas — salve primeiro a análise atual se quiser mantê-la.",
  },
  install: {
    en: "Install KoFEM as an app — it works offline",
    de: "KoFEM als App installieren – funktioniert offline",
    fr: "Installer KoFEM comme application — fonctionne hors ligne",
    it: "Installa KoFEM come app — funziona offline",
    es: "Instalar KoFEM como aplicación: funciona sin conexión",
    pt: "Instalar o KoFEM como app — funciona offline",
  },
  hintOfflineNotStored: {
    en: "you are offline, and KoFEM is not stored on this device yet — open it once with a connection",
    de: "Sie sind offline, und KoFEM ist noch nicht auf diesem Gerät gespeichert – öffnen Sie es einmal mit Verbindung",
    fr: "vous êtes hors ligne et KoFEM n'est pas encore enregistré sur cet appareil — ouvrez-le une fois avec une connexion",
    it: "sei offline e KoFEM non è ancora salvato su questo dispositivo — aprilo una volta con una connessione",
    es: "no tienes conexión y KoFEM aún no está guardado en este dispositivo: ábrelo una vez con conexión",
    pt: "você está offline e o KoFEM ainda não está salvo neste dispositivo — abra-o uma vez com conexão",
  },
});
