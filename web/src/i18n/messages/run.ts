// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// What the solver worker is busy with, under a button that has to wait for it.
export const runMessages = defineMessages({
  geometryRunning: {
    en: "The geometry is being updated.",
    de: "Die Geometrie wird gerade aktualisiert.",
    fr: "La géométrie est en cours de mise à jour.",
    it: "La geometria è in fase di aggiornamento.",
    es: "La geometría se está actualizando.",
    pt: "A geometria está sendo atualizada.",
  },
  meshRunning: {
    en: "A mesh is being built.",
    de: "Ein Netz wird gerade erzeugt.",
    fr: "Un maillage est en cours de génération.",
    it: "È in corso la generazione di una mesh.",
    es: "Se está generando una malla.",
    pt: "Uma malha está sendo gerada.",
  },
  solveRunning: {
    en: "A solve is running.",
    de: "Eine Berechnung läuft.",
    fr: "Une résolution est en cours.",
    it: "È in corso una risoluzione.",
    es: "Hay una resolución en curso.",
    pt: "Uma resolução está em andamento.",
  },
  studyRunning: {
    en: "A mesh refinement study is running.",
    de: "Eine Netzverfeinerungsstudie läuft.",
    fr: "Une étude de raffinement du maillage est en cours.",
    it: "È in corso uno studio di raffinamento della mesh.",
    es: "Hay un estudio de refinamiento de malla en curso.",
    pt: "Um estudo de refinamento de malha está em andamento.",
  },
  optimizeRunning: {
    en: "An optimization is running.",
    de: "Eine Optimierung läuft.",
    fr: "Une optimisation est en cours.",
    it: "È in corso un'ottimizzazione.",
    es: "Hay una optimización en curso.",
    pt: "Uma otimização está em andamento.",
  },
  fullPartRunning: {
    en: "The full part is being solved for a starting compliance limit.",
    de: "Das volle Bauteil wird für eine Start-Nachgiebigkeitsgrenze berechnet.",
    fr: "La pièce pleine est en cours de calcul pour une limite de souplesse de départ.",
    it: "Il pezzo pieno è in fase di calcolo per un limite di cedevolezza iniziale.",
    es: "Se está calculando la pieza completa para un límite de flexibilidad inicial.",
    pt: "A peça cheia está sendo calculada para um limite de flexibilidade inicial.",
  },
  loadPathCheckRunning: {
    en: "Checking whether the design still joins the load to the supports.",
    de: "Es wird geprüft, ob das Design die Last noch mit den Lagern verbindet.",
    fr: "Vérification en cours : la forme relie-t-elle encore la charge aux appuis ?",
    it: "Verifica in corso: il progetto collega ancora il carico ai vincoli?",
    es: "Se comprueba si el diseño aún une la carga con los apoyos.",
    pt: "Verificando se o projeto ainda liga a carga aos apoios.",
  },
  // Why a request ended that was in the worker when the engine was restarted.
  engineRestarted: {
    en: "The engine was restarted. Please start again.",
    de: "Die Engine wurde neu gestartet. Bitte starten Sie den Vorgang erneut.",
    fr: "Le moteur a été redémarré. Veuillez relancer l'opération.",
    it: "Il motore è stato riavviato. Avvia di nuovo l'operazione.",
    es: "El motor se ha reiniciado. Vuelve a iniciar la operación.",
    pt: "O motor foi reiniciado. Inicie a operação novamente.",
  },
});
