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
    en: "Checking…",
    de: "Wird geprüft…",
    fr: "Vérification…",
    it: "Verifica…",
    es: "Comprobando…",
    pt: "Verificando…",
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
      `Axis ${length} mm · section ${depth} mm`,
    de: (length: string, depth: string) =>
      `Achse ${length} mm · Querschnitt ${depth} mm`,
    fr: (length: string, depth: string) =>
      `Axe ${length} mm · section ${depth} mm`,
    it: (length: string, depth: string) =>
      `Asse ${length} mm · sezione ${depth} mm`,
    es: (length: string, depth: string) =>
      `Eje ${length} mm · sección ${depth} mm`,
    pt: (length: string, depth: string) =>
      `Eixo ${length} mm · seção ${depth} mm`,
  },

  beamElements: {
    en: (count: string) => `${count} beam elements`,
    de: (count: string) => `${count} Balkenelemente`,
    fr: (count: string) => `${count} éléments poutre`,
    it: (count: string) => `${count} elementi trave`,
    es: (count: string) => `${count} elementos viga`,
    pt: (count: string) => `${count} elementos de viga`,
  },
  sectionArea: {
    en: "Section area",
    de: "Querschnittsfläche",
    fr: "Aire de la section",
    it: "Area della sezione",
    es: "Área de la sección",
    pt: "Área da seção",
  },
  secondMomentY: {
    en: "Second moment of area about the section's y axis",
    de: "Flächenträgheitsmoment um die y-Achse des Querschnitts",
    fr: "Moment quadratique autour de l'axe y de la section",
    it: "Momento d'inerzia della sezione attorno al suo asse y",
    es: "Momento de inercia de la sección respecto a su eje y",
    pt: "Momento de inércia da seção em relação ao seu eixo y",
  },
  secondMomentZ: {
    en: "Second moment of area about the section's z axis",
    de: "Flächenträgheitsmoment um die z-Achse des Querschnitts",
    fr: "Moment quadratique autour de l'axe z de la section",
    it: "Momento d'inerzia della sezione attorno al suo asse z",
    es: "Momento de inercia de la sección respecto a su eje z",
    pt: "Momento de inércia da seção em relação ao seu eixo z",
  },
  torsionConstant: {
    en: "Torsion constant",
    de: "Torsionsträgheitsmoment",
    fr: "Constante de torsion",
    it: "Costante torsionale",
    es: "Constante de torsión",
    pt: "Constante de torção",
  },

  interfacesUnknown: {
    en: "This analysis was saved without the CAD face ids, so KoFEM cannot tell where a beam meets the other regions. Import the CAD file again to mesh beams.",
    de: "Diese Analyse wurde ohne die CAD-Flächennummern gespeichert, daher kann KoFEM nicht erkennen, wo ein Balken an die anderen Bereiche anschließt. Importieren Sie die CAD-Datei erneut, um Balken zu vernetzen.",
    fr: "Cette analyse a été enregistrée sans les numéros de faces CAO : KoFEM ne peut donc pas savoir où une poutre rejoint les autres régions. Importez à nouveau le fichier CAO pour mailler des poutres.",
    it: "Questa analisi è stata salvata senza i numeri delle facce CAD, quindi KoFEM non può sapere dove una trave incontra le altre regioni. Importa di nuovo il file CAD per creare la mesh delle travi.",
    es: "Este análisis se guardó sin los números de cara CAD, así que KoFEM no puede saber dónde se une una viga a las otras regiones. Vuelve a importar el archivo CAD para mallar vigas.",
    pt: "Esta análise foi salva sem os números das faces CAD, então o KoFEM não consegue saber onde uma viga encontra as outras regiões. Importe o arquivo CAD de novo para gerar a malha de vigas.",
  },
  checkFailed: {
    en: (region: string, reason: string) =>
      `The beam check of ${region} failed: ${reason}`,
    de: (region: string, reason: string) =>
      `Die Balkenprüfung von ${region} ist fehlgeschlagen: ${reason}`,
    fr: (region: string, reason: string) =>
      `La vérification de poutre de ${region} a échoué : ${reason}`,
    it: (region: string, reason: string) =>
      `La verifica come trave di ${region} non è riuscita: ${reason}`,
    es: (region: string, reason: string) =>
      `La comprobación de viga de ${region} ha fallado: ${reason}`,
    pt: (region: string, reason: string) =>
      `A verificação de viga de ${region} falhou: ${reason}`,
  },
  noCadFile: {
    en: "This analysis was opened without its CAD file, so KoFEM cannot check this region as a beam. Import the CAD file again to see and mesh the beam.",
    de: "Diese Analyse wurde ohne ihre CAD-Datei geöffnet, daher kann KoFEM diesen Bereich nicht als Balken prüfen. Importieren Sie die CAD-Datei erneut, um den Balken zu sehen und zu vernetzen.",
    fr: "Cette analyse a été ouverte sans son fichier CAO : KoFEM ne peut donc pas vérifier cette région comme poutre. Importez à nouveau le fichier CAO pour voir et mailler la poutre.",
    it: "Questa analisi è stata aperta senza il suo file CAD, quindi KoFEM non può verificare questa regione come trave. Importa di nuovo il file CAD per vedere la trave e crearne la mesh.",
    es: "Este análisis se abrió sin su archivo CAD, así que KoFEM no puede comprobar esta región como viga. Vuelve a importar el archivo CAD para ver y mallar la viga.",
    pt: "Esta análise foi aberta sem o seu arquivo CAD, então o KoFEM não consegue verificar esta região como viga. Importe o arquivo CAD de novo para ver e gerar a malha da viga.",
  },
  solidStressOnly: {
    en: "Solid regions only: the beams' stress is in the plot, not in these numbers yet.",
    de: "Nur Volumenbereiche: Die Spannung der Balken ist im Plot, aber noch nicht in diesen Zahlen.",
    fr: "Régions volumiques uniquement : la contrainte des poutres figure dans le tracé, pas encore dans ces valeurs.",
    it: "Solo regioni solide: la tensione delle travi è nel grafico, non ancora in questi valori.",
    es: "Solo regiones sólidas: la tensión de las vigas está en el gráfico, aún no en estos valores.",
    pt: "Somente regiões sólidas: a tensão das vigas está no gráfico, ainda não nestes valores.",
  },

  sideFacePick: {
    en: "Pick an end face of the beam.",
    de: "Wählen Sie eine Endfläche des Balkens.",
    fr: "Choisissez une face d'extrémité de la poutre.",
    it: "Seleziona una faccia terminale della trave.",
    es: "Elige una cara extrema de la viga.",
    pt: "Escolha uma face de extremidade da viga.",
  },

  // The section-force diagram in Results (KOF-552): N, V, M and T along a
  // picked Beam body.
  sectionForces: {
    en: "Beam section forces",
    de: "Schnittgrößen im Balken",
    fr: "Efforts internes de la poutre",
    it: "Sollecitazioni della trave",
    es: "Esfuerzos internos de la viga",
    pt: "Esforços internos da viga",
  },
  pickBeam: {
    en: "Choose a beam",
    de: "Balken wählen",
    fr: "Choisir une poutre",
    it: "Scegli una trave",
    es: "Elegir una viga",
    pt: "Escolher uma viga",
  },
  pickBeamHint: {
    en: "Click a beam in the view, or choose one, to see N, V, M and T along it.",
    de: "Klicken Sie auf einen Balken in der Ansicht oder wählen Sie einen, um N, V, M und T entlang des Balkens zu sehen.",
    fr: "Cliquez sur une poutre dans la vue, ou choisissez-en une, pour voir N, V, M et T le long de celle-ci.",
    it: "Fai clic su una trave nella vista, o sceglila, per vedere N, V, M e T lungo di essa.",
    es: "Haga clic en una viga en la vista, o elija una, para ver N, V, M y T a lo largo de ella.",
    pt: "Clique numa viga na vista, ou escolha uma, para ver N, V, M e T ao longo dela.",
  },
  axialForce: {
    en: "Axial force",
    de: "Normalkraft",
    fr: "Effort normal",
    it: "Sforzo normale",
    es: "Esfuerzo axil",
    pt: "Esforço normal",
  },
  shearForce: {
    en: "Shear force",
    de: "Querkraft",
    fr: "Effort tranchant",
    it: "Taglio",
    es: "Esfuerzo cortante",
    pt: "Esforço cortante",
  },
  bendingMoment: {
    en: "Bending moment",
    de: "Biegemoment",
    fr: "Moment fléchissant",
    it: "Momento flettente",
    es: "Momento flector",
    pt: "Momento fletor",
  },
  torque: {
    en: "Torque",
    de: "Torsionsmoment",
    fr: "Moment de torsion",
    it: "Momento torcente",
    es: "Momento torsor",
    pt: "Momento torçor",
  },
  alongFrom: {
    en: (face: string) => `Distance from ${face} (mm)`,
    de: (face: string) => `Abstand von ${face} (mm)`,
    fr: (face: string) => `Distance depuis ${face} (mm)`,
    it: (face: string) => `Distanza da ${face} (mm)`,
    es: (face: string) => `Distancia desde ${face} (mm)`,
    pt: (face: string) => `Distância desde ${face} (mm)`,
  },
  atEnds: {
    en: "At the end faces",
    de: "An den Endflächen",
    fr: "Aux faces d'extrémité",
    it: "Alle facce terminali",
    es: "En las caras extremas",
    pt: "Nas faces de extremidade",
  },
  forcesAxes: {
    en: (face: string, y: string, z: string) =>
      `On the cut facing away from ${face}, in the section's axes y = ${y} and z = ${z}. N is positive in tension.`,
    de: (face: string, y: string, z: string) =>
      `Am Schnitt, der von ${face} wegzeigt, in den Querschnittsachsen y = ${y} und z = ${z}. N ist bei Zug positiv.`,
    fr: (face: string, y: string, z: string) =>
      `Sur la coupe orientée à l'opposé de ${face}, dans les axes de la section y = ${y} et z = ${z}. N est positif en traction.`,
    it: (face: string, y: string, z: string) =>
      `Sulla sezione rivolta lontano da ${face}, negli assi della sezione y = ${y} e z = ${z}. N è positivo a trazione.`,
    es: (face: string, y: string, z: string) =>
      `En el corte orientado en sentido contrario a ${face}, en los ejes de la sección y = ${y} y z = ${z}. N es positivo a tracción.`,
    pt: (face: string, y: string, z: string) =>
      `No corte voltado para longe de ${face}, nos eixos da seção y = ${y} e z = ${z}. N é positivo na tração.`,
  },
  beamTheory: {
    en: "How beams are modelled",
    de: "Wie Balken modelliert werden",
    fr: "Comment les poutres sont modélisées",
    it: "Come sono modellate le travi",
    es: "Cómo se modelan las vigas",
    pt: "Como as vigas são modeladas",
  },
  forcesFailed: {
    en: (reason: string) =>
      `The section forces could not be computed: ${reason}`,
    de: (reason: string) =>
      `Die Schnittgrößen konnten nicht berechnet werden: ${reason}`,
    fr: (reason: string) =>
      `Les efforts internes n'ont pas pu être calculés : ${reason}`,
    it: (reason: string) =>
      `Non è stato possibile calcolare le sollecitazioni: ${reason}`,
    es: (reason: string) =>
      `No se pudieron calcular los esfuerzos internos: ${reason}`,
    pt: (reason: string) =>
      `Não foi possível calcular os esforços internos: ${reason}`,
  },
  endUnits: {
    en: (force: string, moment: string) =>
      `N, Vy, Vz in ${force}; T, My, Mz in ${moment}.`,
    de: (force: string, moment: string) =>
      `N, Vy, Vz in ${force}; T, My, Mz in ${moment}.`,
    fr: (force: string, moment: string) =>
      `N, Vy, Vz en ${force} ; T, My, Mz en ${moment}.`,
    it: (force: string, moment: string) =>
      `N, Vy, Vz in ${force}; T, My, Mz in ${moment}.`,
    es: (force: string, moment: string) =>
      `N, Vy, Vz en ${force}; T, My, Mz en ${moment}.`,
    pt: (force: string, moment: string) =>
      `N, Vy, Vz em ${force}; T, My, Mz em ${moment}.`,
  },
});
