// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// Why a study (.yaml) cannot be opened in the app. What is wrong inside the
// file its reader says (lib/study/read), in English as on the command line.
export const studyFileMessages = defineMessages({
  needsCadFile: {
    en: (path: string) => `Choose ${path} together with the study`,
    de: (path: string) => `${path} zusammen mit der Studie auswählen`,
    fr: (path: string) => `Choisissez ${path} en même temps que l'étude`,
    it: (path: string) => `Scegli ${path} insieme allo studio`,
    es: (path: string) => `Elige ${path} junto con el estudio`,
    pt: (path: string) => `Escolha ${path} junto com o estudo`,
  },
  otherCadFile: {
    en: (files: string, path: string) =>
      `${files} is not the ${path} the study was made for`,
    de: (files: string, path: string) =>
      `${files} ist nicht die Datei ${path}, für die die Studie erstellt wurde`,
    fr: (files: string, path: string) =>
      `${files} n'est pas le fichier ${path} pour lequel l'étude a été faite`,
    it: (files: string, path: string) =>
      `${files} non è il file ${path} per cui è stato fatto lo studio`,
    es: (files: string, path: string) =>
      `${files} no es el archivo ${path} para el que se hizo el estudio`,
    pt: (files: string, path: string) =>
      `${files} não é o arquivo ${path} para o qual o estudo foi feito`,
  },
  oneAtATime: {
    en: "Choose one analysis, or one study with its CAD file",
    de: "Eine Analyse auswählen, oder eine Studie mit ihrer CAD-Datei",
    fr: "Choisissez une analyse, ou une étude avec son fichier CAO",
    it: "Scegli una analisi, o uno studio con il suo file CAD",
    es: "Elige un análisis, o un estudio con su archivo CAD",
    pt: "Escolha uma análise, ou um estudo com seu arquivo CAD",
  },
  needsHttps: {
    en: "A study opens only where KoFEM is served over https",
    de: "Eine Studie lässt sich nur öffnen, wenn KoFEM über https läuft",
    fr: "Une étude ne s'ouvre que si KoFEM est servi en https",
    it: "Uno studio si apre solo se KoFEM è servito via https",
    es: "Un estudio solo se abre si KoFEM se sirve por https",
    pt: "Um estudo só abre se o KoFEM for servido por https",
  },
});
