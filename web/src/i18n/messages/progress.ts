// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// The progress card of a mesh or a solve (KOF-540) and its log overlay. A
// percentage appears only while CG iterates; German and French write a space
// before the per cent sign, as do Spanish typographic rules.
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
  // What Netgen does in each step of its OCC pipeline.
  stepSize: {
    en: "mesh size from the CAD curvature",
    de: "Netzgröße aus der CAD-Krümmung",
    fr: "taille de maille d'après la courbure CAO",
    it: "dimensione della mesh dalla curvatura CAD",
    es: "tamaño de malla según la curvatura CAD",
    pt: "tamanho da malha pela curvatura do CAD",
  },
  stepEdges: {
    en: "edges",
    de: "Kanten",
    fr: "arêtes",
    it: "spigoli",
    es: "aristas",
    pt: "arestas",
  },
  stepSurfaces: {
    en: "surfaces",
    de: "Flächen",
    fr: "faces",
    it: "facce",
    es: "caras",
    pt: "faces",
  },
  stepVolume: {
    en: "volume",
    de: "Volumen",
    fr: "volume",
    it: "volume",
    es: "volumen",
    pt: "volume",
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
  // The relative residual against the target it stops at, both formatted.
  residual: {
    en: (residual: string, target: string) =>
      `residual ${residual} → ${target}`,
    de: (residual: string, target: string) =>
      `Residuum ${residual} → ${target}`,
    fr: (residual: string, target: string) => `résidu ${residual} → ${target}`,
    it: (residual: string, target: string) => `residuo ${residual} → ${target}`,
    es: (residual: string, target: string) => `residuo ${residual} → ${target}`,
    pt: (residual: string, target: string) => `resíduo ${residual} → ${target}`,
  },
  done: {
    en: (seconds: string) => `Done in ${seconds} s`,
    de: (seconds: string) => `Fertig in ${seconds} s`,
    fr: (seconds: string) => `Terminé en ${seconds} s`,
    it: (seconds: string) => `Completato in ${seconds} s`,
    es: (seconds: string) => `Listo en ${seconds} s`,
    pt: (seconds: string) => `Concluído em ${seconds} s`,
  },
  showLogs: {
    en: "Show logs",
    de: "Protokoll anzeigen",
    fr: "Afficher le journal",
    it: "Mostra log",
    es: "Mostrar registro",
    pt: "Mostrar registro",
  },
  logsTitle: {
    en: "Logs",
    de: "Protokoll",
    fr: "Journal",
    it: "Log",
    es: "Registro",
    pt: "Registro",
  },
  closeLogs: {
    en: "Close logs",
    de: "Protokoll schließen",
    fr: "Fermer le journal",
    it: "Chiudi log",
    es: "Cerrar registro",
    pt: "Fechar registro",
  },
});
