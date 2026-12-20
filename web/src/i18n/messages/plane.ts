// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// The 2D model (KOF-522): its element types and basis in Geometry / Body,
// the model rules the Mesh step checks, and what keeps a support or load
// from acting in the plane (lib/planeModel, lib/planeLoads).
export const planeMessages = defineMessages({
  planeStrain: {
    en: "2D (plane strain)",
    de: "2D (ebener Verzerrungszustand)",
    fr: "2D (déformation plane)",
    it: "2D (deformazione piana)",
    es: "2D (deformación plana)",
    pt: "2D (estado plano de deformação)",
  },
  planeStress: {
    en: "2D (plane stress)",
    de: "2D (ebener Spannungszustand)",
    fr: "2D (contrainte plane)",
    it: "2D (tensione piana)",
    es: "2D (tensión plana)",
    pt: "2D (estado plano de tensão)",
  },
  planeStrainName: {
    en: "plane strain",
    de: "ebener Verzerrungszustand",
    fr: "déformation plane",
    it: "deformazione piana",
    es: "deformación plana",
    pt: "estado plano de deformação",
  },
  planeStressName: {
    en: "plane stress",
    de: "ebener Spannungszustand",
    fr: "contrainte plane",
    it: "tensione piana",
    es: "tensión plana",
    pt: "estado plano de tensão",
  },
  basis: {
    en: "2D basis",
    de: "2D-Basis",
    fr: "Base 2D",
    it: "Base 2D",
    es: "Base 2D",
    pt: "Base 2D",
  },
  noBasis: {
    en: "Not set",
    de: "Nicht gesetzt",
    fr: "Non définie",
    it: "Non impostata",
    es: "Sin definir",
    pt: "Não definida",
  },
  change: {
    en: "Change",
    de: "Ändern",
    fr: "Modifier",
    it: "Cambia",
    es: "Cambiar",
    pt: "Alterar",
  },
  setBasis: {
    en: "Set basis",
    de: "Basis setzen",
    fr: "Définir la base",
    it: "Imposta base",
    es: "Definir base",
    pt: "Definir base",
  },
  pickFace: {
    en: "Pick a face",
    de: "Fläche wählen",
    fr: "Choisir une face",
    it: "Scegli una faccia",
    es: "Elegir una cara",
    pt: "Escolher uma face",
  },
  cutPlane: {
    en: "Cut plane",
    de: "Schnittebene",
    fr: "Plan de coupe",
    it: "Piano di taglio",
    es: "Plano de corte",
    pt: "Plano de corte",
  },
  normal: {
    en: "Normal",
    de: "Normale",
    fr: "Normale",
    it: "Normale",
    es: "Normal",
    pt: "Normal",
  },
  custom: {
    en: "Custom",
    de: "Benutzerdefiniert",
    fr: "Personnalisée",
    it: "Personalizzata",
    es: "Personalizada",
    pt: "Personalizada",
  },
  offset: {
    en: "Offset",
    de: "Abstand",
    fr: "Décalage",
    it: "Distanza",
    es: "Desplazamiento",
    pt: "Deslocamento",
  },
  apply: {
    en: "Apply",
    de: "Übernehmen",
    fr: "Appliquer",
    it: "Applica",
    es: "Aplicar",
    pt: "Aplicar",
  },
  cancel: {
    en: "Cancel",
    de: "Abbrechen",
    fr: "Annuler",
    it: "Annulla",
    es: "Cancelar",
    pt: "Cancelar",
  },
  measuring: {
    en: "Measuring the section…",
    de: "Schnitt wird vermessen…",
    fr: "Mesure de la section…",
    it: "Misura della sezione…",
    es: "Midiendo la sección…",
    pt: "Medindo a seção…",
  },
  thickness: {
    en: "Thickness (mm)",
    de: "Dicke (mm)",
    fr: "Épaisseur (mm)",
    it: "Spessore (mm)",
    es: "Espesor (mm)",
    pt: "Espessura (mm)",
  },
  depth: {
    en: "Depth (mm)",
    de: "Tiefe (mm)",
    fr: "Profondeur (mm)",
    it: "Profondità (mm)",
    es: "Profundidad (mm)",
    pt: "Profundidade (mm)",
  },
  required: {
    en: "Required",
    de: "Erforderlich",
    fr: "Obligatoire",
    it: "Obbligatorio",
    es: "Obligatorio",
    pt: "Obrigatório",
  },
  learnMore: {
    en: "When to use 2D",
    de: "Wann 2D passt",
    fr: "Quand utiliser la 2D",
    it: "Quando usare il 2D",
    es: "Cuándo usar 2D",
    pt: "Quando usar 2D",
  },
  faceName: {
    en: (face: number) => `Face ${face}`,
    de: (face: number) => `Fläche ${face}`,
    fr: (face: number) => `Face ${face}`,
    it: (face: number) => `Faccia ${face}`,
    es: (face: number) => `Cara ${face}`,
    pt: (face: number) => `Face ${face}`,
  },
  axisPlane: {
    en: (axis: string, level: string) => `Plane ${axis} = ${level} mm`,
    de: (axis: string, level: string) => `Ebene ${axis} = ${level} mm`,
    fr: (axis: string, level: string) => `Plan ${axis} = ${level} mm`,
    it: (axis: string, level: string) => `Piano ${axis} = ${level} mm`,
    es: (axis: string, level: string) => `Plano ${axis} = ${level} mm`,
    pt: (axis: string, level: string) => `Plano ${axis} = ${level} mm`,
  },
  skewPlane: {
    en: (point: string, normal: string) =>
      `Plane through (${point}) mm, normal (${normal})`,
    de: (point: string, normal: string) =>
      `Ebene durch (${point}) mm, Normale (${normal})`,
    fr: (point: string, normal: string) =>
      `Plan passant par (${point}) mm, normale (${normal})`,
    it: (point: string, normal: string) =>
      `Piano per (${point}) mm, normale (${normal})`,
    es: (point: string, normal: string) =>
      `Plano por (${point}) mm, normal (${normal})`,
    pt: (point: string, normal: string) =>
      `Plano por (${point}) mm, normal (${normal})`,
  },
  curvedFace: {
    en: (face: number) => `Face ${face} is curved. Pick a flat face.`,
    de: (face: number) =>
      `Fläche ${face} ist gekrümmt. Wählen Sie eine ebene Fläche.`,
    fr: (face: number) =>
      `La face ${face} est courbe. Choisissez une face plane.`,
    it: (face: number) => `La faccia ${face} è curva. Scegli una faccia piana.`,
    es: (face: number) => `La cara ${face} es curva. Elige una cara plana.`,
    pt: (face: number) => `A face ${face} é curva. Escolha uma face plana.`,
  },
  otherBodyFace: {
    en: (face: number, body: string) =>
      `Face ${face} is not a face of ${body}.`,
    de: (face: number, body: string) =>
      `Fläche ${face} ist keine Fläche von ${body}.`,
    fr: (face: number, body: string) =>
      `La face ${face} n'est pas une face de ${body}.`,
    it: (face: number, body: string) =>
      `La faccia ${face} non è una faccia di ${body}.`,
    es: (face: number, body: string) =>
      `La cara ${face} no es una cara de ${body}.`,
    pt: (face: number, body: string) =>
      `A face ${face} não é uma face de ${body}.`,
  },
  normalInvalid: {
    en: "The normal must be three numbers, not all zero.",
    de: "Die Normale muss aus drei Zahlen bestehen, nicht alle null.",
    fr: "La normale doit être composée de trois nombres, pas tous nuls.",
    it: "La normale deve essere composta da tre numeri, non tutti nulli.",
    es: "La normal debe tener tres números, no todos cero.",
    pt: "A normal deve ter três números, nem todos zero.",
  },
  mixedTypes: {
    en: (
      planar: string,
      planarCount: number,
      others: string,
      othersCount: number,
    ) =>
      `A model is all 2D or all 3D: ${planar} ${planarCount > 1 ? "are" : "is"} 2D, ${others} ${othersCount > 1 ? "are" : "is"} Solid or Shell. Give them one element type.`,
    de: (
      planar: string,
      planarCount: number,
      others: string,
      othersCount: number,
    ) =>
      `Ein Modell ist ganz 2D oder ganz 3D: ${planar} ${planarCount > 1 ? "sind" : "ist"} 2D, ${others} ${othersCount > 1 ? "sind" : "ist"} Volumen oder Schale. Geben Sie ihnen einen Elementtyp.`,
    fr: (
      planar: string,
      planarCount: number,
      others: string,
      othersCount: number,
    ) =>
      `Un modèle est entièrement 2D ou entièrement 3D : ${planar} ${planarCount > 1 ? "sont" : "est"} en 2D, ${others} ${othersCount > 1 ? "sont" : "est"} volumique ou coque. Donnez-leur un seul type d'élément.`,
    it: (
      planar: string,
      planarCount: number,
      others: string,
      othersCount: number,
    ) =>
      `Un modello è tutto 2D o tutto 3D: ${planar} ${planarCount > 1 ? "sono" : "è"} 2D, ${others} ${othersCount > 1 ? "sono" : "è"} solido o guscio. Assegna loro un solo tipo di elemento.`,
    es: (
      planar: string,
      planarCount: number,
      others: string,
      othersCount: number,
    ) =>
      `Un modelo es todo 2D o todo 3D: ${planar} ${planarCount > 1 ? "son" : "es"} 2D, ${others} ${othersCount > 1 ? "son" : "es"} sólido o lámina. Dales un solo tipo de elemento.`,
    pt: (
      planar: string,
      planarCount: number,
      others: string,
      othersCount: number,
    ) =>
      `Um modelo é todo 2D ou todo 3D: ${planar} ${planarCount > 1 ? "são" : "é"} 2D, ${others} ${othersCount > 1 ? "são" : "é"} sólido ou casca. Dê a eles um único tipo de elemento.`,
  },
  mixedIdealisations: {
    en: (strain: string, stress: string) =>
      `A 2D model is plane strain or plane stress: ${strain} plane strain, ${stress} plane stress. Choose one for all.`,
    de: (strain: string, stress: string) =>
      `Ein 2D-Modell hat einen ebenen Verzerrungs- oder Spannungszustand: ${strain} ebener Verzerrungszustand, ${stress} ebener Spannungszustand. Wählen Sie einen für alle.`,
    fr: (strain: string, stress: string) =>
      `Un modèle 2D est en déformation plane ou en contrainte plane : ${strain} en déformation plane, ${stress} en contrainte plane. Choisissez-en un pour tous.`,
    it: (strain: string, stress: string) =>
      `Un modello 2D è in deformazione piana o in tensione piana: ${strain} in deformazione piana, ${stress} in tensione piana. Scegline uno per tutti.`,
    es: (strain: string, stress: string) =>
      `Un modelo 2D es de deformación plana o de tensión plana: ${strain} de deformación plana, ${stress} de tensión plana. Elige uno para todos.`,
    pt: (strain: string, stress: string) =>
      `Um modelo 2D é de estado plano de deformação ou de tensão: ${strain} em deformação plana, ${stress} em tensão plana. Escolha um para todos.`,
  },
  twoPlanes: {
    en: (first: string, second: string) =>
      `A 2D model lies in one plane, but ${first} and ${second} have different 2D bases. Give them bases in the same plane.`,
    de: (first: string, second: string) =>
      `Ein 2D-Modell liegt in einer Ebene, aber ${first} und ${second} haben verschiedene 2D-Basen. Geben Sie ihnen Basen in derselben Ebene.`,
    fr: (first: string, second: string) =>
      `Un modèle 2D se trouve dans un seul plan, mais ${first} et ${second} ont des bases 2D différentes. Donnez-leur des bases dans le même plan.`,
    it: (first: string, second: string) =>
      `Un modello 2D giace in un solo piano, ma ${first} e ${second} hanno basi 2D diverse. Assegna loro basi nello stesso piano.`,
    es: (first: string, second: string) =>
      `Un modelo 2D está en un solo plano, pero ${first} y ${second} tienen bases 2D distintas. Dales bases en el mismo plano.`,
    pt: (first: string, second: string) =>
      `Um modelo 2D fica em um só plano, mas ${first} e ${second} têm bases 2D diferentes. Dê a eles bases no mesmo plano.`,
  },
  twoThicknesses: {
    en: (first: string, a: string, second: string, b: string) =>
      `A 2D model has one thickness, but ${first} has ${a} mm and ${second} has ${b} mm. Give them the same.`,
    de: (first: string, a: string, second: string, b: string) =>
      `Ein 2D-Modell hat eine Dicke, aber ${first} hat ${a} mm und ${second} hat ${b} mm. Geben Sie ihnen dieselbe.`,
    fr: (first: string, a: string, second: string, b: string) =>
      `Un modèle 2D a une seule épaisseur, mais ${first} a ${a} mm et ${second} a ${b} mm. Donnez-leur la même.`,
    it: (first: string, a: string, second: string, b: string) =>
      `Un modello 2D ha un solo spessore, ma ${first} ha ${a} mm e ${second} ha ${b} mm. Assegna loro lo stesso.`,
    es: (first: string, a: string, second: string, b: string) =>
      `Un modelo 2D tiene un solo espesor, pero ${first} tiene ${a} mm y ${second} tiene ${b} mm. Dales el mismo.`,
    pt: (first: string, a: string, second: string, b: string) =>
      `Um modelo 2D tem uma só espessura, mas ${first} tem ${a} mm e ${second} tem ${b} mm. Dê a eles a mesma.`,
  },
  mixedBasisKinds: {
    en: (faced: string, cut: string) =>
      `2D bodies are meshed together on faces or on one cut plane: ${faced} has a face, ${cut} a cut plane. Give them one kind of basis.`,
    de: (faced: string, cut: string) =>
      `2D-Körper werden gemeinsam auf Flächen oder auf einer Schnittebene vernetzt: ${faced} hat eine Fläche, ${cut} eine Schnittebene. Geben Sie ihnen eine Art von Basis.`,
    fr: (faced: string, cut: string) =>
      `Les corps 2D sont maillés ensemble sur des faces ou sur un seul plan de coupe : ${faced} a une face, ${cut} un plan de coupe. Donnez-leur un seul type de base.`,
    it: (faced: string, cut: string) =>
      `I corpi 2D si meshano insieme su facce o su un solo piano di taglio: ${faced} ha una faccia, ${cut} un piano di taglio. Assegna loro un solo tipo di base.`,
    es: (faced: string, cut: string) =>
      `Los cuerpos 2D se mallan juntos sobre caras o sobre un solo plano de corte: ${faced} tiene una cara, ${cut} un plano de corte. Dales un solo tipo de base.`,
    pt: (faced: string, cut: string) =>
      `Corpos 2D são malhados juntos em faces ou em um só plano de corte: ${faced} tem uma face, ${cut} um plano de corte. Dê a eles um só tipo de base.`,
  },
  missingBasis: {
    en: (body: string) =>
      `${body} has no 2D basis: pick a face or a cut plane in Geometry → ${body}.`,
    de: (body: string) =>
      `${body} hat keine 2D-Basis: Wählen Sie eine Fläche oder eine Schnittebene unter Geometrie → ${body}.`,
    fr: (body: string) =>
      `${body} n'a pas de base 2D : choisissez une face ou un plan de coupe dans Géométrie → ${body}.`,
    it: (body: string) =>
      `${body} non ha una base 2D: scegli una faccia o un piano di taglio in Geometria → ${body}.`,
    es: (body: string) =>
      `${body} no tiene base 2D: elige una cara o un plano de corte en Geometría → ${body}.`,
    pt: (body: string) =>
      `${body} não tem base 2D: escolha uma face ou um plano de corte em Geometria → ${body}.`,
  },
  missingThickness: {
    en: (body: string) =>
      `${body} needs a thickness: enter it in Geometry → ${body}.`,
    de: (body: string) =>
      `${body} braucht eine Dicke: Geben Sie sie unter Geometrie → ${body} ein.`,
    fr: (body: string) =>
      `${body} a besoin d'une épaisseur : saisissez-la dans Géométrie → ${body}.`,
    it: (body: string) =>
      `${body} richiede uno spessore: inseriscilo in Geometria → ${body}.`,
    es: (body: string) =>
      `${body} necesita un espesor: introdúcelo en Geometría → ${body}.`,
    pt: (body: string) =>
      `${body} precisa de uma espessura: informe-a em Geometria → ${body}.`,
  },
  missingDepth: {
    en: (body: string) =>
      `${body} needs a depth: enter it in Geometry → ${body}.`,
    de: (body: string) =>
      `${body} braucht eine Tiefe: Geben Sie sie unter Geometrie → ${body} ein.`,
    fr: (body: string) =>
      `${body} a besoin d'une profondeur : saisissez-la dans Géométrie → ${body}.`,
    it: (body: string) =>
      `${body} richiede una profondità: inseriscila in Geometria → ${body}.`,
    es: (body: string) =>
      `${body} necesita una profundidad: introdúcela en Geometría → ${body}.`,
    pt: (body: string) =>
      `${body} precisa de uma profundidade: informe-a em Geometria → ${body}.`,
  },
  thicknessInvalid: {
    en: (body: string, typed: string) =>
      `${body}: the thickness must be a positive number of mm, not "${typed}".`,
    de: (body: string, typed: string) =>
      `${body}: Die Dicke muss eine positive Zahl in mm sein, nicht „${typed}“.`,
    fr: (body: string, typed: string) =>
      `${body} : l'épaisseur doit être un nombre positif de mm, pas « ${typed} ».`,
    it: (body: string, typed: string) =>
      `${body}: lo spessore deve essere un numero positivo di mm, non "${typed}".`,
    es: (body: string, typed: string) =>
      `${body}: el espesor debe ser un número positivo de mm, no "${typed}".`,
    pt: (body: string, typed: string) =>
      `${body}: a espessura deve ser um número positivo de mm, não "${typed}".`,
  },
  volumeMeshOf2D: {
    en: (bodies: string, count: number) =>
      `The mesh is a 3D mesh, but ${bodies} ${count > 1 ? "are" : "is"} 2D now. Mesh again to solve ${count > 1 ? "them" : "it"} in ${count > 1 ? "their" : "its"} plane.`,
    de: (bodies: string, count: number) =>
      `Das Netz ist ein 3D-Netz, aber ${bodies} ${count > 1 ? "sind" : "ist"} jetzt 2D. Vernetzen Sie neu, um in der Ebene zu lösen.`,
    fr: (bodies: string, count: number) =>
      `Le maillage est un maillage 3D, mais ${bodies} ${count > 1 ? "sont" : "est"} maintenant en 2D. Maillez à nouveau pour résoudre dans le plan.`,
    it: (bodies: string, count: number) =>
      `La mesh è una mesh 3D, ma ${bodies} ${count > 1 ? "sono" : "è"} ora 2D. Genera di nuovo la mesh per risolvere nel piano.`,
    es: (bodies: string, count: number) =>
      `La malla es una malla 3D, pero ${bodies} ${count > 1 ? "son" : "es"} ahora 2D. Vuelve a mallar para resolver en el plano.`,
    pt: (bodies: string, count: number) =>
      `A malha é uma malha 3D, mas ${bodies} ${count > 1 ? "são" : "é"} 2D agora. Gere a malha de novo para resolver no plano.`,
  },
  meshStale: {
    en: (body: string) =>
      `The 2D mesh was made for ${body}, whose element type or basis has changed since. Mesh again.`,
    de: (body: string) =>
      `Das 2D-Netz wurde für ${body} erzeugt, dessen Elementtyp oder Basis sich seitdem geändert hat. Vernetzen Sie neu.`,
    fr: (body: string) =>
      `Le maillage 2D a été fait pour ${body}, dont le type d'élément ou la base a changé depuis. Maillez à nouveau.`,
    it: (body: string) =>
      `La mesh 2D è stata generata per ${body}, il cui tipo di elemento o base è cambiato da allora. Genera di nuovo la mesh.`,
    es: (body: string) =>
      `La malla 2D se hizo para ${body}, cuyo tipo de elemento o base ha cambiado desde entonces. Vuelve a mallar.`,
    pt: (body: string) =>
      `A malha 2D foi gerada para ${body}, cujo tipo de elemento ou base mudou desde então. Gere a malha de novo.`,
  },
  pointEntry: {
    en: (owner: string, entry: string) =>
      `${owner}: ${entry} is a point. In 2D, supports and loads act on edges.`,
    de: (owner: string, entry: string) =>
      `${owner}: ${entry} ist ein Punkt. In 2D wirken Lagerungen und Lasten auf Kanten.`,
    fr: (owner: string, entry: string) =>
      `${owner} : ${entry} est un point. En 2D, les appuis et les charges agissent sur des arêtes.`,
    it: (owner: string, entry: string) =>
      `${owner}: ${entry} è un punto. In 2D vincoli e carichi agiscono sugli spigoli.`,
    es: (owner: string, entry: string) =>
      `${owner}: ${entry} es un punto. En 2D, los apoyos y las cargas actúan sobre aristas.`,
    pt: (owner: string, entry: string) =>
      `${owner}: ${entry} é um ponto. Em 2D, apoios e cargas atuam em arestas.`,
  },
  noEdgeOnFace: {
    en: (owner: string, entry: string, face: number) =>
      `${owner}: ${entry} (CAD face ${face}) has no edge in the 2D section, so nothing there can carry it.`,
    de: (owner: string, entry: string, face: number) =>
      `${owner}: ${entry} (CAD-Fläche ${face}) hat keine Kante im 2D-Schnitt, dort kann also nichts sie aufnehmen.`,
    fr: (owner: string, entry: string, face: number) =>
      `${owner} : ${entry} (face CAO ${face}) n'a aucune arête dans la section 2D, rien ne peut donc la reprendre.`,
    it: (owner: string, entry: string, face: number) =>
      `${owner}: ${entry} (faccia CAD ${face}) non ha spigoli nella sezione 2D, quindi nulla può riceverlo.`,
    es: (owner: string, entry: string, face: number) =>
      `${owner}: ${entry} (cara CAD ${face}) no tiene aristas en la sección 2D, así que nada puede soportarlo.`,
    pt: (owner: string, entry: string, face: number) =>
      `${owner}: ${entry} (face CAD ${face}) não tem aresta na seção 2D, então nada ali pode recebê-lo.`,
  },
  noEdge: {
    en: (owner: string, entry: string) =>
      `${owner}: ${entry} covers no edge of the 2D section.`,
    de: (owner: string, entry: string) =>
      `${owner}: ${entry} deckt keine Kante des 2D-Schnitts ab.`,
    fr: (owner: string, entry: string) =>
      `${owner} : ${entry} ne couvre aucune arête de la section 2D.`,
    it: (owner: string, entry: string) =>
      `${owner}: ${entry} non copre alcuno spigolo della sezione 2D.`,
    es: (owner: string, entry: string) =>
      `${owner}: ${entry} no cubre ninguna arista de la sección 2D.`,
    pt: (owner: string, entry: string) =>
      `${owner}: ${entry} não cobre nenhuma aresta da seção 2D.`,
  },
  namedLoad: {
    en: (name: string) => `Load "${name}"`,
    de: (name: string) => `Last „${name}“`,
    fr: (name: string) => `Charge « ${name} »`,
    it: (name: string) => `Carico "${name}"`,
    es: (name: string) => `Carga "${name}"`,
    pt: (name: string) => `Carga "${name}"`,
  },
  namedSupport: {
    en: (name: string) => `Support "${name}"`,
    de: (name: string) => `Lagerung „${name}“`,
    fr: (name: string) => `Appui « ${name} »`,
    it: (name: string) => `Vincolo "${name}"`,
    es: (name: string) => `Apoyo "${name}"`,
    pt: (name: string) => `Apoio "${name}"`,
  },
  normalForceAxis: {
    en: (load: string, axis: string, value: string) =>
      `${load}: F${axis} = ${value} N is out of the 2D plane. Set it to 0.`,
    de: (load: string, axis: string, value: string) =>
      `${load}: F${axis} = ${value} N liegt außerhalb der 2D-Ebene. Setzen Sie sie auf 0.`,
    fr: (load: string, axis: string, value: string) =>
      `${load} : F${axis} = ${value} N est hors du plan 2D. Mettez-la à 0.`,
    it: (load: string, axis: string, value: string) =>
      `${load}: F${axis} = ${value} N è fuori dal piano 2D. Impostala a 0.`,
    es: (load: string, axis: string, value: string) =>
      `${load}: F${axis} = ${value} N está fuera del plano 2D. Ponla a 0.`,
    pt: (load: string, axis: string, value: string) =>
      `${load}: F${axis} = ${value} N está fora do plano 2D. Defina-a como 0.`,
  },
  normalForce: {
    en: (load: string, value: string) =>
      `${load}: ${value} N is out of the 2D plane, along its normal. Keep the force in the plane.`,
    de: (load: string, value: string) =>
      `${load}: ${value} N liegen außerhalb der 2D-Ebene, entlang ihrer Normalen. Halten Sie die Kraft in der Ebene.`,
    fr: (load: string, value: string) =>
      `${load} : ${value} N sont hors du plan 2D, selon sa normale. Gardez la force dans le plan.`,
    it: (load: string, value: string) =>
      `${load}: ${value} N sono fuori dal piano 2D, lungo la sua normale. Mantieni la forza nel piano.`,
    es: (load: string, value: string) =>
      `${load}: ${value} N están fuera del plano 2D, a lo largo de su normal. Mantén la fuerza en el plano.`,
    pt: (load: string, value: string) =>
      `${load}: ${value} N estão fora do plano 2D, ao longo da sua normal. Mantenha a força no plano.`,
  },
  inPlaneMoment: {
    en: (load: string) =>
      `${load} is a moment about an axis in the plane, which a 2D model cannot carry.`,
    de: (load: string) =>
      `${load} ist ein Moment um eine Achse in der Ebene, das ein 2D-Modell nicht aufnehmen kann.`,
    fr: (load: string) =>
      `${load} est un moment autour d'un axe du plan, qu'un modèle 2D ne peut pas reprendre.`,
    it: (load: string) =>
      `${load} è un momento attorno a un asse nel piano, che un modello 2D non può sostenere.`,
    es: (load: string) =>
      `${load} es un momento respecto a un eje del plano, que un modelo 2D no puede soportar.`,
    pt: (load: string) =>
      `${load} é um momento em torno de um eixo no plano, que um modelo 2D não pode suportar.`,
  },
  momentAboutNormal: {
    en: (load: string) =>
      `${load} is a moment. The 2D solve takes forces and pressures only.`,
    de: (load: string) =>
      `${load} ist ein Moment. Die 2D-Lösung nimmt nur Kräfte und Drücke.`,
    fr: (load: string) =>
      `${load} est un moment. Le calcul 2D ne prend que des forces et des pressions.`,
    it: (load: string) =>
      `${load} è un momento. Il calcolo 2D accetta solo forze e pressioni.`,
    es: (load: string) =>
      `${load} es un momento. El cálculo 2D solo admite fuerzas y presiones.`,
    pt: (load: string) =>
      `${load} é um momento. O cálculo 2D aceita apenas forças e pressões.`,
  },
  supportNormalOnly: {
    en: (support: string) =>
      `${support} holds only the direction along the plane's normal, which a 2D model has no displacement in.`,
    de: (support: string) =>
      `${support} hält nur die Richtung entlang der Ebenennormalen, in der ein 2D-Modell keine Verschiebung hat.`,
    fr: (support: string) =>
      `${support} ne bloque que la direction de la normale au plan, dans laquelle un modèle 2D n'a pas de déplacement.`,
    it: (support: string) =>
      `${support} blocca solo la direzione lungo la normale del piano, in cui un modello 2D non ha spostamenti.`,
    es: (support: string) =>
      `${support} solo fija la dirección de la normal del plano, en la que un modelo 2D no tiene desplazamiento.`,
    pt: (support: string) =>
      `${support} fixa apenas a direção da normal do plano, na qual um modelo 2D não tem deslocamento.`,
  },
  supportNormalMove: {
    en: (support: string, value: string) =>
      `${support} moves ${value} mm along the plane's normal, which a 2D model has no displacement in.`,
    de: (support: string, value: string) =>
      `${support} verschiebt um ${value} mm entlang der Ebenennormalen, in der ein 2D-Modell keine Verschiebung hat.`,
    fr: (support: string, value: string) =>
      `${support} déplace de ${value} mm selon la normale au plan, dans laquelle un modèle 2D n'a pas de déplacement.`,
    it: (support: string, value: string) =>
      `${support} sposta di ${value} mm lungo la normale del piano, in cui un modello 2D non ha spostamenti.`,
    es: (support: string, value: string) =>
      `${support} desplaza ${value} mm a lo largo de la normal del plano, en la que un modelo 2D no tiene desplazamiento.`,
    pt: (support: string, value: string) =>
      `${support} desloca ${value} mm ao longo da normal do plano, na qual um modelo 2D não tem deslocamento.`,
  },
  supportSkew: {
    en: (support: string, axes: string) =>
      `${support} holds ${axes}, which lies at an angle to the plane's axes. Hold both in-plane directions, or none.`,
    de: (support: string, axes: string) =>
      `${support} hält ${axes}, schräg zu den Achsen der Ebene. Halten Sie beide Richtungen in der Ebene oder keine.`,
    fr: (support: string, axes: string) =>
      `${support} bloque ${axes}, en biais par rapport aux axes du plan. Bloquez les deux directions du plan, ou aucune.`,
    it: (support: string, axes: string) =>
      `${support} blocca ${axes}, inclinato rispetto agli assi del piano. Blocca entrambe le direzioni nel piano, o nessuna.`,
    es: (support: string, axes: string) =>
      `${support} fija ${axes}, oblicuo a los ejes del plano. Fija las dos direcciones del plano, o ninguna.`,
    pt: (support: string, axes: string) =>
      `${support} fixa ${axes}, oblíquo aos eixos do plano. Fixe as duas direções no plano, ou nenhuma.`,
  },
  supportRotation: {
    en: (support: string) =>
      `${support} holds a rotation. 2D elements have no rotations: hold displacements only.`,
    de: (support: string) =>
      `${support} hält eine Rotation. 2D-Elemente haben keine Rotationen: Halten Sie nur Verschiebungen.`,
    fr: (support: string) =>
      `${support} bloque une rotation. Les éléments 2D n'ont pas de rotations : ne bloquez que des déplacements.`,
    it: (support: string) =>
      `${support} blocca una rotazione. Gli elementi 2D non hanno rotazioni: blocca solo spostamenti.`,
    es: (support: string) =>
      `${support} fija una rotación. Los elementos 2D no tienen rotaciones: fija solo desplazamientos.`,
    pt: (support: string) =>
      `${support} fixa uma rotação. Elementos 2D não têm rotações: fixe apenas deslocamentos.`,
  },
  topOptLevelSetRefusal: {
    en: "The level-set method optimizes solid models only. Use Density to optimize a 2D model.",
    de: "Die Level-Set-Methode optimiert nur Volumenmodelle. Verwenden Sie Dichte, um ein 2D-Modell zu optimieren.",
    fr: "La méthode level-set n'optimise que les modèles volumiques. Utilisez Densité pour optimiser un modèle 2D.",
    it: "Il metodo level-set ottimizza solo modelli solidi. Usa Densità per ottimizzare un modello 2D.",
    es: "El método level-set solo optimiza modelos sólidos. Usa Densidad para optimizar un modelo 2D.",
    pt: "O método level-set otimiza apenas modelos sólidos. Use Densidade para otimizar um modelo 2D.",
  },
  topOptStressRefusal: {
    en: "A stress limit applies to solid models only. Remove it to optimize a 2D model.",
    de: "Eine Spannungsgrenze gilt nur für Volumenmodelle. Entfernen Sie sie, um ein 2D-Modell zu optimieren.",
    fr: "Une limite de contrainte ne s'applique qu'aux modèles volumiques. Supprimez-la pour optimiser un modèle 2D.",
    it: "Un limite di tensione vale solo per modelli solidi. Rimuovilo per ottimizzare un modello 2D.",
    es: "Un límite de tensión solo se aplica a modelos sólidos. Elimínalo para optimizar un modelo 2D.",
    pt: "Um limite de tensão aplica-se apenas a modelos sólidos. Remova-o para otimizar um modelo 2D.",
  },
  studyRefusal: {
    en: "The refinement study meshes 3D models only. A 2D model is meshed in the Mesh step.",
    de: "Die Verfeinerungsstudie vernetzt nur 3D-Modelle. Ein 2D-Modell wird im Schritt Netz vernetzt.",
    fr: "L'étude de raffinement ne maille que les modèles 3D. Un modèle 2D se maille à l'étape Maillage.",
    it: "Lo studio di raffinamento genera la mesh solo di modelli 3D. Un modello 2D si mesha nel passo Mesh.",
    es: "El estudio de refinamiento solo malla modelos 3D. Un modelo 2D se malla en el paso Malla.",
    pt: "O estudo de refinamento só gera malhas de modelos 3D. Um modelo 2D é malhado na etapa Malha.",
  },
});
