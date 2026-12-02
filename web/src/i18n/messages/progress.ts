// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

export const progressMessages = defineMessages({
  meshingStep: {
    en: (step: number, steps: number) => `Meshing · step ${step} of ${steps}`,
    de: (step: number, steps: number) =>
      `Vernetzen · Schritt ${step} von ${steps}`,
    fr: (step: number, steps: number) =>
      `Maillage · étape ${step} sur ${steps}`,
    it: (step: number, steps: number) =>
      `Generazione mesh · passo ${step} di ${steps}`,
    es: (step: number, steps: number) => `Mallado · paso ${step} de ${steps}`,
    pt: (step: number, steps: number) =>
      `Gerando a malha · etapa ${step} de ${steps}`,
  },
  engineRestarting: {
    en: "Restarting engine…",
    de: "Engine wird neu gestartet…",
    fr: "Redémarrage du moteur…",
    it: "Riavvio del motore…",
    es: "Reiniciando el motor…",
    pt: "Reiniciando o motor…",
  },
  solvingAssembling: {
    en: "Solving · assembling",
    de: "Lösen · Assemblieren",
    fr: "Résolution · assemblage",
    it: "Risoluzione · assemblaggio",
    es: "Resolviendo · ensamblaje",
    pt: "Resolvendo · montagem",
  },
  solvingPreconditioner: {
    en: "Solving · building preconditioner",
    de: "Lösen · Vorkonditionierer aufbauen",
    fr: "Résolution · construction du préconditionneur",
    it: "Risoluzione · costruzione del precondizionatore",
    es: "Resolviendo · construcción del precondicionador",
    pt: "Resolvendo · construção do pré-condicionador",
  },
  solvingIteration: {
    en: (iteration: number) => `Solving · iteration ${iteration}`,
    de: (iteration: number) => `Lösen · Iteration ${iteration}`,
    fr: (iteration: number) => `Résolution · itération ${iteration}`,
    it: (iteration: number) => `Risoluzione · iterazione ${iteration}`,
    es: (iteration: number) => `Resolviendo · iteración ${iteration}`,
    pt: (iteration: number) => `Resolvendo · iteração ${iteration}`,
  },
  solvingPercent: {
    en: (percent: number, iteration: number) =>
      `Solving ${percent}% · iteration ${iteration}`,
    de: (percent: number, iteration: number) =>
      `Lösen ${percent} % · Iteration ${iteration}`,
    fr: (percent: number, iteration: number) =>
      `Résolution ${percent} % · itération ${iteration}`,
    it: (percent: number, iteration: number) =>
      `Risoluzione ${percent}% · iterazione ${iteration}`,
    es: (percent: number, iteration: number) =>
      `Resolviendo ${percent} % · iteración ${iteration}`,
    pt: (percent: number, iteration: number) =>
      `Resolvendo ${percent}% · iteração ${iteration}`,
  },
  done: {
    en: (seconds: string) => `Done in ${seconds} s`,
    de: (seconds: string) => `Fertig in ${seconds} s`,
    fr: (seconds: string) => `Terminé en ${seconds} s`,
    it: (seconds: string) => `Completato in ${seconds} s`,
    es: (seconds: string) => `Listo en ${seconds} s`,
    pt: (seconds: string) => `Concluído em ${seconds} s`,
  },
  failed: {
    en: "Failed",
    de: "Fehlgeschlagen",
    fr: "Échec",
    it: "Non riuscito",
    es: "Error",
    pt: "Falhou",
  },
  showLog: {
    en: "Show log",
    de: "Protokoll anzeigen",
    fr: "Afficher le journal",
    it: "Mostra log",
    es: "Mostrar registro",
    pt: "Mostrar registro",
  },
  hideLog: {
    en: "Hide log",
    de: "Protokoll ausblenden",
    fr: "Masquer le journal",
    it: "Nascondi log",
    es: "Ocultar registro",
    pt: "Ocultar registro",
  },
});
