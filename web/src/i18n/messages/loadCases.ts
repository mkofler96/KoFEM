// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// Load cases (KOF-685): their form, their picker in Results, and how a check,
// a log line or an error names the case it is about.
export const loadCaseMessages = defineMessages({
  loadCase: {
    en: "Load case",
    de: "Lastfall",
    fr: "Cas de charge",
    it: "Caso di carico",
    es: "Caso de carga",
    pt: "Caso de carga",
  },
  loadCases: {
    en: "Load cases",
    de: "Lastfälle",
    fr: "Cas de charge",
    it: "Casi di carico",
    es: "Casos de carga",
    pt: "Casos de carga",
  },
  loadCaseHint: {
    en: "Loads that act at another time, on the same supports",
    de: "Lasten, die zu einer anderen Zeit auf dieselben Lager wirken",
    fr: "Charges qui agissent à un autre moment, sur les mêmes appuis",
    it: "Carichi che agiscono in un altro momento, sugli stessi vincoli",
    es: "Cargas que actúan en otro momento, sobre los mismos apoyos",
    pt: "Cargas que atuam em outro momento, sobre os mesmos apoios",
  },
  loads: {
    en: "Loads in this case",
    de: "Lasten in diesem Lastfall",
    fr: "Charges de ce cas",
    it: "Carichi in questo caso",
    es: "Cargas de este caso",
    pt: "Cargas neste caso",
  },
  onlyHere: {
    en: "It acts in no other load case: delete the load instead",
    de: "Sie wirkt in keinem anderen Lastfall: stattdessen die Last löschen",
    fr: "Elle n'agit dans aucun autre cas de charge : supprimez plutôt la charge",
    it: "Non agisce in altri casi di carico: eliminare invece il carico",
    es: "No actúa en ningún otro caso de carga: elimine la carga en su lugar",
    pt: "Não atua em outro caso de carga: exclua a carga",
  },
  deleteCase: {
    en: "Delete load case",
    de: "Lastfall löschen",
    fr: "Supprimer le cas de charge",
    it: "Elimina caso di carico",
    es: "Eliminar caso de carga",
    pt: "Excluir caso de carga",
  },
  weights: {
    en: "Load case weights",
    de: "Gewichte der Lastfälle",
    fr: "Poids des cas de charge",
    it: "Pesi dei casi di carico",
    es: "Pesos de los casos de carga",
    pt: "Pesos dos casos de carga",
  },
  weightsHint: {
    en: "How much each load case counts in the compliance that is minimized",
    de: "Wie stark jeder Lastfall in der minimierten Nachgiebigkeit zählt",
    fr: "Ce que pèse chaque cas de charge dans la compliance minimisée",
    it: "Quanto conta ogni caso di carico nella cedevolezza minimizzata",
    es: "Cuánto cuenta cada caso de carga en la flexibilidad que se minimiza",
    pt: "Quanto cada caso de carga conta na flexibilidade minimizada",
  },
  weightInvalid: {
    en: "Enter a number greater than 0",
    de: "Eine Zahl größer als 0 eingeben",
    fr: "Saisissez un nombre supérieur à 0",
    it: "Inserire un numero maggiore di 0",
    es: "Introduzca un número mayor que 0",
    pt: "Digite um número maior que 0",
  },
  inCase: {
    en: (name: string, message: string) => `${name}: ${message}`,
    de: (name: string, message: string) => `${name}: ${message}`,
    fr: (name: string, message: string) => `${name} : ${message}`,
    it: (name: string, message: string) => `${name}: ${message}`,
    es: (name: string, message: string) => `${name}: ${message}`,
    pt: (name: string, message: string) => `${name}: ${message}`,
  },
  solving: {
    en: (index: number, count: number, name: string) =>
      `Load case ${index} of ${count}: ${name}`,
    de: (index: number, count: number, name: string) =>
      `Lastfall ${index} von ${count}: ${name}`,
    fr: (index: number, count: number, name: string) =>
      `Cas de charge ${index} sur ${count} : ${name}`,
    it: (index: number, count: number, name: string) =>
      `Caso di carico ${index} di ${count}: ${name}`,
    es: (index: number, count: number, name: string) =>
      `Caso de carga ${index} de ${count}: ${name}`,
    pt: (index: number, count: number, name: string) =>
      `Caso de carga ${index} de ${count}: ${name}`,
  },
});
