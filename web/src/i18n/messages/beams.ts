// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// Beam bodies (KOF-552): the Beam element type in the Geometry panel, why a
// region cannot be one, and how the mesh and the pick treat it.
export const beamMessages = defineMessages({
  beam: {
    en: "Beam",
    de: "Balken",
    fr: "Poutre",
    it: "Trave",
    es: "Viga",
    pt: "Viga",
  },
  checking: {
    en: "Checking that the region is a straight extrusion…",
    de: "Prüfe, ob der Bereich ein gerades Extrusionsprofil ist…",
    fr: "Vérification que la région est une extrusion droite…",
    it: "Verifica che la regione sia un'estrusione rettilinea…",
    es: "Comprobando que la región es una extrusión recta…",
    pt: "Verificando se a região é uma extrusão reta…",
  },
  // The engine's reasons (engine/cpp/beam_region.h), by code; `faces` are
  // the two end faces it found, `face` the one that breaks the prism.
  noEndFaces: {
    en: "This region cannot be a beam: it has no two flat end faces facing away from each other.",
    de: "Dieser Bereich kann kein Balken sein: Er hat keine zwei ebenen Endflächen, die voneinander wegzeigen.",
    fr: "Cette région ne peut pas être une poutre : elle n'a pas deux faces d'extrémité planes orientées en sens opposés.",
    it: "Questa regione non può essere una trave: non ha due facce terminali piane rivolte in direzioni opposte.",
    es: "Esta región no puede ser una viga: no tiene dos caras extremas planas orientadas en sentidos opuestos.",
    pt: "Esta região não pode ser uma viga: não tem duas faces de extremidade planas voltadas para lados opostos.",
  },
  endsNotParallel: {
    en: (faces: string) =>
      `This region cannot be a beam: its end faces ${faces} are not parallel.`,
    de: (faces: string) =>
      `Dieser Bereich kann kein Balken sein: Seine Endflächen ${faces} sind nicht parallel.`,
    fr: (faces: string) =>
      `Cette région ne peut pas être une poutre : ses faces d'extrémité ${faces} ne sont pas parallèles.`,
    it: (faces: string) =>
      `Questa regione non può essere una trave: le sue facce terminali ${faces} non sono parallele.`,
    es: (faces: string) =>
      `Esta región no puede ser una viga: sus caras extremas ${faces} no son paralelas.`,
    pt: (faces: string) =>
      `Esta região não pode ser uma viga: suas faces de extremidade ${faces} não são paralelas.`,
  },
  sectionChanges: {
    en: (faces: string) =>
      `This region cannot be a beam: its section changes between the end faces ${faces}.`,
    de: (faces: string) =>
      `Dieser Bereich kann kein Balken sein: Sein Querschnitt ändert sich zwischen den Endflächen ${faces}.`,
    fr: (faces: string) =>
      `Cette région ne peut pas être une poutre : sa section varie entre les faces d'extrémité ${faces}.`,
    it: (faces: string) =>
      `Questa regione non può essere una trave: la sua sezione cambia tra le facce terminali ${faces}.`,
    es: (faces: string) =>
      `Esta región no puede ser una viga: su sección cambia entre las caras extremas ${faces}.`,
    pt: (faces: string) =>
      `Esta região não pode ser uma viga: sua seção muda entre as faces de extremidade ${faces}.`,
  },
  sideCurved: {
    en: (face: string) =>
      `This region cannot be a beam: its side face ${face} is curved along the length.`,
    de: (face: string) =>
      `Dieser Bereich kann kein Balken sein: Seine Seitenfläche ${face} ist in Längsrichtung gekrümmt.`,
    fr: (face: string) =>
      `Cette région ne peut pas être une poutre : sa face latérale ${face} est courbée dans le sens de la longueur.`,
    it: (face: string) =>
      `Questa regione non può essere una trave: la sua faccia laterale ${face} è curva nel senso della lunghezza.`,
    es: (face: string) =>
      `Esta región no puede ser una viga: su cara lateral ${face} es curva a lo largo.`,
    pt: (face: string) =>
      `Esta região não pode ser uma viga: sua face lateral ${face} é curva ao longo do comprimento.`,
  },
  endSplit: {
    en: (face: string) =>
      `This region cannot be a beam: an end is split into several faces (face ${face}). Join them, or split the region elsewhere.`,
    de: (face: string) =>
      `Dieser Bereich kann kein Balken sein: Ein Ende ist in mehrere Flächen geteilt (Fläche ${face}). Vereinigen Sie sie oder teilen Sie den Bereich an anderer Stelle.`,
    fr: (face: string) =>
      `Cette région ne peut pas être une poutre : une extrémité est divisée en plusieurs faces (face ${face}). Réunissez-les, ou coupez la région ailleurs.`,
    it: (face: string) =>
      `Questa regione non può essere una trave: un'estremità è divisa in più facce (faccia ${face}). Uniscile, oppure dividi la regione altrove.`,
    es: (face: string) =>
      `Esta región no puede ser una viga: un extremo está dividido en varias caras (cara ${face}). Únelas, o divide la región en otro lugar.`,
    pt: (face: string) =>
      `Esta região não pode ser uma viga: uma extremidade está dividida em várias faces (face ${face}). Junte-as, ou divida a região em outro lugar.`,
  },
  notSlender: {
    en: "This region cannot be a beam: it is shorter along its axis than across its section.",
    de: "Dieser Bereich kann kein Balken sein: Er ist entlang seiner Achse kürzer als quer über seinen Querschnitt.",
    fr: "Cette région ne peut pas être une poutre : elle est plus courte le long de son axe qu'en travers de sa section.",
    it: "Questa regione non può essere una trave: è più corta lungo il suo asse che attraverso la sua sezione.",
    es: "Esta región no puede ser una viga: es más corta a lo largo de su eje que a través de su sección.",
    pt: "Esta região não pode ser uma viga: é mais curta ao longo do eixo do que através da seção.",
  },
  sharedSide: {
    en: (faces: string) =>
      `This region cannot be a beam: it touches another region at face ${faces}, which is not an end face. A beam joins other regions at its end faces only.`,
    de: (faces: string) =>
      `Dieser Bereich kann kein Balken sein: Er berührt einen anderen Bereich an Fläche ${faces}, die keine Endfläche ist. Ein Balken schließt nur an seinen Endflächen an andere Bereiche an.`,
    fr: (faces: string) =>
      `Cette région ne peut pas être une poutre : elle touche une autre région par la face ${faces}, qui n'est pas une face d'extrémité. Une poutre ne se relie aux autres régions que par ses faces d'extrémité.`,
    it: (faces: string) =>
      `Questa regione non può essere una trave: tocca un'altra regione nella faccia ${faces}, che non è una faccia terminale. Una trave si collega ad altre regioni solo nelle facce terminali.`,
    es: (faces: string) =>
      `Esta región no puede ser una viga: toca otra región en la cara ${faces}, que no es una cara extrema. Una viga solo se une a otras regiones por sus caras extremas.`,
    pt: (faces: string) =>
      `Esta região não pode ser uma viga: toca outra região na face ${faces}, que não é uma face de extremidade. Uma viga só se liga a outras regiões pelas faces de extremidade.`,
  },
  notABeam: {
    en: (body: number, reason: string) =>
      `Body ${body} is set to Beam, but ${reason}`,
    de: (body: number, reason: string) =>
      `Körper ${body} ist als Balken eingestellt, aber: ${reason}`,
    fr: (body: number, reason: string) =>
      `Le corps ${body} est réglé sur Poutre, mais : ${reason}`,
    it: (body: number, reason: string) =>
      `Il corpo ${body} è impostato come Trave, ma: ${reason}`,
    es: (body: number, reason: string) =>
      `El cuerpo ${body} está configurado como Viga, pero: ${reason}`,
    pt: (body: number, reason: string) =>
      `O corpo ${body} está definido como Viga, mas: ${reason}`,
  },
  beamsMeet: {
    en: (first: number, second: number, face: number) =>
      `Beam bodies ${first} and ${second} meet at face ${face}. A beam joins a solid region only: make the region between them solid.`,
    de: (first: number, second: number, face: number) =>
      `Die Balkenkörper ${first} und ${second} treffen sich an Fläche ${face}. Ein Balken schließt nur an einen Volumenbereich an: Machen Sie den Bereich dazwischen zu einem Volumen.`,
    fr: (first: number, second: number, face: number) =>
      `Les corps poutre ${first} et ${second} se rejoignent à la face ${face}. Une poutre ne se relie qu'à une région volumique : rendez volumique la région entre elles.`,
    it: (first: number, second: number, face: number) =>
      `I corpi trave ${first} e ${second} si incontrano nella faccia ${face}. Una trave si collega solo a una regione solida: rendi solida la regione tra di esse.`,
    es: (first: number, second: number, face: number) =>
      `Los cuerpos viga ${first} y ${second} se encuentran en la cara ${face}. Una viga solo se une a una región sólida: haz sólida la región entre ellas.`,
    pt: (first: number, second: number, face: number) =>
      `Os corpos de viga ${first} e ${second} se encontram na face ${face}. Uma viga só se liga a uma região sólida: torne sólida a região entre elas.`,
  },
  shortBeam: {
    en: (slenderness: string) =>
      `This beam is only ${slenderness} times as long as its section is deep. Beam theory may not apply below about 5.`,
    de: (slenderness: string) =>
      `Dieser Balken ist nur ${slenderness}-mal so lang wie sein Querschnitt hoch ist. Unter etwa 5 gilt die Balkentheorie womöglich nicht.`,
    fr: (slenderness: string) =>
      `Cette poutre n'est que ${slenderness} fois plus longue que sa section n'est haute. La théorie des poutres peut ne pas s'appliquer en dessous d'environ 5.`,
    it: (slenderness: string) =>
      `Questa trave è lunga solo ${slenderness} volte l'altezza della sua sezione. Sotto circa 5 la teoria delle travi potrebbe non valere.`,
    es: (slenderness: string) =>
      `Esta viga solo es ${slenderness} veces más larga que el canto de su sección. Por debajo de aproximadamente 5, la teoría de vigas puede no aplicarse.`,
    pt: (slenderness: string) =>
      `Esta viga é apenas ${slenderness} vezes mais longa do que a altura da sua seção. Abaixo de cerca de 5, a teoria de vigas pode não se aplicar.`,
  },
  beamAxis: {
    en: (length: string, depth: string) =>
      `Beam on its centroidal axis: ${length} mm long, section ${depth} mm across.`,
    de: (length: string, depth: string) =>
      `Balken auf seiner Schwerachse: ${length} mm lang, Querschnitt ${depth} mm breit.`,
    fr: (length: string, depth: string) =>
      `Poutre sur son axe neutre : ${length} mm de long, section de ${depth} mm.`,
    it: (length: string, depth: string) =>
      `Trave sul suo asse baricentrico: lunga ${length} mm, sezione di ${depth} mm.`,
    es: (length: string, depth: string) =>
      `Viga en su eje centroidal: ${length} mm de largo, sección de ${depth} mm.`,
    pt: (length: string, depth: string) =>
      `Viga no seu eixo centroidal: ${length} mm de comprimento, seção de ${depth} mm.`,
  },
  beamElements: {
    en: (count: string) => `${count} beam elements`,
    de: (count: string) => `${count} Balkenelemente`,
    fr: (count: string) => `${count} éléments poutre`,
    it: (count: string) => `${count} elementi trave`,
    es: (count: string) => `${count} elementos viga`,
    pt: (count: string) => `${count} elementos de viga`,
  },
  sectionProperties: {
    en: (area: string, iy: string, iz: string, j: string) =>
      `A ${area} mm², Iy ${iy} mm⁴, Iz ${iz} mm⁴, J ${j} mm⁴`,
    de: (area: string, iy: string, iz: string, j: string) =>
      `A ${area} mm², Iy ${iy} mm⁴, Iz ${iz} mm⁴, J ${j} mm⁴`,
    fr: (area: string, iy: string, iz: string, j: string) =>
      `A ${area} mm², Iy ${iy} mm⁴, Iz ${iz} mm⁴, J ${j} mm⁴`,
    it: (area: string, iy: string, iz: string, j: string) =>
      `A ${area} mm², Iy ${iy} mm⁴, Iz ${iz} mm⁴, J ${j} mm⁴`,
    es: (area: string, iy: string, iz: string, j: string) =>
      `A ${area} mm², Iy ${iy} mm⁴, Iz ${iz} mm⁴, J ${j} mm⁴`,
    pt: (area: string, iy: string, iz: string, j: string) =>
      `A ${area} mm², Iy ${iy} mm⁴, Iz ${iz} mm⁴, J ${j} mm⁴`,
  },
  interfacesUnknown: {
    en: "This analysis was saved without the CAD face ids, so KoFEM cannot tell where a beam meets the other regions. Import the CAD file again to mesh beams.",
    de: "Diese Analyse wurde ohne die CAD-Flächennummern gespeichert, daher kann KoFEM nicht erkennen, wo ein Balken an die anderen Bereiche anschließt. Importieren Sie die CAD-Datei erneut, um Balken zu vernetzen.",
    fr: "Cette analyse a été enregistrée sans les numéros de faces CAO : KoFEM ne peut donc pas savoir où une poutre rejoint les autres régions. Importez à nouveau le fichier CAO pour mailler des poutres.",
    it: "Questa analisi è stata salvata senza i numeri delle facce CAD, quindi KoFEM non può sapere dove una trave incontra le altre regioni. Importa di nuovo il file CAD per creare la mesh delle travi.",
    es: "Este análisis se guardó sin los números de cara CAD, así que KoFEM no puede saber dónde se une una viga a las otras regiones. Vuelve a importar el archivo CAD para mallar vigas.",
    pt: "Esta análise foi salva sem os números das faces CAD, então o KoFEM não consegue saber onde uma viga encontra as outras regiões. Importe o arquivo CAD de novo para gerar a malha de vigas.",
  },
  solidStressOnly: {
    en: "Solid regions only: stress in the beams is not shown yet.",
    de: "Nur Volumenbereiche: Spannungen in den Balken werden noch nicht angezeigt.",
    fr: "Régions volumiques uniquement : les contraintes dans les poutres ne sont pas encore affichées.",
    it: "Solo regioni solide: le tensioni nelle travi non sono ancora mostrate.",
    es: "Solo regiones sólidas: las tensiones en las vigas aún no se muestran.",
    pt: "Somente regiões sólidas: as tensões nas vigas ainda não são mostradas.",
  },
  sideFacePick: {
    en: "Loads on the side of a beam come in a later version. Pick an end face of the beam.",
    de: "Lasten auf der Seite eines Balkens kommen in einer späteren Version. Wählen Sie eine Endfläche des Balkens.",
    fr: "Les charges sur le côté d'une poutre arriveront dans une version ultérieure. Choisissez une face d'extrémité de la poutre.",
    it: "I carichi sul lato di una trave arriveranno in una versione successiva. Seleziona una faccia terminale della trave.",
    es: "Las cargas en el lateral de una viga llegarán en una versión posterior. Elige una cara extrema de la viga.",
    pt: "Cargas na lateral de uma viga virão em uma versão futura. Escolha uma face de extremidade da viga.",
  },
});
