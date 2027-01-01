// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// The Mesh entry: its settings, the mesh it made, what a failed mesh found
// wrong with the geometry, and the notices after a mesh changes the model.
export const meshMessages = defineMessages({
  noGeometryToRemesh: {
    en: "This mesh has no geometry, so it cannot be re-meshed. Import the STEP file to mesh it again.",
    de: "Dieses Netz hat keine Geometrie und kann daher nicht neu erzeugt werden. Importieren Sie die STEP-Datei, um es erneut zu vernetzen.",
    fr: "Ce maillage n'a pas de géométrie et ne peut donc pas être régénéré. Importez le fichier STEP pour le mailler à nouveau.",
    it: "Questa mesh non ha geometria, quindi non può essere rigenerata. Importa il file STEP per generarla di nuovo.",
    es: "Esta malla no tiene geometría, así que no se puede volver a mallar. Importa el archivo STEP para mallarla de nuevo.",
    pt: "Esta malha não tem geometria, então não pode ser gerada de novo. Importe o arquivo STEP para gerá-la novamente.",
  },
  noMesh: {
    en: "No mesh — import a STEP file to mesh.",
    de: "Kein Netz – importieren Sie eine STEP-Datei zum Vernetzen.",
    fr: "Aucun maillage — importez un fichier STEP pour mailler.",
    it: "Nessuna mesh — importa un file STEP per generarla.",
    es: "Sin malla: importa un archivo STEP para mallar.",
    pt: "Sem malha — importe um arquivo STEP para gerar a malha.",
  },
  ok: {
    en: "OK",
    de: "OK",
    fr: "OK",
    it: "OK",
    es: "Aceptar",
    pt: "OK",
  },
  nodes: {
    en: "Nodes",
    de: "Knoten",
    fr: "Nœuds",
    it: "Nodi",
    es: "Nodos",
    pt: "Nós",
  },
  nodeCountPending: {
    en: "Counting the nodes",
    de: "Knoten werden gezählt",
    fr: "Comptage des nœuds",
    it: "Conteggio dei nodi",
    es: "Contando los nodos",
    pt: "Contando os nós",
  },
  nodeCountUnreadable: {
    en: (reason: string) => `The nodes cannot be counted: ${reason}`,
    de: (reason: string) => `Die Knoten lassen sich nicht zählen: ${reason}`,
    fr: (reason: string) => `Impossible de compter les nœuds : ${reason}`,
    it: (reason: string) => `Impossibile contare i nodi: ${reason}`,
    es: (reason: string) => `No se pueden contar los nodos: ${reason}`,
    pt: (reason: string) => `Não é possível contar os nós: ${reason}`,
  },
  elements: {
    en: "Elements",
    de: "Elemente",
    fr: "Éléments",
    it: "Elementi",
    es: "Elementos",
    pt: "Elementos",
  },
  sizes: {
    en: (target: string, min: string) => `target ${target} mm, min ${min} mm`,
    de: (target: string, min: string) => `Ziel ${target} mm, min. ${min} mm`,
    fr: (target: string, min: string) => `cible ${target} mm, min ${min} mm`,
    it: (target: string, min: string) =>
      `obiettivo ${target} mm, min ${min} mm`,
    es: (target: string, min: string) =>
      `objetivo ${target} mm, mín. ${min} mm`,
    pt: (target: string, min: string) => `alvo ${target} mm, mín. ${min} mm`,
  },

  maxSize: {
    en: (size: string) => `target ${size} mm`,
    de: (size: string) => `Ziel ${size} mm`,
    fr: (size: string) => `cible ${size} mm`,
    it: (size: string) => `obiettivo ${size} mm`,
    es: (size: string) => `objetivo ${size} mm`,
    pt: (size: string) => `alvo ${size} mm`,
  },
  maxElementSize: {
    en: "Target element size",
    de: "Ziel-Elementgröße",
    fr: "Taille cible d'élément",
    it: "Dimensione obiettivo elemento",
    es: "Tamaño objetivo de elemento",
    pt: "Tamanho-alvo do elemento",
  },
  maxElementSizeTip: {
    en: "Element size to aim for, in mm. Short edges and curves are meshed finer.",
    de: "Angestrebte Elementgröße in mm. Kurze Kanten und Rundungen werden feiner vernetzt.",
    fr: "Taille d'élément visée, en mm. Les arêtes courtes et les courbes sont maillées plus finement.",
    it: "Dimensione degli elementi da ottenere, in mm. Spigoli corti e curve sono meshati più fini.",
    es: "Tamaño de elemento buscado, en mm. Las aristas cortas y las curvas se mallan más finas.",
    pt: "Tamanho de elemento pretendido, em mm. Arestas curtas e curvas são malhadas mais finas.",
  },
  minElementSize: {
    en: "Min element size",
    de: "Min. Elementgröße",
    fr: "Taille min. d'élément",
    it: "Dimensione min elemento",
    es: "Tamaño mín. de elemento",
    pt: "Tamanho mín. do elemento",
  },
  minElementSizeTip: {
    en: "Smallest element size, in mm. 0 means no limit.",
    de: "Kleinste Elementgröße in mm. 0 heißt ohne Grenze.",
    fr: "Plus petite taille d'élément, en mm. 0 signifie sans limite.",
    it: "Dimensione minima degli elementi, in mm. 0 significa nessun limite.",
    es: "Tamaño mínimo de elemento, en mm. 0 significa sin límite.",
    pt: "Tamanho mínimo do elemento, em mm. 0 significa sem limite.",
  },
  elementOrder: {
    en: "Element order",
    de: "Elementordnung",
    fr: "Ordre des éléments",
    it: "Ordine degli elementi",
    es: "Orden de elemento",
    pt: "Ordem do elemento",
  },
  elementOrderTip: {
    en: "Applied when solving — changing it needs no new mesh.",
    de: "Wird beim Lösen angewendet – eine Änderung braucht kein neues Netz.",
    fr: "Appliqué à la résolution — le changer ne demande pas de nouveau maillage.",
    it: "Applicato alla risoluzione — cambiarlo non richiede una nuova mesh.",
    es: "Se aplica al resolver: cambiarlo no requiere una malla nueva.",
    pt: "Aplicada ao resolver — mudá-la não exige uma nova malha.",
  },
  linear: {
    en: "Linear (1st order)",
    de: "Linear (1. Ordnung)",
    fr: "Linéaire (1er ordre)",
    it: "Lineare (1° ordine)",
    es: "Lineal (1.er orden)",
    pt: "Linear (1ª ordem)",
  },
  quadratic: {
    en: "Quadratic (2nd order)",
    de: "Quadratisch (2. Ordnung)",
    fr: "Quadratique (2e ordre)",
    it: "Quadratico (2° ordine)",
    es: "Cuadrático (2.º orden)",
    pt: "Quadrático (2ª ordem)",
  },
  sizesChanged: {
    en: (sizes: string) =>
      `Regenerate to apply the new sizes — the current mesh was made with ${sizes}.`,
    de: (sizes: string) =>
      `Neu erzeugen, um die neuen Größen anzuwenden – das aktuelle Netz wurde mit ${sizes} erstellt.`,
    fr: (sizes: string) =>
      `Régénérez pour appliquer les nouvelles tailles — le maillage actuel a été créé avec ${sizes}.`,
    it: (sizes: string) =>
      `Rigenera per applicare le nuove dimensioni — la mesh attuale è stata creata con ${sizes}.`,
    es: (sizes: string) =>
      `Regenera para aplicar los nuevos tamaños: la malla actual se creó con ${sizes}.`,
    pt: (sizes: string) =>
      `Gere de novo para aplicar os novos tamanhos — a malha atual foi gerada com ${sizes}.`,
  },
  suggestedSizes: {
    en: "Suggested sizes",
    de: "Vorgeschlagene Größen",
    fr: "Tailles suggérées",
    it: "Dimensioni suggerite",
    es: "Tamaños sugeridos",
    pt: "Tamanhos sugeridos",
  },
  suggestedSizesTip: {
    en: "Suggested sizes: the file does not record the ones this mesh was made with.",
    de: "Vorgeschlagene Größen: Die Datei enthält nicht die, mit denen dieses Netz erstellt wurde.",
    fr: "Tailles suggérées : le fichier n'indique pas celles de ce maillage.",
    it: "Dimensioni suggerite: il file non riporta quelle di questa mesh.",
    es: "Tamaños sugeridos: el archivo no indica los de esta malla.",
    pt: "Tamanhos sugeridos: o arquivo não registra os desta malha.",
  },
  bodiesChanged: {
    en: "Regenerate to match the bodies — one was suppressed or restored after this mesh was made.",
    de: "Neu erzeugen, um den Körpern zu entsprechen – einer wurde nach dem Erstellen dieses Netzes unterdrückt oder wiederhergestellt.",
    fr: "Régénérez pour correspondre aux corps — l'un d'eux a été supprimé ou rétabli après la création de ce maillage.",
    it: "Rigenera per allinearti ai corpi — uno è stato soppresso o ripristinato dopo la creazione di questa mesh.",
    es: "Regenera para que coincida con los cuerpos: uno se suprimió o restauró después de crear esta malla.",
    pt: "Gere de novo para corresponder aos corpos — um foi suprimido ou restaurado depois que esta malha foi gerada.",
  },
  meshing: {
    en: "Meshing…",
    de: "Vernetzen…",
    fr: "Maillage…",
    it: "Generazione mesh…",
    es: "Mallando…",
    pt: "Gerando malha…",
  },
  regenerateMesh: {
    en: "⟳ Regenerate mesh",
    de: "⟳ Netz neu erzeugen",
    fr: "⟳ Régénérer le maillage",
    it: "⟳ Rigenera mesh",
    es: "⟳ Regenerar malla",
    pt: "⟳ Gerar malha de novo",
  },
  generateMesh: {
    en: "▶  Generate mesh",
    de: "▶  Netz erzeugen",
    fr: "▶  Générer le maillage",
    it: "▶  Genera mesh",
    es: "▶  Generar malla",
    pt: "▶  Gerar malha",
  },
  hingeWarning: {
    en: (lines: number) =>
      `Geometric singularity detected (hinge): the part pinches to zero thickness along ${lines === 1 ? "a line" : `${lines} lines`}, so it can't be meshed. Highlighted in the view.`,
    de: (lines: number) =>
      `Geometrische Singularität erkannt (Scharnier): Das Teil verjüngt sich ${lines === 1 ? "entlang einer Linie" : `entlang ${lines} Linien`} auf null Dicke und kann daher nicht vernetzt werden. In der Ansicht hervorgehoben.`,
    fr: (lines: number) =>
      `Singularité géométrique détectée (charnière) : la pièce se réduit à une épaisseur nulle le long ${lines === 1 ? "d'une ligne" : `de ${lines} lignes`} et ne peut donc pas être maillée. Mise en évidence dans la vue.`,
    it: (lines: number) =>
      `Singolarità geometrica rilevata (cerniera): il pezzo si assottiglia a spessore nullo lungo ${lines === 1 ? "una linea" : `${lines} linee`}, quindi non può essere meshato. Evidenziata nella vista.`,
    es: (lines: number) =>
      `Singularidad geométrica detectada (bisagra): la pieza se estrecha hasta espesor cero a lo largo de ${lines === 1 ? "una línea" : `${lines} líneas`}, así que no se puede mallar. Resaltada en la vista.`,
    pt: (lines: number) =>
      `Singularidade geométrica detectada (dobradiça): a peça se estreita até espessura zero ao longo de ${lines === 1 ? "uma linha" : `${lines} linhas`}, então não pode receber malha. Destacada na vista.`,
  },
  repairWidth: {
    en: "Repair width",
    de: "Reparaturbreite",
    fr: "Largeur de réparation",
    it: "Larghezza riparazione",
    es: "Ancho de reparación",
    pt: "Largura do reparo",
  },
  repairWidthTip: {
    en: "Width of the repair across the line, in mm.",
    de: "Breite der Reparatur quer zur Linie in mm.",
    fr: "Largeur de la réparation en travers de la ligne, en mm.",
    it: "Larghezza della riparazione trasversale alla linea, in mm.",
    es: "Ancho de la reparación a través de la línea, en mm.",
    pt: "Largura do reparo transversal à linha, em mm.",
  },
  separate: {
    en: "Separate",
    de: "Trennen",
    fr: "Séparer",
    it: "Separa",
    es: "Separar",
    pt: "Separar",
  },
  separateTip: {
    en: "Cut a small gap along the line. Removes a little material.",
    de: "Schneidet einen kleinen Spalt entlang der Linie. Entfernt etwas Material.",
    fr: "Découpe un petit espace le long de la ligne. Enlève un peu de matière.",
    it: "Taglia una piccola fessura lungo la linea. Toglie un po' di materiale.",
    es: "Corta una pequeña ranura a lo largo de la línea. Quita un poco de material.",
    pt: "Corta uma pequena fenda ao longo da linha. Remove um pouco de material.",
  },
  connect: {
    en: "Connect",
    de: "Verbinden",
    fr: "Relier",
    it: "Collega",
    es: "Conectar",
    pt: "Conectar",
  },
  connectTip: {
    en: "Weld the two sides along the line. Adds a little material.",
    de: "Verschweißt beide Seiten entlang der Linie. Fügt etwas Material hinzu.",
    fr: "Soude les deux côtés le long de la ligne. Ajoute un peu de matière.",
    it: "Salda i due lati lungo la linea. Aggiunge un po' di materiale.",
    es: "Suelda los dos lados a lo largo de la línea. Añade un poco de material.",
    pt: "Solda os dois lados ao longo da linha. Adiciona um pouco de material.",
  },
  coneWarning: {
    en: (cones: number) =>
      cones === 1
        ? "The mesher can't handle a sharp cone tip here, highlighted in the view. Splitting the face fixes this without changing the shape."
        : `The mesher can't handle ${cones} sharp cone tips here, highlighted in the view. Splitting the faces fixes this without changing the shape.`,
    de: (cones: number) =>
      cones === 1
        ? "Der Vernetzer kann hier eine spitze Kegelspitze nicht verarbeiten (in der Ansicht hervorgehoben). Das Teilen der Fläche behebt das, ohne die Form zu ändern."
        : `Der Vernetzer kann hier ${cones} spitze Kegelspitzen nicht verarbeiten (in der Ansicht hervorgehoben). Das Teilen der Flächen behebt das, ohne die Form zu ändern.`,
    fr: (cones: number) =>
      cones === 1
        ? "Le mailleur ne sait pas traiter une pointe de cône aiguë ici, mise en évidence dans la vue. Découper la face corrige cela sans changer la forme."
        : `Le mailleur ne sait pas traiter ${cones} pointes de cône aiguës ici, mises en évidence dans la vue. Découper les faces corrige cela sans changer la forme.`,
    it: (cones: number) =>
      cones === 1
        ? "Il generatore di mesh non gestisce qui una punta di cono acuminata, evidenziata nella vista. Dividere la faccia risolve senza cambiare la forma."
        : `Il generatore di mesh non gestisce qui ${cones} punte di cono acuminate, evidenziate nella vista. Dividere le facce risolve senza cambiare la forma.`,
    es: (cones: number) =>
      cones === 1
        ? "El mallador no puede con una punta de cono afilada aquí, resaltada en la vista. Dividir la cara lo soluciona sin cambiar la forma."
        : `El mallador no puede con ${cones} puntas de cono afiladas aquí, resaltadas en la vista. Dividir las caras lo soluciona sin cambiar la forma.`,
    pt: (cones: number) =>
      cones === 1
        ? "O gerador de malha não consegue tratar uma ponta de cone aguda aqui, destacada na vista. Dividir a face resolve isso sem mudar a forma."
        : `O gerador de malha não consegue tratar ${cones} pontas de cone agudas aqui, destacadas na vista. Dividir as faces resolve isso sem mudar a forma.`,
  },
  splitFaces: {
    en: (faces: number): string => (faces === 1 ? "Split face" : "Split faces"),
    de: (faces: number) => (faces === 1 ? "Fläche teilen" : "Flächen teilen"),
    fr: (faces: number) =>
      faces === 1 ? "Découper la face" : "Découper les faces",
    it: (faces: number) => (faces === 1 ? "Dividi faccia" : "Dividi facce"),
    es: (faces: number) => (faces === 1 ? "Dividir cara" : "Dividir caras"),
    pt: (faces: number) => (faces === 1 ? "Dividir face" : "Dividir faces"),
  },
  unmeshedFaces: {
    en: (faces: number) =>
      `The mesher couldn't mesh ${faces} ${faces === 1 ? "face" : "faces"}, highlighted in the view`,
    de: (faces: number) =>
      faces === 1
        ? "Der Vernetzer konnte 1 Fläche nicht vernetzen, in der Ansicht hervorgehoben"
        : `Der Vernetzer konnte ${faces} Flächen nicht vernetzen, in der Ansicht hervorgehoben`,
    fr: (faces: number) =>
      faces === 1
        ? "Le mailleur n'a pas pu mailler 1 face, mise en évidence dans la vue"
        : `Le mailleur n'a pas pu mailler ${faces} faces, mises en évidence dans la vue`,
    it: (faces: number) =>
      faces === 1
        ? "Il generatore di mesh non è riuscito a meshare 1 faccia, evidenziata nella vista"
        : `Il generatore di mesh non è riuscito a meshare ${faces} facce, evidenziate nella vista`,
    es: (faces: number) =>
      faces === 1
        ? "El mallador no pudo mallar 1 cara, resaltada en la vista"
        : `El mallador no pudo mallar ${faces} caras, resaltadas en la vista`,
    pt: (faces: number) =>
      faces === 1
        ? "O gerador de malha não conseguiu gerar malha em 1 face, destacada na vista"
        : `O gerador de malha não conseguiu gerar malha em ${faces} faces, destacadas na vista`,
  },
  unmeshedWidth: {
    en: (faces: number, width: string) =>
      faces === 1 ? ` (${width} mm wide)` : ` (narrowest ${width} mm wide)`,
    de: (faces: number, width: string) =>
      faces === 1 ? ` (${width} mm breit)` : ` (schmalste ${width} mm breit)`,
    fr: (faces: number, width: string) =>
      faces === 1
        ? ` (${width} mm de large)`
        : ` (la plus étroite : ${width} mm de large)`,
    it: (faces: number, width: string) =>
      faces === 1
        ? ` (larga ${width} mm)`
        : ` (la più stretta larga ${width} mm)`,
    es: (faces: number, width: string) =>
      faces === 1
        ? ` (${width} mm de ancho)`
        : ` (la más estrecha, ${width} mm de ancho)`,
    pt: (faces: number, width: string) =>
      faces === 1
        ? ` (${width} mm de largura)`
        : ` (a mais estreita com ${width} mm de largura)`,
  },
  narrowerThanMin: {
    en: (faces: number): string =>
      faces === 1
        ? "It is narrower than the minimum element size."
        : "They are narrower than the minimum element size.",
    de: (faces: number) =>
      faces === 1
        ? "Sie ist schmaler als die minimale Elementgröße."
        : "Sie sind schmaler als die minimale Elementgröße.",
    fr: (faces: number) =>
      faces === 1
        ? "Elle est plus étroite que la taille minimale d'élément."
        : "Elles sont plus étroites que la taille minimale d'élément.",
    it: (faces: number) =>
      faces === 1
        ? "È più stretta della dimensione minima degli elementi."
        : "Sono più strette della dimensione minima degli elementi.",
    es: (faces: number) =>
      faces === 1
        ? "Es más estrecha que el tamaño mínimo de elemento."
        : "Son más estrechas que el tamaño mínimo de elemento.",
    pt: (faces: number) =>
      faces === 1
        ? "Ela é mais estreita que o tamanho mínimo do elemento."
        : "Elas são mais estreitas que o tamanho mínimo do elemento.",
  },
  trySmallerSize: {
    en: "Try a smaller element size.",
    de: "Versuchen Sie eine kleinere Elementgröße.",
    fr: "Essayez une taille d'élément plus petite.",
    it: "Prova una dimensione degli elementi più piccola.",
    es: "Prueba un tamaño de elemento más pequeño.",
    pt: "Tente um tamanho de elemento menor.",
  },
  repairNarrowFaces: {
    en: (faces: number) =>
      faces === 1 ? "Repair narrow face" : `Repair ${faces} narrow faces`,
    de: (faces: number) =>
      faces === 1
        ? "Schmale Fläche reparieren"
        : `${faces} schmale Flächen reparieren`,
    fr: (faces: number) =>
      faces === 1
        ? "Réparer la face étroite"
        : `Réparer ${faces} faces étroites`,
    it: (faces: number) =>
      faces === 1 ? "Ripara faccia stretta" : `Ripara ${faces} facce strette`,
    es: (faces: number) =>
      faces === 1
        ? "Reparar cara estrecha"
        : `Reparar ${faces} caras estrechas`,
    pt: (faces: number) =>
      faces === 1
        ? "Reparar face estreita"
        : `Reparar ${faces} faces estreitas`,
  },
  repairNarrowFacesNote: {
    en: "Changes the shape by about the face width, which can affect results right next to it. If that detail matters, fix it in CAD.",
    de: "Ändert die Form etwa um die Flächenbreite, was Ergebnisse direkt daneben beeinflussen kann. Ist dieses Detail wichtig, beheben Sie es im CAD.",
    fr: "Modifie la forme d'environ la largeur de la face, ce qui peut influencer les résultats juste à côté. Si ce détail compte, corrigez-le dans la CAO.",
    it: "Cambia la forma di circa la larghezza della faccia, il che può influire sui risultati subito accanto. Se quel dettaglio conta, correggilo nel CAD.",
    es: "Cambia la forma aproximadamente en el ancho de la cara, lo que puede afectar a los resultados justo al lado. Si ese detalle importa, corrígelo en el CAD.",
    pt: "Muda a forma em cerca da largura da face, o que pode afetar os resultados logo ao lado. Se esse detalhe importa, corrija no CAD.",
  },
  openSurface: {
    en: "This part is open along the highlighted edges, so it can't be meshed. Close it in CAD, export it as a solid and import it again.",
    de: "Dieses Teil ist an den hervorgehobenen Kanten offen und kann deshalb nicht vernetzt werden. Schließen Sie es im CAD, exportieren Sie es als Volumenkörper und importieren Sie es erneut.",
    fr: "Cette pièce est ouverte le long des arêtes mises en évidence et ne peut donc pas être maillée. Fermez-la dans la CAO, exportez-la comme solide et réimportez-la.",
    it: "Questo pezzo è aperto lungo gli spigoli evidenziati, quindi non può essere discretizzato. Chiudilo nel CAD, esportalo come solido e importalo di nuovo.",
    es: "Esta pieza está abierta a lo largo de las aristas resaltadas, así que no se puede mallar. Ciérrala en el CAD, expórtala como sólido y vuelve a importarla.",
    pt: "Esta peça está aberta ao longo das arestas destacadas, por isso não é possível gerar a malha. Feche-a no CAD, exporte-a como sólido e importe-a novamente.",
  },
  openSurfaceGap: {
    en: (gap: string) =>
      `The faces of this part are up to ${gap} mm apart along the highlighted edges, so it can't be meshed.`,
    de: (gap: string) =>
      `Die Flächen dieses Teils liegen an den hervorgehobenen Kanten bis zu ${gap} mm auseinander, deshalb kann es nicht vernetzt werden.`,
    fr: (gap: string) =>
      `Les faces de cette pièce sont écartées de ${gap} mm au plus le long des arêtes mises en évidence, elle ne peut donc pas être maillée.`,
    it: (gap: string) =>
      `Le facce di questo pezzo distano fino a ${gap} mm lungo gli spigoli evidenziati, quindi non può essere discretizzato.`,
    es: (gap: string) =>
      `Las caras de esta pieza están separadas hasta ${gap} mm a lo largo de las aristas resaltadas, así que no se puede mallar.`,
    pt: (gap: string) =>
      `As faces desta peça estão afastadas em até ${gap} mm ao longo das arestas destacadas, por isso não é possível gerar a malha.`,
  },
  leftOut: {
    en: "The highlighted faces enclose no solid, so they are left out of the mesh.",
    de: "Die hervorgehobenen Flächen umschließen keinen Volumenkörper und werden deshalb nicht vernetzt.",
    fr: "Les faces mises en évidence n'enferment aucun solide et sont donc exclues du maillage.",
    it: "Le facce evidenziate non racchiudono alcun solido, quindi sono escluse dalla mesh.",
    es: "Las caras resaltadas no encierran ningún sólido, así que quedan fuera de la malla.",
    pt: "As faces destacadas não encerram nenhum sólido, por isso ficam fora da malha.",
  },
  closeGaps: {
    en: "Close gaps",
    de: "Spalte schließen",
    fr: "Fermer les jeux",
    it: "Chiudi le fessure",
    es: "Cerrar los huecos",
    pt: "Fechar as folgas",
  },
  closeGapsTip: {
    en: "Joins the faces across the gap. It is narrower than the minimum element size, so the mesh would not resolve it.",
    de: "Verbindet die Flächen über den Spalt hinweg. Er ist schmaler als die minimale Elementgröße, das Netz würde ihn also nicht auflösen.",
    fr: "Relie les faces par-dessus le jeu. Il est plus étroit que la taille minimale d'élément, le maillage ne le représenterait donc pas.",
    it: "Unisce le facce attraverso la fessura. È più stretta della dimensione minima degli elementi, quindi la mesh non la rappresenterebbe.",
    es: "Une las caras a través del hueco. Es más estrecho que el tamaño mínimo de elemento, así que la malla no lo representaría.",
    pt: "Une as faces através da folga. Ela é mais estreita que o tamanho mínimo do elemento, então a malha não a representaria.",
  },
  selfIntersection: {
    en: (places: number) =>
      `Faces of this part touch or run through each other in ${places} ${places === 1 ? "place" : "places"}, highlighted in the view. No element size can mesh that. Correct the part in CAD and import it again.`,
    de: (places: number) =>
      `Flächen dieses Teils berühren oder durchdringen sich an ${places} ${places === 1 ? "Stelle" : "Stellen"}, in der Ansicht hervorgehoben. Das lässt sich mit keiner Elementgröße vernetzen. Korrigieren Sie das Teil im CAD und importieren Sie es erneut.`,
    fr: (places: number) =>
      `Des faces de cette pièce se touchent ou se traversent à ${places} ${places === 1 ? "endroit, mis" : "endroits, mis"} en évidence dans la vue. Aucune taille d'élément ne permet de mailler cela. Corrigez la pièce dans la CAO et réimportez-la.`,
    it: (places: number) =>
      `Alcune facce di questo pezzo si toccano o si attraversano in ${places} ${places === 1 ? "punto, evidenziato" : "punti, evidenziati"} nella vista. Nessuna dimensione degli elementi permette di generare la mesh. Correggi il pezzo nel CAD e importalo di nuovo.`,
    es: (places: number) =>
      `Algunas caras de esta pieza se tocan o se atraviesan en ${places} ${places === 1 ? "lugar, resaltado" : "lugares, resaltados"} en la vista. Ningún tamaño de elemento permite mallar eso. Corrige la pieza en el CAD y vuelve a importarla.`,
    pt: (places: number) =>
      `Algumas faces desta peça se tocam ou se atravessam em ${places} ${places === 1 ? "lugar, destacado" : "lugares, destacados"} na vista. Nenhum tamanho de elemento permite gerar a malha. Corrija a peça no CAD e importe-a novamente.`,
  },
  surfaceOverlap: {
    en: (places: number) =>
      `The surface mesh overlaps itself in ${places} ${places === 1 ? "place" : "places"}, highlighted in the view. Use smaller elements there. If that doesn't help, simplify the part there in CAD and import it again.`,
    de: (places: number) =>
      `Das Oberflächennetz überlappt sich an ${places} ${places === 1 ? "Stelle" : "Stellen"}, in der Ansicht hervorgehoben. Verwenden Sie dort kleinere Elemente. Hilft das nicht, vereinfachen Sie das Teil dort im CAD und importieren Sie es erneut.`,
    fr: (places: number) =>
      `Le maillage surfacique se chevauche à ${places} ${places === 1 ? "endroit, mis" : "endroits, mis"} en évidence dans la vue. Utilisez-y des éléments plus petits. Si cela ne suffit pas, simplifiez la pièce à cet endroit dans la CAO et réimportez-la.`,
    it: (places: number) =>
      `La mesh di superficie si sovrappone a sé stessa in ${places} ${places === 1 ? "punto, evidenziato" : "punti, evidenziati"} nella vista. Usa lì elementi più piccoli. Se non basta, semplifica lì il pezzo nel CAD e importalo di nuovo.`,
    es: (places: number) =>
      `La malla de superficie se solapa consigo misma en ${places} ${places === 1 ? "lugar, resaltado" : "lugares, resaltados"} en la vista. Usa ahí elementos más pequeños. Si no basta, simplifica ahí la pieza en el CAD y vuelve a importarla.`,
    pt: (places: number) =>
      `A malha de superfície se sobrepõe em ${places} ${places === 1 ? "lugar, destacado" : "lugares, destacados"} na vista. Use elementos menores ali. Se isso não resolver, simplifique a peça ali no CAD e importe-a novamente.`,
  },
  waiting: {
    en: "Waiting…",
    de: "Warte…",
    fr: "En attente…",
    it: "In attesa…",
    es: "Esperando…",
    pt: "Aguardando…",
  },
  noGeometryToMesh: {
    en: "Cannot mesh: this model has no geometry to mesh on. Import a STEP file to mesh it.",
    de: "Vernetzen nicht möglich: Dieses Modell hat keine Geometrie. Importieren Sie eine STEP-Datei, um sie zu vernetzen.",
    fr: "Maillage impossible : ce modèle n'a pas de géométrie à mailler. Importez un fichier STEP pour le mailler.",
    it: "Impossibile generare la mesh: questo modello non ha geometria. Importa un file STEP per generarla.",
    es: "No se puede mallar: este modelo no tiene geometría que mallar. Importa un archivo STEP para mallarlo.",
    pt: "Não é possível gerar a malha: este modelo não tem geometria. Importe um arquivo STEP para gerar a malha.",
  },
  noStepFile: {
    en: "Cannot mesh: the original STEP file is no longer available (e.g. after loading a saved analysis). Re-import the STEP file to mesh.",
    de: "Vernetzen nicht möglich: Die ursprüngliche STEP-Datei ist nicht mehr verfügbar (z. B. nach dem Laden einer gespeicherten Analyse). Importieren Sie die STEP-Datei erneut, um zu vernetzen.",
    fr: "Maillage impossible : le fichier STEP d'origine n'est plus disponible (par ex. après l'ouverture d'une analyse enregistrée). Réimportez le fichier STEP pour mailler.",
    it: "Impossibile generare la mesh: il file STEP originale non è più disponibile (ad es. dopo aver aperto un'analisi salvata). Importa di nuovo il file STEP per generarla.",
    es: "No se puede mallar: el archivo STEP original ya no está disponible (p. ej., tras abrir un análisis guardado). Vuelve a importar el archivo STEP para mallar.",
    pt: "Não é possível gerar a malha: o arquivo STEP original não está mais disponível (por exemplo, depois de abrir uma análise salva). Importe o arquivo STEP novamente para gerar a malha.",
  },
  volumeMeshFailed: {
    en: (detail: string) => `Volume meshing failed: ${detail}`,
    de: (detail: string) => `Volumenvernetzung fehlgeschlagen: ${detail}`,
    fr: (detail: string) => `Échec du maillage volumique : ${detail}`,
    it: (detail: string) =>
      `Generazione della mesh di volume non riuscita: ${detail}`,
    es: (detail: string) => `Falló el mallado de volumen: ${detail}`,
    pt: (detail: string) => `Falha na geração da malha de volume: ${detail}`,
  },
  faceSizes: {
    en: "Face sizes",
    de: "Flächengrößen",
    fr: "Tailles par face",
    it: "Dimensioni per faccia",
    es: "Tamaños por cara",
    pt: "Tamanhos por face",
  },
  pickFaces: {
    en: "Pick faces",
    de: "Flächen wählen",
    fr: "Choisir des faces",
    it: "Scegli facce",
    es: "Elegir caras",
    pt: "Escolher faces",
  },
  clickFacesToPick: {
    en: "Click faces in the view.",
    de: "Flächen in der Ansicht anklicken.",
    fr: "Cliquez sur des faces dans la vue.",
    it: "Fai clic sulle facce nella vista.",
    es: "Haz clic en caras de la vista.",
    pt: "Clique em faces na vista.",
  },
  clickBodyToPick: {
    en: "Click a body in the view.",
    de: "Einen Körper in der Ansicht anklicken.",
    fr: "Cliquez sur un corps dans la vue.",
    it: "Fai clic su un corpo nella vista.",
    es: "Haz clic en un cuerpo de la vista.",
    pt: "Clique em um corpo na vista.",
  },
  faceList: {
    en: (n: number, ids: string) => (n === 1 ? `Face ${ids}` : `Faces ${ids}`),
    de: (n: number, ids: string) =>
      n === 1 ? `Fläche ${ids}` : `Flächen ${ids}`,
    fr: (n: number, ids: string) => (n === 1 ? `Face ${ids}` : `Faces ${ids}`),
    it: (n: number, ids: string) =>
      n === 1 ? `Faccia ${ids}` : `Facce ${ids}`,
    es: (n: number, ids: string) => (n === 1 ? `Cara ${ids}` : `Caras ${ids}`),
    pt: (n: number, ids: string) => (n === 1 ? `Face ${ids}` : `Faces ${ids}`),
  },
  noFacePicked: {
    en: "No face picked: pick the faces to size first.",
    de: "Keine Fläche gewählt: Wählen Sie zuerst die Flächen.",
    fr: "Aucune face choisie : choisissez d'abord les faces.",
    it: "Nessuna faccia scelta: scegli prima le facce.",
    es: "Ninguna cara elegida: elige primero las caras.",
    pt: "Nenhuma face escolhida: escolha primeiro as faces.",
  },
  faceSizeInvalid: {
    en: (typed: string) =>
      `Face size ${typed} mm: an element size must be a positive number of mm.`,
    de: (typed: string) =>
      `Flächengröße ${typed} mm: Eine Elementgröße muss eine positive Zahl in mm sein.`,
    fr: (typed: string) =>
      `Taille de face ${typed} mm : une taille d'élément doit être un nombre positif en mm.`,
    it: (typed: string) =>
      `Dimensione della faccia ${typed} mm: una dimensione degli elementi deve essere un numero positivo in mm.`,
    es: (typed: string) =>
      `Tamaño de cara ${typed} mm: un tamaño de elemento debe ser un número positivo en mm.`,
    pt: (typed: string) =>
      `Tamanho de face ${typed} mm: um tamanho de elemento deve ser um número positivo em mm.`,
  },
  minExceedsFaceSize: {
    en: (min: number, faces: string, size: number) =>
      `Min element size (${min} mm) must not exceed the element size of ${faces} (${size} mm).`,
    de: (min: number, faces: string, size: number) =>
      `Die min. Elementgröße (${min} mm) darf die Elementgröße von ${faces} (${size} mm) nicht überschreiten.`,
    fr: (min: number, faces: string, size: number) =>
      `La taille min. d'élément (${min} mm) ne doit pas dépasser la taille d'élément de ${faces} (${size} mm).`,
    it: (min: number, faces: string, size: number) =>
      `La dimensione min degli elementi (${min} mm) non deve superare la dimensione degli elementi di ${faces} (${size} mm).`,
    es: (min: number, faces: string, size: number) =>
      `El tamaño mín. de elemento (${min} mm) no debe superar el tamaño de elemento de ${faces} (${size} mm).`,
    pt: (min: number, faces: string, size: number) =>
      `O tamanho mín. de elemento (${min} mm) não deve exceder o tamanho de elemento de ${faces} (${size} mm).`,
  },
  maxSizeInvalid: {
    en: (typed: string) =>
      `Target element size must be a positive number of mm — got "${typed}".`,
    de: (typed: string) =>
      `Die Ziel-Elementgröße muss eine positive Zahl in mm sein – eingegeben: „${typed}“.`,
    fr: (typed: string) =>
      `La taille cible d'élément doit être un nombre positif en mm — saisi : « ${typed} ».`,
    it: (typed: string) =>
      `La dimensione obiettivo degli elementi deve essere un numero positivo in mm — inserito "${typed}".`,
    es: (typed: string) =>
      `El tamaño objetivo de elemento debe ser un número positivo en mm; se introdujo "${typed}".`,
    pt: (typed: string) =>
      `O tamanho-alvo do elemento deve ser um número positivo em mm — foi digitado "${typed}".`,
  },
  minSizeInvalid: {
    en: (typed: string) =>
      `Min element size must be 0 or a positive number of mm — got "${typed}".`,
    de: (typed: string) =>
      `Die min. Elementgröße muss 0 oder eine positive Zahl in mm sein – eingegeben: „${typed}“.`,
    fr: (typed: string) =>
      `La taille min. d'élément doit être 0 ou un nombre positif en mm — saisi : « ${typed} ».`,
    it: (typed: string) =>
      `La dimensione min degli elementi deve essere 0 o un numero positivo in mm — inserito "${typed}".`,
    es: (typed: string) =>
      `El tamaño mín. de elemento debe ser 0 o un número positivo en mm; se introdujo "${typed}".`,
    pt: (typed: string) =>
      `O tamanho mín. do elemento deve ser 0 ou um número positivo em mm — foi digitado "${typed}".`,
  },
  minExceedsMax: {
    en: (min: string, max: string) =>
      `Min element size (${min} mm) must not exceed target element size (${max} mm).`,
    de: (min: string, max: string) =>
      `Die min. Elementgröße (${min} mm) darf die Ziel-Elementgröße (${max} mm) nicht überschreiten.`,
    fr: (min: string, max: string) =>
      `La taille min. d'élément (${min} mm) ne doit pas dépasser la taille cible d'élément (${max} mm).`,
    it: (min: string, max: string) =>
      `La dimensione min degli elementi (${min} mm) non deve superare la dimensione obiettivo (${max} mm).`,
    es: (min: string, max: string) =>
      `El tamaño mín. de elemento (${min} mm) no debe superar el tamaño objetivo de elemento (${max} mm).`,
    pt: (min: string, max: string) =>
      `O tamanho mín. do elemento (${min} mm) não pode passar do tamanho-alvo do elemento (${max} mm).`,
  },
  minExceedsRegionMax: {
    en: (min: number, solid: string, size: number) =>
      `Min element size (${min} mm) must not exceed the target element size of ${solid} (${size} mm).`,
    de: (min: number, solid: string, size: number) =>
      `Die min. Elementgröße (${min} mm) darf die Ziel-Elementgröße von ${solid} (${size} mm) nicht überschreiten.`,
    fr: (min: number, solid: string, size: number) =>
      `La taille min. d'élément (${min} mm) ne doit pas dépasser la taille cible d'élément de ${solid} (${size} mm).`,
    it: (min: number, solid: string, size: number) =>
      `La dimensione min degli elementi (${min} mm) non deve superare la dimensione obiettivo di ${solid} (${size} mm).`,
    es: (min: number, solid: string, size: number) =>
      `El tamaño mín. de elemento (${min} mm) no debe superar el tamaño objetivo de elemento de ${solid} (${size} mm).`,
    pt: (min: number, solid: string, size: number) =>
      `O tamanho mín. do elemento (${min} mm) não pode passar do tamanho-alvo do elemento de ${solid} (${size} mm).`,
  },
  regionSizeInvalid: {
    en: (solid: string, typed: string) =>
      `The target element size of ${solid} must be a positive number of mm — got "${typed}".`,
    de: (solid: string, typed: string) =>
      `Die Ziel-Elementgröße von ${solid} muss eine positive Zahl in mm sein – eingegeben: „${typed}“.`,
    fr: (solid: string, typed: string) =>
      `La taille cible d'élément de ${solid} doit être un nombre positif en mm — saisi : « ${typed} ».`,
    it: (solid: string, typed: string) =>
      `La dimensione obiettivo degli elementi di ${solid} deve essere un numero positivo in mm — inserito "${typed}".`,
    es: (solid: string, typed: string) =>
      `El tamaño objetivo de elemento de ${solid} debe ser un número positivo en mm; se introdujo "${typed}".`,
    pt: (solid: string, typed: string) =>
      `O tamanho-alvo do elemento de ${solid} deve ser um número positivo em mm — foi digitado "${typed}".`,
  },
  unconfirmedMaterial: {
    en: (count: number, bodies: string) =>
      count === 1
        ? `Choose the material of body ${bodies}`
        : `Choose the materials of bodies ${bodies}`,
    de: (count: number, bodies: string) =>
      count === 1
        ? `Wählen Sie den Werkstoff von Körper ${bodies}`
        : `Wählen Sie die Werkstoffe der Körper ${bodies}`,
    fr: (count: number, bodies: string) =>
      count === 1
        ? `Choisissez le matériau du corps ${bodies}`
        : `Choisissez les matériaux des corps ${bodies}`,
    it: (count: number, bodies: string) =>
      count === 1
        ? `Scegli il materiale del corpo ${bodies}`
        : `Scegli i materiali dei corpi ${bodies}`,
    es: (count: number, bodies: string) =>
      count === 1
        ? `Elige el material del cuerpo ${bodies}`
        : `Elige los materiales de los cuerpos ${bodies}`,
    pt: (count: number, bodies: string) =>
      count === 1
        ? `Escolha o material do corpo ${bodies}`
        : `Escolha os materiais dos corpos ${bodies}`,
  },
  removedInterfaceNotSolid: {
    en: (name: string, body: string) =>
      `The interface ${name} is removed, and only solids can be parted there. Set ${body} to Solid.`,
    de: (name: string, body: string) =>
      `Die Kontaktfläche ${name} ist entfernt, und dort lassen sich nur Volumenkörper trennen. Setzen Sie ${body} auf Volumen.`,
    fr: (name: string, body: string) =>
      `L'interface ${name} est supprimée, et seuls des volumes peuvent y être séparés. Passez ${body} en Volumique.`,
    it: (name: string, body: string) =>
      `L'interfaccia ${name} è rimossa, e lì si possono separare solo solidi. Imposta ${body} su Solido.`,
    es: (name: string, body: string) =>
      `La interfaz ${name} está eliminada, y ahí solo se pueden separar sólidos. Cambia ${body} a Sólido.`,
    pt: (name: string, body: string) =>
      `A interface ${name} foi removida, e ali só se podem separar sólidos. Mude ${body} para Sólido.`,
  },
  elementTypeChanged: {
    en: (bodies: string) =>
      `Re-mesh: the element type of ${bodies} changed after meshing`,
    de: (bodies: string) =>
      `Neu vernetzen: der Elementtyp von ${bodies} wurde nach dem Vernetzen geändert`,
    fr: (bodies: string) =>
      `Remailler : le type d'élément de ${bodies} a changé après le maillage`,
    it: (bodies: string) =>
      `Rigenera la mesh: il tipo di elemento di ${bodies} è cambiato dopo la mesh`,
    es: (bodies: string) =>
      `Volver a mallar: el tipo de elemento de ${bodies} cambió después de mallar`,
    pt: (bodies: string) =>
      `Gerar malha de novo: o tipo de elemento de ${bodies} mudou depois da malha`,
  },
  removedAfterMesh: {
    en: (name: string) => `Re-mesh: ${name} was removed after meshing`,
    de: (name: string) =>
      `Neu vernetzen: ${name} wurde nach dem Vernetzen entfernt`,
    fr: (name: string) =>
      `Remailler : ${name} a été supprimée après le maillage`,
    it: (name: string) =>
      `Rigenera la mesh: ${name} è stata rimossa dopo la mesh`,
    es: (name: string) =>
      `Volver a mallar: ${name} se eliminó después de mallar`,
    pt: (name: string) =>
      `Gerar malha de novo: ${name} foi removida depois da malha`,
  },
  suppressedStillMeshed: {
    en: (solids: string) => `Re-mesh: suppressed ${solids} still in the mesh`,
    de: (solids: string) =>
      `Neu vernetzen: unterdrückt, aber noch im Netz: ${solids}`,
    fr: (solids: string) =>
      `Remailler : ${solids} supprimé mais encore dans le maillage`,
    it: (solids: string) =>
      `Rigenera la mesh: ${solids} soppresso ma ancora nella mesh`,
    es: (solids: string) =>
      `Volver a mallar: ${solids} suprimido sigue en la malla`,
    pt: (solids: string) =>
      `Gerar malha de novo: ${solids} suprimido ainda está na malha`,
  },
  restoredNotMeshed: {
    en: (solids: string) => `Re-mesh: restored ${solids} not in the mesh`,
    de: (solids: string) =>
      `Neu vernetzen: wiederhergestellt, aber nicht im Netz: ${solids}`,
    fr: (solids: string) =>
      `Remailler : ${solids} rétabli mais absent du maillage`,
    it: (solids: string) =>
      `Rigenera la mesh: ${solids} ripristinato ma non nella mesh`,
    es: (solids: string) =>
      `Volver a mallar: ${solids} restaurado no está en la malla`,
    pt: (solids: string) =>
      `Gerar malha de novo: ${solids} restaurado não está na malha`,
  },
  newBodies: {
    en: (count: number, bodies: string) =>
      count === 1
        ? `Meshing split the part: body ${bodies} is new — choose its material.`
        : `Meshing split the part: bodies ${bodies} are new — choose their materials.`,
    de: (count: number, bodies: string) =>
      count === 1
        ? `Die Vernetzung hat das Teil geteilt: Körper ${bodies} ist neu – wählen Sie seinen Werkstoff.`
        : `Die Vernetzung hat das Teil geteilt: Die Körper ${bodies} sind neu – wählen Sie ihre Werkstoffe.`,
    fr: (count: number, bodies: string) =>
      count === 1
        ? `Le maillage a divisé la pièce : le corps ${bodies} est nouveau — choisissez son matériau.`
        : `Le maillage a divisé la pièce : les corps ${bodies} sont nouveaux — choisissez leurs matériaux.`,
    it: (count: number, bodies: string) =>
      count === 1
        ? `La mesh ha diviso il pezzo: il corpo ${bodies} è nuovo — scegli il suo materiale.`
        : `La mesh ha diviso il pezzo: i corpi ${bodies} sono nuovi — scegli i loro materiali.`,
    es: (count: number, bodies: string) =>
      count === 1
        ? `El mallado dividió la pieza: el cuerpo ${bodies} es nuevo; elige su material.`
        : `El mallado dividió la pieza: los cuerpos ${bodies} son nuevos; elige sus materiales.`,
    pt: (count: number, bodies: string) =>
      count === 1
        ? `A geração da malha dividiu a peça: o corpo ${bodies} é novo — escolha o material dele.`
        : `A geração da malha dividiu a peça: os corpos ${bodies} são novos — escolha os materiais deles.`,
  },
  allSuppressed: {
    en: (bodies: string) =>
      `Every body of the mesh is suppressed (bodies ${bodies}) — nothing is left to analyse. Unsuppress at least one body.`,
    de: (bodies: string) =>
      `Alle Körper des Netzes sind unterdrückt (Körper ${bodies}) – es bleibt nichts zu berechnen. Heben Sie die Unterdrückung mindestens eines Körpers auf.`,
    fr: (bodies: string) =>
      `Tous les corps du maillage sont supprimés (corps ${bodies}) — il ne reste rien à calculer. Rétablissez au moins un corps.`,
    it: (bodies: string) =>
      `Tutti i corpi della mesh sono soppressi (corpi ${bodies}) — non resta nulla da analizzare. Ripristina almeno un corpo.`,
    es: (bodies: string) =>
      `Todos los cuerpos de la malla están suprimidos (cuerpos ${bodies}): no queda nada que analizar. Deja de suprimir al menos un cuerpo.`,
    pt: (bodies: string) =>
      `Todos os corpos da malha estão suprimidos (corpos ${bodies}) — não sobra nada para analisar. Deixe de suprimir pelo menos um corpo.`,
  },
  notOnShellRim: {
    en: (face: number) => `CAD face ${face} is not on the new mesh's shell rim`,
    de: (face: number) =>
      `CAD-Fläche ${face} liegt nicht auf dem Schalenrand des neuen Netzes`,
    fr: (face: number) =>
      `la face CAO ${face} n'est pas sur le bord de coque du nouveau maillage`,
    it: (face: number) =>
      `la faccia CAD ${face} non è sul bordo guscio della nuova mesh`,
    es: (face: number) =>
      `la cara CAD ${face} no está en el borde de lámina de la nueva malla`,
    pt: (face: number) =>
      `a face CAD ${face} não está na borda de casca da nova malha`,
  },
  notOnSurface: {
    en: (face: number) => `CAD face ${face} is not on the new mesh's surface`,
    de: (face: number) =>
      `CAD-Fläche ${face} liegt nicht auf der Oberfläche des neuen Netzes`,
    fr: (face: number) =>
      `la face CAO ${face} n'est pas sur la surface du nouveau maillage`,
    it: (face: number) =>
      `la faccia CAD ${face} non è sulla superficie della nuova mesh`,
    es: (face: number) =>
      `la cara CAD ${face} no está en la superficie de la nueva malla`,
    pt: (face: number) =>
      `a face CAD ${face} não está na superfície da nova malha`,
  },
  changedByEdit: {
    en: (face: number) => `the split changed CAD face ${face}`,
    de: (face: number) => `das Teilen hat CAD-Fläche ${face} verändert`,
    fr: (face: number) => `la découpe a modifié la face CAO ${face}`,
    it: (face: number) => `la divisione ha modificato la faccia CAD ${face}`,
    es: (face: number) => `la división cambió la cara CAD ${face}`,
    pt: (face: number) => `a divisão alterou a face CAD ${face}`,
  },
  interfaceSideAfterEdit: {
    en: (face: number) =>
      `one side of CAD face ${face}, which the split bonded again`,
    de: (face: number) =>
      `eine Seite von CAD-Fläche ${face}, die das Teilen wieder verbunden hat`,
    fr: (face: number) =>
      `un côté de la face CAO ${face}, que la découpe a de nouveau liée`,
    it: (face: number) =>
      `un lato della faccia CAD ${face}, che la divisione ha di nuovo unito`,
    es: (face: number) =>
      `un lado de la cara CAD ${face}, que la división volvió a unir`,
    pt: (face: number) =>
      `um lado da face CAD ${face}, que a divisão voltou a unir`,
  },
  edgePick: {
    en: "an edge pick",
    de: "eine Kantenauswahl",
    fr: "une sélection d'arête",
    it: "una selezione di spigolo",
    es: "una selección de arista",
    pt: "uma seleção de aresta",
  },
  nodePick: {
    en: "a node pick",
    de: "eine Knotenauswahl",
    fr: "une sélection de nœud",
    it: "una selezione di nodo",
    es: "una selección de nodo",
    pt: "uma seleção de nó",
  },
  notWholeFace: {
    en: "not a whole CAD face",
    de: "keine ganze CAD-Fläche",
    fr: "pas une face CAO entière",
    it: "non un'intera faccia CAD",
    es: "no es una cara CAD completa",
    pt: "não é uma face CAD inteira",
  },
  droppedEntry: {
    en: (owner: string, entry: string, reason: string) =>
      `${owner} ${entry} (${reason})`,
    de: (owner: string, entry: string, reason: string) =>
      `${owner} ${entry} (${reason})`,
    fr: (owner: string, entry: string, reason: string) =>
      `${owner} ${entry} (${reason})`,
    it: (owner: string, entry: string, reason: string) =>
      `${owner} ${entry} (${reason})`,
    es: (owner: string, entry: string, reason: string) =>
      `${owner} ${entry} (${reason})`,
    pt: (owner: string, entry: string, reason: string) =>
      `${owner} ${entry} (${reason})`,
  },
  droppedReferencePoint: {
    en: (owner: string, entry: string, coupling: string) =>
      `${owner} ${entry} (the reference point of ${coupling}, which was cleared)`,
    de: (owner: string, entry: string, coupling: string) =>
      `${owner} ${entry} (der Referenzpunkt von ${coupling}, der gelöscht wurde)`,
    fr: (owner: string, entry: string, coupling: string) =>
      `${owner} ${entry} (le point de référence de ${coupling}, qui a été effacé)`,
    it: (owner: string, entry: string, coupling: string) =>
      `${owner} ${entry} (il punto di riferimento di ${coupling}, che è stato cancellato)`,
    es: (owner: string, entry: string, coupling: string) =>
      `${owner} ${entry} (el punto de referencia de ${coupling}, que se borró)`,
    pt: (owner: string, entry: string, coupling: string) =>
      `${owner} ${entry} (o ponto de referência de ${coupling}, que foi apagado)`,
  },
  nothingToGrip: {
    en: (coupling: string) => `${coupling} — nothing left to grip`,
    de: (coupling: string) => `${coupling} – nichts mehr zum Anbinden`,
    fr: (coupling: string) => `${coupling} — plus rien à saisir`,
    it: (coupling: string) => `${coupling} — non resta nulla da collegare`,
    es: (coupling: string) => `${coupling}: no queda nada que sujetar`,
    pt: (coupling: string) => `${coupling} — não sobrou nada para prender`,
  },
  nothingToApplyTo: {
    en: (group: string) => `${group} — nothing left to apply it to`,
    de: (group: string) => `${group} – nichts mehr, worauf sie wirken kann`,
    fr: (group: string) => `${group} — plus rien sur quoi l'appliquer`,
    it: (group: string) => `${group} — non resta nulla a cui applicarlo`,
    es: (group: string) => `${group}: no queda nada a lo que aplicarlo`,
    pt: (group: string) => `${group} — não sobrou nada onde aplicá-lo`,
  },
  tieSideA: {
    en: (tie: string) => `${tie} side A`,
    de: (tie: string) => `${tie} Seite A`,
    fr: (tie: string) => `${tie} côté A`,
    it: (tie: string) => `${tie} lato A`,
    es: (tie: string) => `${tie} lado A`,
    pt: (tie: string) => `${tie} lado A`,
  },
  tieSideB: {
    en: (tie: string) => `${tie} side B`,
    de: (tie: string) => `${tie} Seite B`,
    fr: (tie: string) => `${tie} côté B`,
    it: (tie: string) => `${tie} lato B`,
    es: (tie: string) => `${tie} lado B`,
    pt: (tie: string) => `${tie} lado B`,
  },
  nothingToTouch: {
    en: (contact: string) => `${contact} — a side has no face left to touch`,
    de: (contact: string) =>
      `${contact} — einer Seite bleibt keine Fläche zum Berühren`,
    fr: (contact: string) => `${contact} — un côté n'a plus de face à toucher`,
    it: (contact: string) => `${contact} — un lato non ha più facce da toccare`,
    es: (contact: string) =>
      `${contact} — a un lado no le queda cara que tocar`,
    pt: (contact: string) =>
      `${contact} — um lado não tem mais face para tocar`,
  },
  nothingToTie: {
    en: (tie: string) => `${tie} — a side has nothing left to tie`,
    de: (tie: string) => `${tie} – eine Seite hat nichts mehr zu verbinden`,
    fr: (tie: string) => `${tie} — un côté n'a plus rien à lier`,
    it: (tie: string) => `${tie} — a un lato non resta nulla da collegare`,
    es: (tie: string) => `${tie}: a un lado no le queda nada que unir`,
    pt: (tie: string) => `${tie} — um lado não tem mais nada para ligar`,
  },
  keptGroups: {
    en: (groups: number) =>
      `${groups} support/load/tie group${groups === 1 ? "" : "s"}`,
    de: (groups: number) =>
      groups === 1
        ? "1 Lagerungs-/Last-/Verbindungsgruppe"
        : `${groups} Lagerungs-/Last-/Verbindungsgruppen`,
    fr: (groups: number) =>
      groups === 1
        ? "1 groupe d'appuis/charges/liaisons"
        : `${groups} groupes d'appuis/charges/liaisons`,
    it: (groups: number) =>
      groups === 1
        ? "1 gruppo di vincoli/carichi/tie"
        : `${groups} gruppi di vincoli/carichi/tie`,
    es: (groups: number) =>
      groups === 1
        ? "1 grupo de apoyo/carga/unión"
        : `${groups} grupos de apoyo/carga/unión`,
    pt: (groups: number) =>
      groups === 1
        ? "1 grupo de apoio/carga/ligação"
        : `${groups} grupos de apoio/carga/ligação`,
  },
  keptCouplings: {
    en: (couplings: number) =>
      `${couplings} coupling${couplings === 1 ? "" : "s"}`,
    de: (couplings: number) =>
      couplings === 1 ? "1 Kopplung" : `${couplings} Kopplungen`,
    fr: (couplings: number) =>
      couplings === 1 ? "1 couplage" : `${couplings} couplages`,
    it: (couplings: number) =>
      couplings === 1 ? "1 accoppiamento" : `${couplings} accoppiamenti`,
    es: (couplings: number) =>
      couplings === 1 ? "1 acoplamiento" : `${couplings} acoplamientos`,
    pt: (couplings: number) =>
      couplings === 1 ? "1 acoplamento" : `${couplings} acoplamentos`,
  },
  keptOnFaces: {
    en: (groups: string) => `Kept ${groups} on their CAD faces.`,
    de: (groups: string) => `${groups} auf ihren CAD-Flächen beibehalten.`,
    fr: (groups: string) => `${groups} conservé(s) sur leurs faces CAO.`,
    it: (groups: string) => `Mantenuti ${groups} sulle loro facce CAD.`,
    es: (groups: string) => `Se mantuvieron ${groups} en sus caras CAD.`,
    pt: (groups: string) => `Mantidos ${groups} nas suas faces CAD.`,
  },
  keptAndKept: {
    en: (groups: string, couplings: string) => `${groups} and ${couplings}`,
    de: (groups: string, couplings: string) => `${groups} und ${couplings}`,
    fr: (groups: string, couplings: string) => `${groups} et ${couplings}`,
    it: (groups: string, couplings: string) => `${groups} e ${couplings}`,
    es: (groups: string, couplings: string) => `${groups} y ${couplings}`,
    pt: (groups: string, couplings: string) => `${groups} e ${couplings}`,
  },
  noGroupKept: {
    en: "No group could be kept on the new mesh.",
    de: "Keine Gruppe konnte auf das neue Netz übernommen werden.",
    fr: "Aucun groupe n'a pu être conservé sur le nouveau maillage.",
    it: "Nessun gruppo ha potuto essere mantenuto sulla nuova mesh.",
    es: "No se pudo mantener ningún grupo en la nueva malla.",
    pt: "Nenhum grupo pôde ser mantido na nova malha.",
  },
  pickAgain: {
    en: (kept: string, dropped: string) =>
      `${kept} Cleared — pick again: ${dropped}.`,
    de: (kept: string, dropped: string) =>
      `${kept} Gelöscht – neu auswählen: ${dropped}.`,
    fr: (kept: string, dropped: string) =>
      `${kept} Effacés — à resélectionner : ${dropped}.`,
    it: (kept: string, dropped: string) =>
      `${kept} Cancellati — seleziona di nuovo: ${dropped}.`,
    es: (kept: string, dropped: string) =>
      `${kept} Borrados; vuelve a seleccionar: ${dropped}.`,
    pt: (kept: string, dropped: string) =>
      `${kept} Apagados — selecione de novo: ${dropped}.`,
  },
  meanEdge: {
    en: "Mean edge",
    de: "Mittl. Kante",
    fr: "Arête moyenne",
    it: "Lato medio",
    es: "Arista media",
    pt: "Aresta média",
  },
  meanEdgeTip: {
    en: "Mean length of the element edges in this body's mesh. On thin walls it is far below the target size.",
    de: "Mittlere Länge der Elementkanten im Netz dieses Körpers. An dünnen Wänden liegt sie weit unter der Zielgröße.",
    fr: "Longueur moyenne des arêtes des éléments du maillage de ce corps. Sur les parois minces, elle est bien inférieure à la taille cible.",
    it: "Lunghezza media dei lati degli elementi nella mesh di questo corpo. Sulle pareti sottili è molto inferiore alla dimensione obiettivo.",
    es: "Longitud media de las aristas de los elementos en la malla de este cuerpo. En paredes delgadas queda muy por debajo del tamaño objetivo.",
    pt: "Comprimento médio das arestas dos elementos na malha deste corpo. Em paredes finas fica bem abaixo do tamanho-alvo.",
  },
  volume: {
    en: "Volume",
    de: "Volumen",
    fr: "Volume",
    it: "Volume",
    es: "Volumen",
    pt: "Volume",
  },
  mass: {
    en: "Mass",
    de: "Masse",
    fr: "Masse",
    it: "Massa",
    es: "Masa",
    pt: "Massa",
  },
  noDensity: {
    en: "No density",
    de: "Keine Dichte",
    fr: "Pas de masse volumique",
    it: "Nessuna densità",
    es: "Sin densidad",
    pt: "Sem densidade",
  },
  noDensityTip: {
    en: "This body's material has no density. Set one in Materials to see the mass.",
    de: "Der Werkstoff dieses Körpers hat keine Dichte. Legen Sie unter Werkstoffe eine fest, um die Masse zu sehen.",
    fr: "Le matériau de ce corps n'a pas de masse volumique. Définissez-en une dans Matériaux pour voir la masse.",
    it: "Il materiale di questo corpo non ha densità. Impostala in Materiali per vedere la massa.",
    es: "El material de este cuerpo no tiene densidad. Defina una en Materiales para ver la masa.",
    pt: "O material deste corpo não tem densidade. Defina uma em Materiais para ver a massa.",
  },
  statisticsUnreadable: {
    en: (reason: string) => `Body statistics unavailable: ${reason}`,
    de: (reason: string) => `Körperwerte nicht verfügbar: ${reason}`,
    fr: (reason: string) => `Valeurs par corps indisponibles : ${reason}`,
    it: (reason: string) => `Valori per corpo non disponibili: ${reason}`,
    es: (reason: string) => `Valores por cuerpo no disponibles: ${reason}`,
    pt: (reason: string) => `Valores por corpo indisponíveis: ${reason}`,
  },
  statisticsUnknownNode: {
    en: (element: number, node: number) =>
      `element ${element} references node ${node}, which the mesh does not have`,
    de: (element: number, node: number) =>
      `Element ${element} verweist auf Knoten ${node}, den das Netz nicht hat`,
    fr: (element: number, node: number) =>
      `l'élément ${element} référence le nœud ${node}, absent du maillage`,
    it: (element: number, node: number) =>
      `l'elemento ${element} fa riferimento al nodo ${node}, che la mesh non ha`,
    es: (element: number, node: number) =>
      `el elemento ${element} hace referencia al nodo ${node}, que la malla no tiene`,
    pt: (element: number, node: number) =>
      `o elemento ${element} referencia o nó ${node}, que a malha não tem`,
  },
  statisticsUnknownProperty: {
    en: (element: number, property: number) =>
      `element ${element} belongs to body ${property}, which the model does not have`,
    de: (element: number, property: number) =>
      `Element ${element} gehört zu Körper ${property}, den das Modell nicht hat`,
    fr: (element: number, property: number) =>
      `l'élément ${element} appartient au corps ${property}, absent du modèle`,
    it: (element: number, property: number) =>
      `l'elemento ${element} appartiene al corpo ${property}, che il modello non ha`,
    es: (element: number, property: number) =>
      `el elemento ${element} pertenece al cuerpo ${property}, que el modelo no tiene`,
    pt: (element: number, property: number) =>
      `o elemento ${element} pertence ao corpo ${property}, que o modelo não tem`,
  },
  settings: {
    en: "Settings",
    de: "Einstellungen",
    fr: "Paramètres",
    it: "Impostazioni",
    es: "Ajustes",
    pt: "Configurações",
  },
  elementsEstimate: {
    en: (estimate: string) => `≈${estimate} elements`,
    de: (estimate: string) => `≈${estimate} Elemente`,
    fr: (estimate: string) => `≈${estimate} éléments`,
    it: (estimate: string) => `≈${estimate} elementi`,
    es: (estimate: string) => `≈${estimate} elementos`,
    pt: (estimate: string) => `≈${estimate} elementos`,
  },
  largeMesh: {
    en: (elements: string) =>
      `About ${elements} elements may exceed the browser's memory.`,
    de: (elements: string) =>
      `Etwa ${elements} Elemente können den Speicher des Browsers übersteigen.`,
    fr: (elements: string) =>
      `Environ ${elements} éléments risquent de dépasser la mémoire du navigateur.`,
    it: (elements: string) =>
      `Circa ${elements} elementi possono superare la memoria del browser.`,
    es: (elements: string) =>
      `Unos ${elements} elementos pueden superar la memoria del navegador.`,
    pt: (elements: string) =>
      `Cerca de ${elements} elementos podem exceder a memória do navegador.`,
  },
  meshAnyway: {
    en: "Mesh anyway",
    de: "Trotzdem vernetzen",
    fr: "Mailler quand même",
    it: "Genera comunque",
    es: "Mallar de todos modos",
    pt: "Gerar mesmo assim",
  },
  maxSizeLabel: {
    en: "Target size",
    de: "Zielgröße",
    fr: "Taille cible",
    it: "Dim. obiettivo",
    es: "Tamaño objetivo",
    pt: "Tamanho-alvo",
  },
  minSizeLabel: {
    en: "Min size",
    de: "Min. Größe",
    fr: "Taille min.",
    it: "Dim. min",
    es: "Tamaño mín.",
    pt: "Tamanho mín.",
  },
  orderLinear: {
    en: "Linear",
    de: "Linear",
    fr: "Linéaire",
    it: "Lineare",
    es: "Lineal",
    pt: "Linear",
  },
  orderQuadratic: {
    en: "Quadratic",
    de: "Quadratisch",
    fr: "Quadratique",
    it: "Quadratico",
    es: "Cuadrático",
    pt: "Quadrático",
  },
  refinements: {
    en: "Refinements",
    de: "Verfeinerungen",
    fr: "Raffinements",
    it: "Raffinamenti",
    es: "Refinamientos",
    pt: "Refinamentos",
  },
  addRefinement: {
    en: "Add refinement",
    de: "Verfeinerung hinzufügen",
    fr: "Ajouter un raffinement",
    it: "Aggiungi raffinamento",
    es: "Añadir refinamiento",
    pt: "Adicionar refinamento",
  },
  faceCount: {
    en: (n: number) => (n === 1 ? "1 face" : `${n} faces`),
    de: (n: number) => (n === 1 ? "1 Fläche" : `${n} Flächen`),
    fr: (n: number) => (n === 1 ? "1 face" : `${n} faces`),
    it: (n: number) => (n === 1 ? "1 faccia" : `${n} facce`),
    es: (n: number) => (n === 1 ? "1 cara" : `${n} caras`),
    pt: (n: number) => (n === 1 ? "1 face" : `${n} faces`),
  },
  sizeMm: {
    en: (size: string) => `${size} mm`,
    de: (size: string) => `${size} mm`,
    fr: (size: string) => `${size} mm`,
    it: (size: string) => `${size} mm`,
    es: (size: string) => `${size} mm`,
    pt: (size: string) => `${size} mm`,
  },
  bodies: {
    en: "Bodies",
    de: "Körper",
    fr: "Corps",
    it: "Corpi",
    es: "Cuerpos",
    pt: "Corpos",
  },
  body: {
    en: "Body",
    de: "Körper",
    fr: "Corps",
    it: "Corpo",
    es: "Cuerpo",
    pt: "Corpo",
  },
  refineWhat: {
    en: "What to refine",
    de: "Was verfeinert wird",
    fr: "Ce qui est raffiné",
    it: "Cosa raffinare",
    es: "Qué refinar",
    pt: "O que refinar",
  },
  refineFaces: {
    en: "Faces",
    de: "Flächen",
    fr: "Faces",
    it: "Facce",
    es: "Caras",
    pt: "Faces",
  },
  refineBody: {
    en: "Body",
    de: "Körper",
    fr: "Corps",
    it: "Corpo",
    es: "Cuerpo",
    pt: "Corpo",
  },
  refinementSize: {
    en: "Element size",
    de: "Elementgröße",
    fr: "Taille d'élément",
    it: "Dimensione elementi",
    es: "Tamaño de elemento",
    pt: "Tamanho do elemento",
  },
  deleteRefinement: {
    en: "Delete refinement",
    de: "Verfeinerung löschen",
    fr: "Supprimer le raffinement",
    it: "Elimina raffinamento",
    es: "Eliminar refinamiento",
    pt: "Excluir refinamento",
  },
  noRefinement: {
    en: (key: number) => `There is no refinement on face ${key}`,
    de: (key: number) => `Auf Fläche ${key} gibt es keine Verfeinerung`,
    fr: (key: number) => `Il n'y a pas de raffinement sur la face ${key}`,
    it: (key: number) => `Non c'è alcun raffinamento sulla faccia ${key}`,
    es: (key: number) => `No hay ningún refinamiento en la cara ${key}`,
    pt: (key: number) => `Não há refinamento na face ${key}`,
  },
  statisticsNodeCount: {
    en: (element: number, type: string, count: number, corners: number) =>
      `${type} element ${element} has ${count} nodes; the mesh stores its ${corners} corners`,
    de: (element: number, type: string, count: number, corners: number) =>
      `${type}-Element ${element} hat ${count} Knoten; das Netz speichert seine ${corners} Ecken`,
    fr: (element: number, type: string, count: number, corners: number) =>
      `l'élément ${type} ${element} a ${count} nœuds ; le maillage stocke ses ${corners} sommets`,
    it: (element: number, type: string, count: number, corners: number) =>
      `l'elemento ${type} ${element} ha ${count} nodi; la mesh memorizza i suoi ${corners} vertici`,
    es: (element: number, type: string, count: number, corners: number) =>
      `el elemento ${type} ${element} tiene ${count} nodos; la malla guarda sus ${corners} vértices`,
    pt: (element: number, type: string, count: number, corners: number) =>
      `o elemento ${type} ${element} tem ${count} nós; a malha guarda seus ${corners} vértices`,
  },
  statisticsNoThickness: {
    en: (element: number) =>
      `shell element ${element} has no thickness, so its volume is unknown`,
    de: (element: number) =>
      `Schalenelement ${element} hat keine Dicke, sein Volumen ist daher unbekannt`,
    fr: (element: number) =>
      `l'élément coque ${element} n'a pas d'épaisseur, son volume est donc inconnu`,
    it: (element: number) =>
      `l'elemento guscio ${element} non ha spessore, quindi il suo volume è ignoto`,
    es: (element: number) =>
      `el elemento lámina ${element} no tiene espesor, así que su volumen es desconocido`,
    pt: (element: number) =>
      `o elemento de casca ${element} não tem espessura, então seu volume é desconhecido`,
  },
});
