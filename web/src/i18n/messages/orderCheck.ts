// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// Results → Check convergence (KOF-492): the order-2 re-solve of a result.
export const orderCheckMessages = defineMessages({
  title: {
    en: "Convergence",
    de: "Konvergenz",
    fr: "Convergence",
    it: "Convergenza",
    es: "Convergencia",
    pt: "Convergência",
  },
  check: {
    en: "Check convergence",
    de: "Konvergenz prüfen",
    fr: "Vérifier la convergence",
    it: "Verifica convergenza",
    es: "Comprobar convergencia",
    pt: "Verificar convergência",
  },
  checking: {
    en: "Solving at order 2…",
    de: "Löse mit Ordnung 2…",
    fr: "Résolution à l'ordre 2…",
    it: "Soluzione all'ordine 2…",
    es: "Resolviendo con orden 2…",
    pt: "Resolvendo com ordem 2…",
  },
  hint: {
    en: "Solves this mesh again with quadratic elements and compares.",
    de: "Löst dieses Netz erneut mit quadratischen Elementen und vergleicht.",
    fr: "Résout ce maillage à nouveau avec des éléments quadratiques et compare.",
    it: "Risolve di nuovo questa mesh con elementi quadratici e confronta.",
    es: "Resuelve de nuevo esta malla con elementos cuadráticos y compara.",
    pt: "Resolve esta malha de novo com elementos quadráticos e compara.",
  },
  quantity: {
    en: "Quantity",
    de: "Größe",
    fr: "Grandeur",
    it: "Grandezza",
    es: "Magnitud",
    pt: "Grandeza",
  },
  order: {
    en: (order: number) => `Order ${order}`,
    de: (order: number) => `Ordnung ${order}`,
    fr: (order: number) => `Ordre ${order}`,
    it: (order: number) => `Ordine ${order}`,
    es: (order: number) => `Orden ${order}`,
    pt: (order: number) => `Ordem ${order}`,
  },
  change: {
    en: "Change",
    de: "Änderung",
    fr: "Écart",
    it: "Variazione",
    es: "Cambio",
    pt: "Variação",
  },
  converged: {
    en: (displacement: string, stress: string, tolerance: string) =>
      `Converged: max |U| changed by ${displacement} % and P99 σ_vm by ${stress} % at order 2, both within ${tolerance} %.`,
    de: (displacement: string, stress: string, tolerance: string) =>
      `Konvergiert: max. |U| änderte sich mit Ordnung 2 um ${displacement} % und P99 σ_vm um ${stress} %, beide innerhalb ${tolerance} %.`,
    fr: (displacement: string, stress: string, tolerance: string) =>
      `Convergé : |U| max. a varié de ${displacement} % et P99 σ_vm de ${stress} % à l'ordre 2, tous deux dans les ${tolerance} %.`,
    it: (displacement: string, stress: string, tolerance: string) =>
      `Convergente: |U| max è variato del ${displacement} % e P99 σ_vm del ${stress} % all'ordine 2, entrambi entro il ${tolerance} %.`,
    es: (displacement: string, stress: string, tolerance: string) =>
      `Convergido: |U| máx. cambió un ${displacement} % y P99 σ_vm un ${stress} % con orden 2, ambos dentro del ${tolerance} %.`,
    pt: (displacement: string, stress: string, tolerance: string) =>
      `Convergido: |U| máx. variou ${displacement} % e P99 σ_vm ${stress} % com ordem 2, ambos dentro de ${tolerance} %.`,
  },
  notConvergedDisplacement: {
    en: (displacement: string, tolerance: string) =>
      `Not converged: max |U| changed by ${displacement} % at order 2, more than ${tolerance} %. Solve with quadratic elements.`,
    de: (displacement: string, tolerance: string) =>
      `Nicht konvergiert: max. |U| änderte sich mit Ordnung 2 um ${displacement} %, mehr als ${tolerance} %. Lösen Sie mit quadratischen Elementen.`,
    fr: (displacement: string, tolerance: string) =>
      `Non convergé : |U| max. a varié de ${displacement} % à l'ordre 2, plus de ${tolerance} %. Résolvez avec des éléments quadratiques.`,
    it: (displacement: string, tolerance: string) =>
      `Non convergente: |U| max è variato del ${displacement} % all'ordine 2, più del ${tolerance} %. Risolvi con elementi quadratici.`,
    es: (displacement: string, tolerance: string) =>
      `No convergido: |U| máx. cambió un ${displacement} % con orden 2, más del ${tolerance} %. Resuelva con elementos cuadráticos.`,
    pt: (displacement: string, tolerance: string) =>
      `Não convergido: |U| máx. variou ${displacement} % com ordem 2, mais de ${tolerance} %. Resolva com elementos quadráticos.`,
  },
  notConvergedStress: {
    en: (stress: string, tolerance: string) =>
      `Not converged: P99 σ_vm changed by ${stress} % at order 2, more than ${tolerance} %. Solve with quadratic elements.`,
    de: (stress: string, tolerance: string) =>
      `Nicht konvergiert: P99 σ_vm änderte sich mit Ordnung 2 um ${stress} %, mehr als ${tolerance} %. Lösen Sie mit quadratischen Elementen.`,
    fr: (stress: string, tolerance: string) =>
      `Non convergé : P99 σ_vm a varié de ${stress} % à l'ordre 2, plus de ${tolerance} %. Résolvez avec des éléments quadratiques.`,
    it: (stress: string, tolerance: string) =>
      `Non convergente: P99 σ_vm è variato del ${stress} % all'ordine 2, più del ${tolerance} %. Risolvi con elementi quadratici.`,
    es: (stress: string, tolerance: string) =>
      `No convergido: P99 σ_vm cambió un ${stress} % con orden 2, más del ${tolerance} %. Resuelva con elementos cuadráticos.`,
    pt: (stress: string, tolerance: string) =>
      `Não convergido: P99 σ_vm variou ${stress} % com ordem 2, mais de ${tolerance} %. Resolva com elementos quadráticos.`,
  },
  notConvergedBoth: {
    en: (displacement: string, stress: string, tolerance: string) =>
      `Not converged: max |U| changed by ${displacement} % and P99 σ_vm by ${stress} % at order 2, more than ${tolerance} %. Solve with quadratic elements.`,
    de: (displacement: string, stress: string, tolerance: string) =>
      `Nicht konvergiert: max. |U| änderte sich mit Ordnung 2 um ${displacement} % und P99 σ_vm um ${stress} %, mehr als ${tolerance} %. Lösen Sie mit quadratischen Elementen.`,
    fr: (displacement: string, stress: string, tolerance: string) =>
      `Non convergé : |U| max. a varié de ${displacement} % et P99 σ_vm de ${stress} % à l'ordre 2, plus de ${tolerance} %. Résolvez avec des éléments quadratiques.`,
    it: (displacement: string, stress: string, tolerance: string) =>
      `Non convergente: |U| max è variato del ${displacement} % e P99 σ_vm del ${stress} % all'ordine 2, più del ${tolerance} %. Risolvi con elementi quadratici.`,
    es: (displacement: string, stress: string, tolerance: string) =>
      `No convergido: |U| máx. cambió un ${displacement} % y P99 σ_vm un ${stress} % con orden 2, más del ${tolerance} %. Resuelva con elementos cuadráticos.`,
    pt: (displacement: string, stress: string, tolerance: string) =>
      `Não convergido: |U| máx. variou ${displacement} % e P99 σ_vm ${stress} % com ordem 2, mais de ${tolerance} %. Resolva com elementos quadráticos.`,
  },
  noRun: {
    en: "This result was opened from a file. Solve again to check it.",
    de: "Dieses Ergebnis wurde aus einer Datei geöffnet. Lösen Sie erneut, um es zu prüfen.",
    fr: "Ce résultat a été ouvert depuis un fichier. Résolvez à nouveau pour le vérifier.",
    it: "Questo risultato è stato aperto da un file. Risolvi di nuovo per verificarlo.",
    es: "Este resultado se abrió desde un archivo. Resuelva de nuevo para comprobarlo.",
    pt: "Este resultado foi aberto de um arquivo. Resolva de novo para verificá-lo.",
  },
  alreadyQuadratic: {
    en: "This result is already quadratic. Run a mesh refinement study to check it.",
    de: "Dieses Ergebnis ist bereits quadratisch. Prüfen Sie es mit einer Netzverfeinerungsstudie.",
    fr: "Ce résultat est déjà quadratique. Lancez une étude de raffinement du maillage pour le vérifier.",
    it: "Questo risultato è già quadratico. Esegui uno studio di raffinamento della mesh per verificarlo.",
    es: "Este resultado ya es cuadrático. Ejecute un estudio de refinamiento de malla para comprobarlo.",
    pt: "Este resultado já é quadrático. Execute um estudo de refinamento de malha para verificá-lo.",
  },
  refused: {
    en: (reason: string) =>
      `Order 2 cannot be checked on this model. ${reason}`,
    de: (reason: string) =>
      `Ordnung 2 lässt sich an diesem Modell nicht prüfen. ${reason}`,
    fr: (reason: string) =>
      `L'ordre 2 ne peut pas être vérifié sur ce modèle. ${reason}`,
    it: (reason: string) =>
      `L'ordine 2 non può essere verificato su questo modello. ${reason}`,
    es: (reason: string) =>
      `El orden 2 no se puede comprobar en este modelo. ${reason}`,
    pt: (reason: string) =>
      `A ordem 2 não pode ser verificada neste modelo. ${reason}`,
  },
  failed: {
    en: (reason: string) => `The order-2 solve failed. ${reason}`,
    de: (reason: string) =>
      `Die Lösung mit Ordnung 2 ist fehlgeschlagen. ${reason}`,
    fr: (reason: string) => `La résolution à l'ordre 2 a échoué. ${reason}`,
    it: (reason: string) =>
      `La soluzione all'ordine 2 non è riuscita. ${reason}`,
    es: (reason: string) => `La resolución con orden 2 falló. ${reason}`,
    pt: (reason: string) => `A resolução com ordem 2 falhou. ${reason}`,
  },
  resultChanged: {
    en: "The result changed while the check ran. Check again.",
    de: "Das Ergebnis hat sich während der Prüfung geändert. Prüfen Sie erneut.",
    fr: "Le résultat a changé pendant la vérification. Vérifiez à nouveau.",
    it: "Il risultato è cambiato durante la verifica. Verifica di nuovo.",
    es: "El resultado cambió durante la comprobación. Compruebe de nuevo.",
    pt: "O resultado mudou durante a verificação. Verifique de novo.",
  },
  movedNothing: {
    en: "The result moves nothing, so there is no displacement to compare.",
    de: "Das Ergebnis verschiebt nichts, es gibt also keine Verschiebung zum Vergleichen.",
    fr: "Le résultat ne déplace rien : il n'y a aucun déplacement à comparer.",
    it: "Il risultato non sposta nulla, quindi non c'è spostamento da confrontare.",
    es: "El resultado no desplaza nada, así que no hay desplazamiento que comparar.",
    pt: "O resultado não desloca nada, então não há deslocamento a comparar.",
  },
  unstressed: {
    en: "The result carries no stress, so there is no stress to compare.",
    de: "Das Ergebnis enthält keine Spannung, es gibt also keine Spannung zum Vergleichen.",
    fr: "Le résultat ne comporte aucune contrainte : il n'y a aucune contrainte à comparer.",
    it: "Il risultato non contiene tensioni, quindi non c'è tensione da confrontare.",
    es: "El resultado no tiene tensión, así que no hay tensión que comparar.",
    pt: "O resultado não tem tensão, então não há tensão a comparar.",
  },
  noStress: {
    en: "The solve returned no von Mises stress to compare.",
    de: "Die Lösung lieferte keine Von-Mises-Spannung zum Vergleichen.",
    fr: "La résolution n'a renvoyé aucune contrainte de von Mises à comparer.",
    it: "La soluzione non ha restituito alcuna tensione di von Mises da confrontare.",
    es: "La resolución no devolvió tensión de von Mises que comparar.",
    pt: "A resolução não retornou tensão de von Mises a comparar.",
  },
});
