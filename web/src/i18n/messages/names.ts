// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// The names a new item gets, in the language the app speaks when it is made
// (KOF-470, Option A). They are saved with the model, so a file keeps them
// whatever language later opens it; never compare against them.
export const namesMessages = defineMessages({
  steel: {
    en: "Steel",
    de: "Stahl",
    fr: "Acier",
    it: "Acciaio",
    es: "Acero",
    pt: "Aço",
  },
  material: {
    en: "Material",
    de: "Werkstoff",
    fr: "Matériau",
    it: "Materiale",
    es: "Material",
    pt: "Material",
  },
  support: {
    en: (n: number) => `Support ${n}`,
    de: (n: number) => `Lagerung ${n}`,
    fr: (n: number) => `Appui ${n}`,
    it: (n: number) => `Vincolo ${n}`,
    es: (n: number) => `Apoyo ${n}`,
    pt: (n: number) => `Apoio ${n}`,
  },
  load: {
    en: (n: number) => `Load ${n}`,
    de: (n: number) => `Last ${n}`,
    fr: (n: number) => `Charge ${n}`,
    it: (n: number) => `Carico ${n}`,
    es: (n: number) => `Carga ${n}`,
    pt: (n: number) => `Carga ${n}`,
  },
  loadCase: {
    en: (n: number) => `Load case ${n}`,
    de: (n: number) => `Lastfall ${n}`,
    fr: (n: number) => `Cas de charge ${n}`,
    it: (n: number) => `Caso di carico ${n}`,
    es: (n: number) => `Caso de carga ${n}`,
    pt: (n: number) => `Caso de carga ${n}`,
  },
  tie: {
    en: (n: number) => `Tie ${n}`,
    de: (n: number) => `Verbindung ${n}`,
    fr: (n: number) => `Liaison ${n}`,
    it: (n: number) => `Vincolo tie ${n}`,
    es: (n: number) => `Unión ${n}`,
    pt: (n: number) => `Ligação ${n}`,
  },
  contact: {
    en: (n: number) => `Contact ${n}`,
    de: (n: number) => `Kontakt ${n}`,
    fr: (n: number) => `Contact ${n}`,
    it: (n: number) => `Contatto ${n}`,
    es: (n: number) => `Contacto ${n}`,
    pt: (n: number) => `Contato ${n}`,
  },
  coupling: {
    en: (n: number) => `Coupling ${n}`,
    de: (n: number) => `Kopplung ${n}`,
    fr: (n: number) => `Couplage ${n}`,
    it: (n: number) => `Accoppiamento ${n}`,
    es: (n: number) => `Acoplamiento ${n}`,
    pt: (n: number) => `Acoplamento ${n}`,
  },
  face: {
    en: (n: number) => `Face ${n}`,
    de: (n: number) => `Fläche ${n}`,
    fr: (n: number) => `Face ${n}`,
    it: (n: number) => `Faccia ${n}`,
    es: (n: number) => `Cara ${n}`,
    pt: (n: number) => `Face ${n}`,
  },
  edge: {
    en: (n: number) => `Edge ${n}`,
    de: (n: number) => `Kante ${n}`,
    fr: (n: number) => `Arête ${n}`,
    it: (n: number) => `Spigolo ${n}`,
    es: (n: number) => `Arista ${n}`,
    pt: (n: number) => `Aresta ${n}`,
  },
  node: {
    en: (n: number) => `Node ${n}`,
    de: (n: number) => `Knoten ${n}`,
    fr: (n: number) => `Nœud ${n}`,
    it: (n: number) => `Nodo ${n}`,
    es: (n: number) => `Nodo ${n}`,
    pt: (n: number) => `Nó ${n}`,
  },
  // A selection while it is being picked: its name and how many mesh nodes
  // it holds, "Face 1 (37 nodes)".
  faceSelection: {
    en: (n: number, nodes: number) =>
      `Face ${n} (${nodes} ${nodes === 1 ? "node" : "nodes"})`,
    de: (n: number, nodes: number) => `Fläche ${n} (${nodes} Knoten)`,
    fr: (n: number, nodes: number) =>
      `Face ${n} (${nodes} ${nodes === 1 ? "nœud" : "nœuds"})`,
    it: (n: number, nodes: number) =>
      `Faccia ${n} (${nodes} ${nodes === 1 ? "nodo" : "nodi"})`,
    es: (n: number, nodes: number) =>
      `Cara ${n} (${nodes} ${nodes === 1 ? "nodo" : "nodos"})`,
    pt: (n: number, nodes: number) =>
      `Face ${n} (${nodes} ${nodes === 1 ? "nó" : "nós"})`,
  },
  edgeSelection: {
    en: (n: number, nodes: number) =>
      `Edge ${n} (${nodes} ${nodes === 1 ? "node" : "nodes"})`,
    de: (n: number, nodes: number) => `Kante ${n} (${nodes} Knoten)`,
    fr: (n: number, nodes: number) =>
      `Arête ${n} (${nodes} ${nodes === 1 ? "nœud" : "nœuds"})`,
    it: (n: number, nodes: number) =>
      `Spigolo ${n} (${nodes} ${nodes === 1 ? "nodo" : "nodi"})`,
    es: (n: number, nodes: number) =>
      `Arista ${n} (${nodes} ${nodes === 1 ? "nodo" : "nodos"})`,
    pt: (n: number, nodes: number) =>
      `Aresta ${n} (${nodes} ${nodes === 1 ? "nó" : "nós"})`,
  },
  nodeSelection: {
    en: (n: number, nodes: number) =>
      `Node ${n} (${nodes} ${nodes === 1 ? "node" : "nodes"})`,
    de: (n: number, nodes: number) => `Knoten ${n} (${nodes} Knoten)`,
    fr: (n: number, nodes: number) =>
      `Nœud ${n} (${nodes} ${nodes === 1 ? "nœud" : "nœuds"})`,
    it: (n: number, nodes: number) =>
      `Nodo ${n} (${nodes} ${nodes === 1 ? "nodo" : "nodi"})`,
    es: (n: number, nodes: number) =>
      `Nodo ${n} (${nodes} ${nodes === 1 ? "nodo" : "nodos"})`,
    pt: (n: number, nodes: number) =>
      `Nó ${n} (${nodes} ${nodes === 1 ? "nó" : "nós"})`,
  },
});
