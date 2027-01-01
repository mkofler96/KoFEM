// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// The top bar: its buttons, the site menu and the Settings menu.
export const topbarMessages = defineMessages({
  home: {
    en: "KoFEM home",
    de: "KoFEM-Startseite",
    fr: "Accueil KoFEM",
    it: "Home di KoFEM",
    es: "Inicio de KoFEM",
    pt: "Início do KoFEM",
  },
  devBuild: {
    en: "Development build of the next KoFEM — results may change",
    de: "Entwicklungsversion des nächsten KoFEM – Ergebnisse können sich ändern",
    fr: "Version de développement du prochain KoFEM — les résultats peuvent changer",
    it: "Versione di sviluppo del prossimo KoFEM — i risultati possono cambiare",
    es: "Versión de desarrollo del próximo KoFEM: los resultados pueden cambiar",
    pt: "Versão de desenvolvimento do próximo KoFEM — os resultados podem mudar",
  },
  workspace: {
    en: "Workspace",
    de: "Arbeitsbereich",
    fr: "Espace de travail",
    it: "Area di lavoro",
    es: "Espacio de trabajo",
    pt: "Área de trabalho",
  },
  untitled: {
    en: "Untitled",
    de: "Unbenannt",
    fr: "Sans titre",
    it: "Senza titolo",
    es: "Sin título",
    pt: "Sem título",
  },
  newAnalysis: {
    en: "New analysis",
    de: "Neue Analyse",
    fr: "Nouvelle analyse",
    it: "Nuova analisi",
    es: "Nuevo análisis",
    pt: "Nova análise",
  },
  confirmNewAnalysis: {
    en: "Start a new analysis? Unsaved changes will be lost — save the current analysis first if you want to keep it.",
    de: "Neue Analyse beginnen? Nicht gespeicherte Änderungen gehen verloren – speichern Sie die aktuelle Analyse zuerst, wenn Sie sie behalten möchten.",
    fr: "Commencer une nouvelle analyse ? Les modifications non enregistrées seront perdues — enregistrez d'abord l'analyse en cours si vous voulez la conserver.",
    it: "Iniziare una nuova analisi? Le modifiche non salvate andranno perse — salva prima l'analisi corrente se vuoi conservarla.",
    es: "¿Empezar un nuevo análisis? Se perderán los cambios no guardados: guarda primero el análisis actual si quieres conservarlo.",
    pt: "Iniciar uma nova análise? As alterações não salvas serão perdidas — salve primeiro a análise atual se quiser mantê-la.",
  },
  saveAnalysisTitle: {
    en: "Save analysis (.vtu)",
    de: "Analyse speichern (.vtu)",
    fr: "Enregistrer l'analyse (.vtu)",
    it: "Salva analisi (.vtu)",
    es: "Guardar análisis (.vtu)",
    pt: "Salvar análise (.vtu)",
  },
  saveAnalysis: {
    en: "Save analysis",
    de: "Analyse speichern",
    fr: "Enregistrer l'analyse",
    it: "Salva analisi",
    es: "Guardar análisis",
    pt: "Salvar análise",
  },
  loadAnalysisTitle: {
    en: "Load analysis (.vtu) or problem report (.zip)",
    de: "Analyse (.vtu) oder Problembericht (.zip) laden",
    fr: "Ouvrir une analyse (.vtu) ou un rapport de problème (.zip)",
    it: "Apri analisi (.vtu) o segnalazione di problema (.zip)",
    es: "Abrir análisis (.vtu) o informe de problema (.zip)",
    pt: "Abrir análise (.vtu) ou relatório de problema (.zip)",
  },
  loadAnalysis: {
    en: "Load analysis",
    de: "Analyse laden",
    fr: "Ouvrir une analyse",
    it: "Apri analisi",
    es: "Abrir análisis",
    pt: "Abrir análise",
  },
  loadFailed: {
    en: (reason: string) => `Could not load analysis: ${reason}`,
    de: (reason: string) => `Analyse konnte nicht geladen werden: ${reason}`,
    fr: (reason: string) => `Impossible d'ouvrir l'analyse : ${reason}`,
    it: (reason: string) => `Impossibile aprire l'analisi: ${reason}`,
    es: (reason: string) => `No se pudo abrir el análisis: ${reason}`,
    pt: (reason: string) => `Não foi possível abrir a análise: ${reason}`,
  },
  hostPartIncomplete: {
    en: "Not everything sent with the part could be used",
    de: "Nicht alles, was mit dem Teil kam, war verwendbar",
    fr: "Certains éléments envoyés avec la pièce n'ont pas pu être utilisés",
    it: "Non è stato possibile usare tutto ciò che accompagnava il pezzo",
    es: "No se pudo usar todo lo que venía con la pieza",
    pt: "Nem tudo o que veio com a peça pôde ser usado",
  },
  hostMaterialsLeftOff: {
    en: (material: string, reason: string) =>
      `No material was applied, so every body is ${material}: ${reason}`,
    de: (material: string, reason: string) =>
      `Kein Werkstoff wurde übernommen, alle Körper sind also aus ${material}: ${reason}`,
    fr: (material: string, reason: string) =>
      `Aucun matériau n'a été appliqué, tous les corps sont donc en ${material} : ${reason}`,
    it: (material: string, reason: string) =>
      `Nessun materiale è stato applicato, quindi tutti i corpi sono in ${material}: ${reason}`,
    es: (material: string, reason: string) =>
      `No se aplicó ningún material, así que todos los cuerpos son de ${material}: ${reason}`,
    pt: (material: string, reason: string) =>
      `Nenhum material foi aplicado, portanto todos os corpos são de ${material}: ${reason}`,
  },
  hostBoltsFailed: {
    en: (reason: string) => `Bolts: ${reason}`,
    de: (reason: string) => `Schrauben: ${reason}`,
    fr: (reason: string) => `Vis : ${reason}`,
    it: (reason: string) => `Viti: ${reason}`,
    es: (reason: string) => `Tornillos: ${reason}`,
    pt: (reason: string) => `Parafusos: ${reason}`,
  },
  hostLoadsLeftOff: {
    en: (reason: string) => `No support or load was put on: ${reason}`,
    de: (reason: string) =>
      `Keine Lagerung und keine Last wurde aufgebracht: ${reason}`,
    fr: (reason: string) =>
      `Aucun appui ni aucune charge n'a été appliqué : ${reason}`,
    it: (reason: string) =>
      `Nessun vincolo e nessun carico è stato applicato: ${reason}`,
    es: (reason: string) =>
      `No se aplicó ningún apoyo ni ninguna carga: ${reason}`,
    pt: (reason: string) =>
      `Nenhum apoio e nenhuma carga foi aplicado: ${reason}`,
  },
  hostPartNotMeshed: {
    en: (reason: string) =>
      `The part was not meshed, and its supports and loads wait for a mesh: ${reason}`,
    de: (reason: string) =>
      `Das Teil wurde nicht vernetzt, und seine Lagerungen und Lasten warten auf ein Netz: ${reason}`,
    fr: (reason: string) =>
      `La pièce n'a pas été maillée, et ses appuis et charges attendent un maillage : ${reason}`,
    it: (reason: string) =>
      `Il pezzo non ha una mesh, e i suoi vincoli e carichi ne attendono una: ${reason}`,
    es: (reason: string) =>
      `La pieza no se malló, y sus apoyos y cargas esperan una malla: ${reason}`,
    pt: (reason: string) =>
      `A peça não tem malha, e os seus apoios e cargas esperam por uma: ${reason}`,
  },
  notKofemFile: {
    en: "Not a KoFEM file (.vtu or .zip)",
    de: "Keine KoFEM-Datei (.vtu oder .zip)",
    fr: "Pas un fichier KoFEM (.vtu ou .zip)",
    it: "Non è un file KoFEM (.vtu o .zip)",
    es: "No es un archivo de KoFEM (.vtu o .zip)",
    pt: "Não é um arquivo do KoFEM (.vtu ou .zip)",
  },
  loadFailedDetails: {
    en: "Details",
    de: "Details",
    fr: "Détails",
    it: "Dettagli",
    es: "Detalles",
    pt: "Detalhes",
  },
  ok: {
    en: "OK",
    de: "OK",
    fr: "OK",
    it: "OK",
    es: "Aceptar",
    pt: "OK",
  },
  settings: {
    en: "Settings",
    de: "Einstellungen",
    fr: "Paramètres",
    it: "Impostazioni",
    es: "Ajustes",
    pt: "Configurações",
  },
  language: {
    en: "Language",
    de: "Sprache",
    fr: "Langue",
    it: "Lingua",
    es: "Idioma",
    pt: "Idioma",
  },
  languageNotLoaded: {
    en: (language: string) =>
      `Could not load ${language}. Check your connection and try again.`,
    de: (language: string) =>
      `${language} konnte nicht geladen werden. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.`,
    fr: (language: string) =>
      `Impossible de charger ${language}. Vérifiez votre connexion et réessayez.`,
    it: (language: string) =>
      `Impossibile caricare ${language}. Controlla la connessione e riprova.`,
    es: (language: string) =>
      `No se pudo cargar ${language}. Comprueba tu conexión e inténtalo de nuevo.`,
    pt: (language: string) =>
      `Não foi possível carregar ${language}. Verifique sua conexão e tente novamente.`,
  },
  featureFlags: {
    en: "Feature flags",
    de: "Feature-Flags",
    fr: "Fonctionnalités expérimentales",
    it: "Funzioni sperimentali",
    es: "Funciones experimentales",
    pt: "Funcionalidades experimentais",
  },
  flagNetgenRs: {
    en: "Mesh with netgen-rs",
    de: "Mit netgen-rs vernetzen",
    fr: "Mailler avec netgen-rs",
    it: "Genera la mesh con netgen-rs",
    es: "Mallar con netgen-rs",
    pt: "Gerar malha com netgen-rs",
  },
  flagsBlocked: {
    en: "This browser does not store feature flags, so they hold for this visit only.",
    de: "Dieser Browser speichert keine Feature-Flags; sie gelten nur für diesen Besuch.",
    fr: "Ce navigateur n’enregistre pas les fonctionnalités expérimentales ; elles ne valent que pour cette visite.",
    it: "Questo browser non salva le funzioni sperimentali, che valgono solo per questa visita.",
    es: "Este navegador no guarda las funciones experimentales; solo valen para esta visita.",
    pt: "Este navegador não guarda as funcionalidades experimentais; valem só para esta visita.",
  },
  flagsUnreadable: {
    en: "The stored feature flags could not be read, so every flag is off.",
    de: "Die gespeicherten Feature-Flags konnten nicht gelesen werden; alle sind aus.",
    fr: "Les fonctionnalités expérimentales enregistrées sont illisibles ; toutes sont désactivées.",
    it: "Le funzioni sperimentali salvate non sono leggibili, quindi sono tutte disattivate.",
    es: "No se pudieron leer las funciones experimentales guardadas; todas están desactivadas.",
    pt: "Não foi possível ler as funcionalidades experimentais guardadas; estão todas desativadas.",
  },
  siteMenu: {
    en: "Site menu",
    de: "Seitenmenü",
    fr: "Menu du site",
    it: "Menu del sito",
    es: "Menú del sitio",
    pt: "Menu do site",
  },
  siteMenuTitle: {
    en: "Examples and theory",
    de: "Beispiele und Theorie",
    fr: "Exemples et théorie",
    it: "Esempi e teoria",
    es: "Ejemplos y teoría",
    pt: "Exemplos e teoria",
  },
  site: {
    en: "Site",
    de: "Website",
    fr: "Site",
    it: "Sito",
    es: "Sitio",
    pt: "Site",
  },
  backTo: {
    en: (example: string) => `Back to ${example}`,
    de: (example: string) => `Zurück zu ${example}`,
    fr: (example: string) => `Retour à ${example}`,
    it: (example: string) => `Torna a ${example}`,
    es: (example: string) => `Volver a ${example}`,
    pt: (example: string) => `Voltar a ${example}`,
  },
  examples: {
    en: "Examples",
    de: "Beispiele",
    fr: "Exemples",
    it: "Esempi",
    es: "Ejemplos",
    pt: "Exemplos",
  },
  theory: {
    en: "Theory",
    de: "Theorie",
    fr: "Théorie",
    it: "Teoria",
    es: "Teoría",
    pt: "Teoria",
  },
  notes: {
    en: "Notes",
    de: "Notizen",
    fr: "Notes",
    it: "Note",
    es: "Notas",
    pt: "Notas",
  },
  confirmLeave: {
    en: "Leave the app? Unsaved changes will be lost — save the current analysis first if you want to keep it.",
    de: "Die App verlassen? Nicht gespeicherte Änderungen gehen verloren – speichern Sie die aktuelle Analyse zuerst, wenn Sie sie behalten möchten.",
    fr: "Quitter l'application ? Les modifications non enregistrées seront perdues — enregistrez d'abord l'analyse en cours si vous voulez la conserver.",
    it: "Uscire dall'app? Le modifiche non salvate andranno perse — salva prima l'analisi corrente se vuoi conservarla.",
    es: "¿Salir de la aplicación? Se perderán los cambios no guardados: guarda primero el análisis actual si quieres conservarlo.",
    pt: "Sair do aplicativo? As alterações não salvas serão perdidas — salve primeiro a análise atual se quiser mantê-la.",
  },
});
