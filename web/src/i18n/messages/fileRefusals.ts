// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// Why a saved analysis (.vtu) or a problem report (.zip) cannot be opened
// (KOF-470). JSON keys, VTK names and file names stay as written: they name
// what is in the file.
export const fileRefusalMessages = defineMessages({
  // A file KoFEM did not write, or is no analysis.
  notVtu: {
    en: "Not a KoFEM analysis file: expected a VTK XML UnstructuredGrid (.vtu) document",
    de: "Keine KoFEM-Analysedatei: erwartet wird ein VTK-XML-Dokument vom Typ UnstructuredGrid (.vtu)",
    fr: "Ce n'est pas un fichier d'analyse KoFEM : un document VTK XML UnstructuredGrid (.vtu) est attendu",
    it: "Non è un file di analisi KoFEM: è atteso un documento VTK XML UnstructuredGrid (.vtu)",
    es: "No es un archivo de análisis de KoFEM: se esperaba un documento VTK XML UnstructuredGrid (.vtu)",
    pt: "Não é um arquivo de análise do KoFEM: era esperado um documento VTK XML UnstructuredGrid (.vtu)",
  },
  noKofemEntry: {
    en: 'Not a KoFEM analysis file: missing the "KoFEM" FieldData entry — only .vtu files saved by KoFEM can be loaded',
    de: "Keine KoFEM-Analysedatei: der FieldData-Eintrag „KoFEM“ fehlt – nur von KoFEM gespeicherte .vtu-Dateien können geladen werden",
    fr: "Ce n'est pas un fichier d'analyse KoFEM : l'entrée FieldData « KoFEM » manque — seuls les fichiers .vtu enregistrés par KoFEM peuvent être ouverts",
    it: "Non è un file di analisi KoFEM: manca la voce FieldData «KoFEM» — si possono aprire solo i file .vtu salvati da KoFEM",
    es: "No es un archivo de análisis de KoFEM: falta la entrada FieldData «KoFEM»: solo se pueden abrir archivos .vtu guardados por KoFEM",
    pt: 'Não é um arquivo de análise do KoFEM: falta a entrada FieldData "KoFEM" — só podem ser abertos arquivos .vtu salvos pelo KoFEM',
  },
  wrongFormat: {
    en: (expected: string, got: string) =>
      `Not a KoFEM analysis file: expected format "${expected}", got "${got}"`,
    de: (expected: string, got: string) =>
      `Keine KoFEM-Analysedatei: erwartet wird das Format „${expected}“, gefunden „${got}“`,
    fr: (expected: string, got: string) =>
      `Ce n'est pas un fichier d'analyse KoFEM : format « ${expected} » attendu, « ${got} » trouvé`,
    it: (expected: string, got: string) =>
      `Non è un file di analisi KoFEM: atteso il formato «${expected}», trovato «${got}»`,
    es: (expected: string, got: string) =>
      `No es un archivo de análisis de KoFEM: se esperaba el formato «${expected}», se encontró «${got}»`,
    pt: (expected: string, got: string) =>
      `Não é um arquivo de análise do KoFEM: era esperado o formato "${expected}", encontrado "${got}"`,
  },
  unsupportedVersion: {
    en: (version: string, supported: number) =>
      `Unsupported analysis file version ${version} — this build of KoFEM supports version ${supported}`,
    de: (version: string, supported: number) =>
      `Version ${version} der Analysedatei wird nicht unterstützt – diese KoFEM-Version unterstützt Version ${supported}`,
    fr: (version: string, supported: number) =>
      `Version ${version} du fichier d'analyse non prise en charge — cette version de KoFEM prend en charge la version ${supported}`,
    it: (version: string, supported: number) =>
      `Versione ${version} del file di analisi non supportata — questa versione di KoFEM supporta la versione ${supported}`,
    es: (version: string, supported: number) =>
      `Versión ${version} del archivo de análisis no compatible: esta versión de KoFEM admite la versión ${supported}`,
    pt: (version: string, supported: number) =>
      `Versão ${version} do arquivo de análise não suportada — esta versão do KoFEM suporta a versão ${supported}`,
  },
  payloadTooShort: {
    en: "Invalid analysis file: KoFEM FieldData payload is too short",
    de: "Ungültige Analysedatei: die KoFEM-FieldData-Nutzdaten sind zu kurz",
    fr: "Fichier d'analyse invalide : les données FieldData de KoFEM sont trop courtes",
    it: "File di analisi non valido: i dati FieldData di KoFEM sono troppo corti",
    es: "Archivo de análisis no válido: los datos FieldData de KoFEM son demasiado cortos",
    pt: "Arquivo de análise inválido: os dados FieldData do KoFEM são curtos demais",
  },
  payloadHeader: {
    en: (declared: number, present: number) =>
      `Invalid analysis file: KoFEM FieldData header declares ${declared} bytes but only ${present} are present`,
    de: (declared: number, present: number) =>
      `Ungültige Analysedatei: der KoFEM-FieldData-Kopf nennt ${declared} Bytes, vorhanden sind nur ${present}`,
    fr: (declared: number, present: number) =>
      `Fichier d'analyse invalide : l'en-tête FieldData de KoFEM annonce ${declared} octets, mais seuls ${present} sont présents`,
    it: (declared: number, present: number) =>
      `File di analisi non valido: l'intestazione FieldData di KoFEM dichiara ${declared} byte, ma ne sono presenti solo ${present}`,
    es: (declared: number, present: number) =>
      `Archivo de análisis no válido: la cabecera FieldData de KoFEM declara ${declared} bytes, pero solo hay ${present}`,
    pt: (declared: number, present: number) =>
      `Arquivo de análise inválido: o cabeçalho FieldData do KoFEM declara ${declared} bytes, mas só há ${present}`,
  },
  notJson: {
    en: (detail: string) =>
      `Invalid analysis file: KoFEM FieldData is not valid JSON: ${detail}`,
    de: (detail: string) =>
      `Ungültige Analysedatei: die KoFEM-FieldData sind kein gültiges JSON: ${detail}`,
    fr: (detail: string) =>
      `Fichier d'analyse invalide : les FieldData de KoFEM ne sont pas du JSON valide : ${detail}`,
    it: (detail: string) =>
      `File di analisi non valido: i FieldData di KoFEM non sono JSON valido: ${detail}`,
    es: (detail: string) =>
      `Archivo de análisis no válido: los FieldData de KoFEM no son JSON válido: ${detail}`,
    pt: (detail: string) =>
      `Arquivo de análise inválido: os FieldData do KoFEM não são JSON válido: ${detail}`,
  },
  notObject: {
    en: "Invalid analysis file: KoFEM FieldData is not a JSON object",
    de: "Ungültige Analysedatei: die KoFEM-FieldData sind kein JSON-Objekt",
    fr: "Fichier d'analyse invalide : les FieldData de KoFEM ne sont pas un objet JSON",
    it: "File di analisi non valido: i FieldData di KoFEM non sono un oggetto JSON",
    es: "Archivo de análisis no válido: los FieldData de KoFEM no son un objeto JSON",
    pt: "Arquivo de análise inválido: os FieldData do KoFEM não são um objeto JSON",
  },
  // A JSON field and the type of what it holds instead.
  notArray: {
    en: (field: string, type: string) =>
      `Invalid analysis file: "${field}" must be an array, got ${type}`,
    de: (field: string, type: string) =>
      `Ungültige Analysedatei: „${field}“ muss ein Array sein, gefunden: ${type}`,
    fr: (field: string, type: string) =>
      `Fichier d'analyse invalide : « ${field} » doit être un tableau, trouvé : ${type}`,
    it: (field: string, type: string) =>
      `File di analisi non valido: «${field}» deve essere un array, trovato: ${type}`,
    es: (field: string, type: string) =>
      `Archivo de análisis no válido: «${field}» debe ser un array, se encontró: ${type}`,
    pt: (field: string, type: string) =>
      `Arquivo de análise inválido: "${field}" deve ser um array, encontrado: ${type}`,
  },
  supportNoName: {
    en: (id: string) => `Invalid analysis file: support ${id} has no name`,
    de: (id: string) =>
      `Ungültige Analysedatei: Lagerung ${id} hat keinen Namen`,
    fr: (id: string) =>
      `Fichier d'analyse invalide : l'appui ${id} n'a pas de nom`,
    it: (id: string) =>
      `File di analisi non valido: il vincolo ${id} non ha un nome`,
    es: (id: string) =>
      `Archivo de análisis no válido: el apoyo ${id} no tiene nombre`,
    pt: (id: string) =>
      `Arquivo de análise inválido: o apoio ${id} não tem nome`,
  },
  supportBlankName: {
    en: (id: string) => `Invalid analysis file: support ${id} has a blank name`,
    de: (id: string) =>
      `Ungültige Analysedatei: Lagerung ${id} hat einen leeren Namen`,
    fr: (id: string) =>
      `Fichier d'analyse invalide : l'appui ${id} a un nom vide`,
    it: (id: string) =>
      `File di analisi non valido: il vincolo ${id} ha un nome vuoto`,
    es: (id: string) =>
      `Archivo de análisis no válido: el apoyo ${id} tiene un nombre vacío`,
    pt: (id: string) =>
      `Arquivo de análise inválido: o apoio ${id} tem um nome vazio`,
  },
  supportValueCount: {
    en: (id: string, dofs: number, values: number) =>
      `Invalid analysis file: support ${id} holds ${dofs} directions but has ${values} ${values === 1 ? "value" : "values"}`,
    de: (id: string, dofs: number, values: number) =>
      `Ungültige Analysedatei: Lagerung ${id} hält ${dofs} Richtungen, hat aber ${values} ${values === 1 ? "Wert" : "Werte"}`,
    fr: (id: string, dofs: number, values: number) =>
      `Fichier d'analyse invalide : l'appui ${id} bloque ${dofs} directions mais a ${values} ${values === 1 ? "valeur" : "valeurs"}`,
    it: (id: string, dofs: number, values: number) =>
      `File di analisi non valido: il vincolo ${id} blocca ${dofs} direzioni ma ha ${values} ${values === 1 ? "valore" : "valori"}`,
    es: (id: string, dofs: number, values: number) =>
      `Archivo de análisis no válido: el apoyo ${id} restringe ${dofs} direcciones pero tiene ${values} ${values === 1 ? "valor" : "valores"}`,
    pt: (id: string, dofs: number, values: number) =>
      `Arquivo de análise inválido: o apoio ${id} restringe ${dofs} direções mas tem ${values} ${values === 1 ? "valor" : "valores"}`,
  },
  supportValueNotFinite: {
    en: (id: string) =>
      `Invalid analysis file: support ${id} has a value that is not a finite number`,
    de: (id: string) =>
      `Ungültige Analysedatei: Lagerung ${id} hat einen Wert, der keine endliche Zahl ist`,
    fr: (id: string) =>
      `Fichier d'analyse invalide : l'appui ${id} a une valeur qui n'est pas un nombre fini`,
    it: (id: string) =>
      `File di analisi non valido: il vincolo ${id} ha un valore che non è un numero finito`,
    es: (id: string) =>
      `Archivo de análisis no válido: el apoyo ${id} tiene un valor que no es un número finito`,
    pt: (id: string) =>
      `Arquivo de análise inválido: o apoio ${id} tem um valor que não é um número finito`,
  },
  loadNoName: {
    en: (id: string) => `Invalid analysis file: load ${id} has no name`,
    de: (id: string) => `Ungültige Analysedatei: Last ${id} hat keinen Namen`,
    fr: (id: string) =>
      `Fichier d'analyse invalide : la charge ${id} n'a pas de nom`,
    it: (id: string) =>
      `File di analisi non valido: il carico ${id} non ha un nome`,
    es: (id: string) =>
      `Archivo de análisis no válido: la carga ${id} no tiene nombre`,
    pt: (id: string) =>
      `Arquivo de análise inválido: a carga ${id} não tem nome`,
  },
  loadBlankName: {
    en: (id: string) => `Invalid analysis file: load ${id} has a blank name`,
    de: (id: string) =>
      `Ungültige Analysedatei: Last ${id} hat einen leeren Namen`,
    fr: (id: string) =>
      `Fichier d'analyse invalide : la charge ${id} a un nom vide`,
    it: (id: string) =>
      `File di analisi non valido: il carico ${id} ha un nome vuoto`,
    es: (id: string) =>
      `Archivo de análisis no válido: la carga ${id} tiene un nombre vacío`,
    pt: (id: string) =>
      `Arquivo de análise inválido: a carga ${id} tem um nome vazio`,
  },
  yieldStrength: {
    en: (id: string, value: string) =>
      `Invalid analysis file: material ${id} has the yield strength ${value}, which is not a positive number`,
    de: (id: string, value: string) =>
      `Ungültige Analysedatei: Werkstoff ${id} hat die Streckgrenze ${value}, die keine positive Zahl ist`,
    fr: (id: string, value: string) =>
      `Fichier d'analyse invalide : le matériau ${id} a la limite d'élasticité ${value}, qui n'est pas un nombre positif`,
    it: (id: string, value: string) =>
      `File di analisi non valido: il materiale ${id} ha il limite di snervamento ${value}, che non è un numero positivo`,
    es: (id: string, value: string) =>
      `Archivo de análisis no válido: el material ${id} tiene el límite elástico ${value}, que no es un número positivo`,
    pt: (id: string, value: string) =>
      `Arquivo de análise inválido: o material ${id} tem a tensão de escoamento ${value}, que não é um número positivo`,
  },
  materialLaw: {
    en: (id: string, law: string) =>
      `Invalid analysis file: material ${id} has the law ${law}; expected "neoHookean", or no law for linear elastic`,
    de: (id: string, law: string) =>
      `Ungültige Analysedatei: Werkstoff ${id} hat das Werkstoffgesetz ${law}; erwartet wird „neoHookean“ oder kein Gesetz für linear-elastisch`,
    fr: (id: string, law: string) =>
      `Fichier d'analyse invalide : le matériau ${id} a la loi ${law} ; « neoHookean » est attendu, ou aucune loi pour l'élasticité linéaire`,
    it: (id: string, law: string) =>
      `File di analisi non valido: il materiale ${id} ha la legge ${law}; è atteso «neoHookean», o nessuna legge per l'elasticità lineare`,
    es: (id: string, law: string) =>
      `Archivo de análisis no válido: el material ${id} tiene la ley ${law}; se esperaba «neoHookean», o ninguna ley para elástico lineal`,
    pt: (id: string, law: string) =>
      `Arquivo de análise inválido: o material ${id} tem a lei ${law}; era esperado "neoHookean", ou nenhuma lei para elástico linear`,
  },
  faceSizes: {
    en: 'Invalid analysis file: "faceSizes" must list entries of face ids and a size',
    de: "Ungültige Analysedatei: „faceSizes“ muss Einträge aus Flächen-IDs und einer Größe auflisten",
    fr: "Fichier d'analyse invalide : « faceSizes » doit lister des entrées d'identifiants de faces et une taille",
    it: "File di analisi non valido: «faceSizes» deve elencare voci di id di facce e una dimensione",
    es: "Archivo de análisis no válido: «faceSizes» debe listar entradas de ids de caras y un tamaño",
    pt: 'Arquivo de análise inválido: "faceSizes" deve listar entradas de ids de faces e um tamanho',
  },
  loadCases: {
    en: 'Invalid analysis file: "loadCases" must list two or more load cases with ids, names and weights, the shown one among them, and each load must name the load cases it acts in',
    de: "Ungültige Analysedatei: „loadCases“ muss mindestens zwei Lastfälle mit IDs, Namen und Gewichten auflisten, darunter den angezeigten, und jede Last muss ihre Lastfälle nennen",
    fr: "Fichier d'analyse invalide : « loadCases » doit lister au moins deux cas de charge avec ids, noms et poids, dont celui affiché, et chaque charge doit nommer ses cas de charge",
    it: "File di analisi non valido: «loadCases» deve elencare almeno due casi di carico con id, nomi e pesi, tra cui quello mostrato, e ogni carico deve indicare i propri casi di carico",
    es: "Archivo de análisis no válido: «loadCases» debe listar al menos dos casos de carga con ids, nombres y pesos, entre ellos el mostrado, y cada carga debe nombrar sus casos de carga",
    pt: 'Arquivo de análise inválido: "loadCases" deve listar pelo menos dois casos de carga com ids, nomes e pesos, entre eles o exibido, e cada carga deve indicar seus casos de carga',
  },
  resultPlots: {
    en: 'Invalid analysis file: "resultPlots" must list plots of the results the file holds, each with its field, settings and probes, and name the shown plot among them',
    de: "Ungültige Analysedatei: „resultPlots“ muss Darstellungen der Ergebnisse der Datei auflisten, jede mit Feld, Einstellungen und Messpunkten, und die angezeigte unter ihnen nennen",
    fr: "Fichier d'analyse invalide : « resultPlots » doit lister des tracés des résultats du fichier, chacun avec son champ, ses réglages et ses sondes, et nommer le tracé affiché parmi eux",
    it: "File di analisi non valido: «resultPlots» deve elencare grafici dei risultati del file, ciascuno con campo, impostazioni e sonde, e indicare tra essi quello mostrato",
    es: "Archivo de análisis no válido: «resultPlots» debe listar gráficos de los resultados del archivo, cada uno con su campo, ajustes y sondas, y nombrar entre ellos el mostrado",
    pt: 'Arquivo de análise inválido: "resultPlots" deve listar gráficos dos resultados do arquivo, cada um com seu campo, ajustes e sondas, e indicar entre eles o exibido',
  },
  topOptRun: {
    en: 'Invalid analysis file: "topOptRun" must hold the optimization\'s convergence, iterations and history',
    de: "Ungültige Analysedatei: „topOptRun“ muss Konvergenz, Iterationen und Verlauf der Optimierung enthalten",
    fr: "Fichier d'analyse invalide : « topOptRun » doit contenir la convergence, les itérations et l'historique de l'optimisation",
    it: "File di analisi non valido: «topOptRun» deve contenere convergenza, iterazioni e cronologia dell'ottimizzazione",
    es: "Archivo de análisis no válido: «topOptRun» debe contener la convergencia, las iteraciones y el historial de la optimización",
    pt: 'Arquivo de análise inválido: "topOptRun" deve conter a convergência, as iterações e o histórico da otimização',
  },
  cadFaces: {
    en: 'Invalid analysis file: "cadFaces" must list each CAD face with its kind, area and direction',
    de: "Ungültige Analysedatei: „cadFaces“ muss jede CAD-Fläche mit Art, Fläche und Richtung auflisten",
    fr: "Fichier d'analyse invalide : « cadFaces » doit lister chaque face CAO avec son type, son aire et sa direction",
    it: "File di analisi non valido: «cadFaces» deve elencare ogni faccia CAD con tipo, area e direzione",
    es: "Archivo de análisis no válido: «cadFaces» debe listar cada cara CAD con su tipo, área y dirección",
    pt: 'Arquivo de análise inválido: "cadFaces" deve listar cada face CAD com seu tipo, área e direção',
  },
  meshSizes: {
    en: 'Invalid analysis file: "meshSizes" must hold max, min, regions and faces sizes',
    de: "Ungültige Analysedatei: „meshSizes“ muss die Größen max, min, regions und faces enthalten",
    fr: "Fichier d'analyse invalide : « meshSizes » doit contenir les tailles max, min, regions et faces",
    it: "File di analisi non valido: «meshSizes» deve contenere le dimensioni max, min, regions e faces",
    es: "Archivo de análisis no válido: «meshSizes» debe contener los tamaños max, min, regions y faces",
    pt: 'Arquivo de análise inválido: "meshSizes" deve conter os tamanhos max, min, regions e faces',
  },
  largeDeformation: {
    en: (max: number) =>
      `Invalid analysis file: "largeDeformation" must give its load increments, a whole number from 1 to ${max}`,
    de: (max: number) =>
      `Ungültige Analysedatei: „largeDeformation“ muss seine Laststufen angeben, eine ganze Zahl von 1 bis ${max}`,
    fr: (max: number) =>
      `Fichier d'analyse invalide : « largeDeformation » doit indiquer ses incréments de charge, un nombre entier de 1 à ${max}`,
    it: (max: number) =>
      `File di analisi non valido: «largeDeformation» deve indicare i suoi incrementi di carico, un numero intero da 1 a ${max}`,
    es: (max: number) =>
      `Archivo de análisis no válido: «largeDeformation» debe indicar sus incrementos de carga, un número entero de 1 a ${max}`,
    pt: (max: number) =>
      `Arquivo de análise inválido: "largeDeformation" deve indicar seus incrementos de carga, um número inteiro de 1 a ${max}`,
  },
  contactGeneral: {
    en: 'Invalid analysis file: the contact result\'s "general" must hold the limit, the interface, pair and round counts, the overlaps and the narrow gaps',
    de: "Ungültige Analysedatei: „general“ im Kontaktergebnis muss die Grenze, die Anzahlen der Kontaktflächen, Paare und Runden, die Überlappungen und die schmalen Spalte enthalten",
    fr: "Fichier d'analyse invalide : « general » du résultat de contact doit contenir la limite, le nombre d'interfaces, de paires et de passes, les chevauchements et les jeux étroits",
    it: "File di analisi non valido: «general» del risultato di contatto deve contenere il limite, il numero di interfacce, coppie e passate, le sovrapposizioni e le fessure strette",
    es: "Archivo de análisis no válido: «general» del resultado de contacto debe contener el límite, el número de interfaces, pares y pasadas, los solapes y las holguras estrechas",
    pt: 'Arquivo de análise inválido: "general" do resultado de contato deve conter o limite, o número de interfaces, pares e passadas, as sobreposições e as folgas estreitas',
  },
  contactStabilisation: {
    en: "Invalid analysis file: the contact result's \"stabilisation\" must name a node of the mesh, and a share of its body's load within the limit",
    de: "Ungültige Analysedatei: „stabilisation“ im Kontaktergebnis muss einen Knoten des Netzes nennen und einen Anteil an der Last seines Körpers innerhalb der Grenze",
    fr: "Fichier d'analyse invalide : « stabilisation » du résultat de contact doit nommer un nœud du maillage et une part de la charge de son corps dans la limite",
    it: "File di analisi non valido: «stabilisation» del risultato di contatto deve indicare un nodo della mesh e una quota del carico del suo corpo entro il limite",
    es: "Archivo de análisis no válido: «stabilisation» del resultado de contacto debe nombrar un nodo de la malla y una parte de la carga de su cuerpo dentro del límite",
    pt: 'Arquivo de análise inválido: "stabilisation" do resultado de contato deve indicar um nó da malha e uma parcela da carga do seu corpo dentro do limite',
  },
  generalContact: {
    en: 'Invalid analysis file: "generalContact" must give its search limit, a positive length or null, and a "sliding" of "finite" or none for small sliding',
    de: "Ungültige Analysedatei: „generalContact“ muss seine Suchgrenze angeben, eine positive Länge oder null, und als „sliding“ „finite“ oder für kleines Gleiten nichts",
    fr: "Fichier d'analyse invalide : « generalContact » doit indiquer sa limite de recherche, une longueur positive ou null, et pour « sliding » « finite », ou rien pour le petit glissement",
    it: "File di analisi non valido: «generalContact» deve indicare il suo limite di ricerca, una lunghezza positiva o null, e come «sliding» «finite», o niente per lo scorrimento piccolo",
    es: "Archivo de análisis no válido: «generalContact» debe indicar su límite de búsqueda, una longitud positiva o null, y como «sliding» «finite», o nada para deslizamiento pequeño",
    pt: 'Arquivo de análise inválido: "generalContact" deve indicar seu limite de busca, um comprimento positivo ou null, e como "sliding" "finite", ou nada para deslizamento pequeno',
  },
  contactSliding: {
    en: (contact: number) =>
      `Invalid analysis file: contact ${contact} must be an object whose "sliding" is "finite", or left out for small sliding`,
    de: (contact: number) =>
      `Ungültige Analysedatei: Kontakt ${contact} muss ein Objekt sein, dessen „sliding“ „finite“ ist oder für kleines Gleiten fehlt`,
    fr: (contact: number) =>
      `Fichier d'analyse invalide : le contact ${contact} doit être un objet dont « sliding » vaut « finite », ou est omis pour le petit glissement`,
    it: (contact: number) =>
      `File di analisi non valido: il contatto ${contact} deve essere un oggetto il cui «sliding» è «finite», oppure manca per lo scorrimento piccolo`,
    es: (contact: number) =>
      `Archivo de análisis no válido: el contacto ${contact} debe ser un objeto cuyo «sliding» sea «finite», u omitirse para deslizamiento pequeño`,
    pt: (contact: number) =>
      `Arquivo de análise inválido: o contato ${contact} deve ser um objeto cujo "sliding" seja "finite", ou omitido para deslizamento pequeno`,
  },
  planeMesh: {
    en: 'Invalid analysis file: "planeMesh" must be { bodyIds, bases, frame: { origin, u, v, normal }, edges: [{ a, b, face }] }',
    de: "Ungültige Analysedatei: „planeMesh“ muss { bodyIds, bases, frame: { origin, u, v, normal }, edges: [{ a, b, face }] } sein",
    fr: "Fichier d'analyse invalide : « planeMesh » doit être { bodyIds, bases, frame: { origin, u, v, normal }, edges: [{ a, b, face }] }",
    it: "File di analisi non valido: «planeMesh» deve essere { bodyIds, bases, frame: { origin, u, v, normal }, edges: [{ a, b, face }] }",
    es: "Archivo de análisis no válido: «planeMesh» debe ser { bodyIds, bases, frame: { origin, u, v, normal }, edges: [{ a, b, face }] }",
    pt: 'Arquivo de análise inválido: "planeMesh" deve ser { bodyIds, bases, frame: { origin, u, v, normal }, edges: [{ a, b, face }] }',
  },
  beamBody: {
    en: (body: number) =>
      `Invalid analysis file: the beam body of property ${body} must be { startFace, endFace, start, end, direction, length, sectionSize, sectionVertices, sectionTriangles }`,
    de: (body: number) =>
      `Ungültige Analysedatei: Der Balkenkörper von Eigenschaft ${body} muss { startFace, endFace, start, end, direction, length, sectionSize, sectionVertices, sectionTriangles } sein`,
    fr: (body: number) =>
      `Fichier d'analyse invalide : le corps poutre de la propriété ${body} doit être { startFace, endFace, start, end, direction, length, sectionSize, sectionVertices, sectionTriangles }`,
    it: (body: number) =>
      `File di analisi non valido: il corpo trave della proprietà ${body} deve essere { startFace, endFace, start, end, direction, length, sectionSize, sectionVertices, sectionTriangles }`,
    es: (body: number) =>
      `Archivo de análisis no válido: el cuerpo viga de la propiedad ${body} debe ser { startFace, endFace, start, end, direction, length, sectionSize, sectionVertices, sectionTriangles }`,
    pt: (body: number) =>
      `Arquivo de análise inválido: o corpo de viga da propriedade ${body} deve ser { startFace, endFace, start, end, direction, length, sectionSize, sectionVertices, sectionTriangles }`,
  },
  planeMeshBody: {
    en: (body: number) =>
      `Invalid analysis file: the 2D mesh of body ${body} needs that body to be 2D, with a basis`,
    de: (body: number) =>
      `Ungültige Analysedatei: das 2D-Netz von Körper ${body} verlangt, dass dieser Körper 2D ist und eine Basis hat`,
    fr: (body: number) =>
      `Fichier d'analyse invalide : le maillage 2D du corps ${body} exige que ce corps soit 2D, avec une base`,
    it: (body: number) =>
      `File di analisi non valido: la mesh 2D del corpo ${body} richiede che quel corpo sia 2D, con una base`,
    es: (body: number) =>
      `Archivo de análisis no válido: la malla 2D del cuerpo ${body} requiere que ese cuerpo sea 2D, con una base`,
    pt: (body: number) =>
      `Arquivo de análise inválido: a malha 2D do corpo ${body} exige que esse corpo seja 2D, com uma base`,
  },
  planeResult: {
    en: (got: string) =>
      `Invalid analysis file: "planeResult.idealisation" must be "plane_stress" or "plane_strain", got ${got}`,
    de: (got: string) =>
      `Ungültige Analysedatei: „planeResult.idealisation“ muss „plane_stress“ oder „plane_strain“ sein, gefunden: ${got}`,
    fr: (got: string) =>
      `Fichier d'analyse invalide : « planeResult.idealisation » doit être « plane_stress » ou « plane_strain », trouvé : ${got}`,
    it: (got: string) =>
      `File di analisi non valido: «planeResult.idealisation» deve essere «plane_stress» o «plane_strain», trovato: ${got}`,
    es: (got: string) =>
      `Archivo de análisis no válido: «planeResult.idealisation» debe ser «plane_stress» o «plane_strain», se encontró: ${got}`,
    pt: (got: string) =>
      `Arquivo de análise inválido: "planeResult.idealisation" deve ser "plane_stress" ou "plane_strain", encontrado: ${got}`,
  },
  temperature: {
    en: (got: string) =>
      `Invalid analysis file: "temperature" must be null or { formula: "…" }, got ${got}`,
    de: (got: string) =>
      `Ungültige Analysedatei: „temperature“ muss null oder { formula: "…" } sein, gefunden: ${got}`,
    fr: (got: string) =>
      `Fichier d'analyse invalide : « temperature » doit être null ou { formula: "…" }, trouvé : ${got}`,
    it: (got: string) =>
      `File di analisi non valido: «temperature» deve essere null o { formula: "…" }, trovato: ${got}`,
    es: (got: string) =>
      `Archivo de análisis no válido: «temperature» debe ser null o { formula: "…" }, se encontró: ${got}`,
    pt: (got: string) =>
      `Arquivo de análise inválido: "temperature" deve ser null ou { formula: "…" }, encontrado: ${got}`,
  },
  acceleration: {
    en: (got: string) =>
      `Invalid analysis file: "acceleration" must be null or { atOrigin: [3], gradient: [9] }, got ${got}`,
    de: (got: string) =>
      `Ungültige Analysedatei: „acceleration“ muss null oder { atOrigin: [3], gradient: [9] } sein, gefunden: ${got}`,
    fr: (got: string) =>
      `Fichier d'analyse invalide : « acceleration » doit être null ou { atOrigin: [3], gradient: [9] }, trouvé : ${got}`,
    it: (got: string) =>
      `File di analisi non valido: «acceleration» deve essere null o { atOrigin: [3], gradient: [9] }, trovato: ${got}`,
    es: (got: string) =>
      `Archivo de análisis no válido: «acceleration» debe ser null o { atOrigin: [3], gradient: [9] }, se encontró: ${got}`,
    pt: (got: string) =>
      `Arquivo de análise inválido: "acceleration" deve ser null ou { atOrigin: [3], gradient: [9] }, encontrado: ${got}`,
  },
  topOptNotObject: {
    en: (type: string) =>
      `Invalid analysis file: "topOpt" must be an object, got ${type}`,
    de: (type: string) =>
      `Ungültige Analysedatei: „topOpt“ muss ein Objekt sein, gefunden: ${type}`,
    fr: (type: string) =>
      `Fichier d'analyse invalide : « topOpt » doit être un objet, trouvé : ${type}`,
    it: (type: string) =>
      `File di analisi non valido: «topOpt» deve essere un oggetto, trovato: ${type}`,
    es: (type: string) =>
      `Archivo de análisis no válido: «topOpt» debe ser un objeto, se encontró: ${type}`,
    pt: (type: string) =>
      `Arquivo de análise inválido: "topOpt" deve ser um objeto, encontrado: ${type}`,
  },
  topOptMethod: {
    en: (method: string) =>
      `Invalid analysis file: unknown topOpt method "${method}"`,
    de: (method: string) =>
      `Ungültige Analysedatei: unbekannte topOpt-Methode „${method}“`,
    fr: (method: string) =>
      `Fichier d'analyse invalide : méthode topOpt inconnue « ${method} »`,
    it: (method: string) =>
      `File di analisi non valido: metodo topOpt sconosciuto «${method}»`,
    es: (method: string) =>
      `Archivo de análisis no válido: método topOpt desconocido «${method}»`,
    pt: (method: string) =>
      `Arquivo de análise inválido: método topOpt desconhecido "${method}"`,
  },
  topOptObjective: {
    en: (objective: string) =>
      `Invalid analysis file: unknown topOpt objective "${objective}"`,
    de: (objective: string) =>
      `Ungültige Analysedatei: unbekanntes topOpt-Ziel „${objective}“`,
    fr: (objective: string) =>
      `Fichier d'analyse invalide : objectif topOpt inconnu « ${objective} »`,
    it: (objective: string) =>
      `File di analisi non valido: obiettivo topOpt sconosciuto «${objective}»`,
    es: (objective: string) =>
      `Archivo de análisis no válido: objetivo topOpt desconocido «${objective}»`,
    pt: (objective: string) =>
      `Arquivo de análise inválido: objetivo topOpt desconhecido "${objective}"`,
  },
  topOptString: {
    en: (field: string, type: string) =>
      `Invalid analysis file: topOpt.${field} must be a string, got ${type}`,
    de: (field: string, type: string) =>
      `Ungültige Analysedatei: topOpt.${field} muss ein String sein, gefunden: ${type}`,
    fr: (field: string, type: string) =>
      `Fichier d'analyse invalide : topOpt.${field} doit être une chaîne, trouvé : ${type}`,
    it: (field: string, type: string) =>
      `File di analisi non valido: topOpt.${field} deve essere una stringa, trovato: ${type}`,
    es: (field: string, type: string) =>
      `Archivo de análisis no válido: topOpt.${field} debe ser una cadena, se encontró: ${type}`,
    pt: (field: string, type: string) =>
      `Arquivo de análise inválido: topOpt.${field} deve ser uma string, encontrado: ${type}`,
  },
  topOptBoolean: {
    en: (field: string, type: string) =>
      `Invalid analysis file: topOpt.${field} must be a boolean, got ${type}`,
    de: (field: string, type: string) =>
      `Ungültige Analysedatei: topOpt.${field} muss ein Boolean sein, gefunden: ${type}`,
    fr: (field: string, type: string) =>
      `Fichier d'analyse invalide : topOpt.${field} doit être un booléen, trouvé : ${type}`,
    it: (field: string, type: string) =>
      `File di analisi non valido: topOpt.${field} deve essere un booleano, trovato: ${type}`,
    es: (field: string, type: string) =>
      `Archivo de análisis no válido: topOpt.${field} debe ser un booleano, se encontró: ${type}`,
    pt: (field: string, type: string) =>
      `Arquivo de análise inválido: topOpt.${field} deve ser um booleano, encontrado: ${type}`,
  },
  topOptAggregation: {
    en: (aggregation: string) =>
      `Invalid analysis file: unknown topOpt.stressAggregation "${aggregation}"`,
    de: (aggregation: string) =>
      `Ungültige Analysedatei: unbekannte topOpt.stressAggregation „${aggregation}“`,
    fr: (aggregation: string) =>
      `Fichier d'analyse invalide : topOpt.stressAggregation inconnue « ${aggregation} »`,
    it: (aggregation: string) =>
      `File di analisi non valido: topOpt.stressAggregation sconosciuta «${aggregation}»`,
    es: (aggregation: string) =>
      `Archivo de análisis no válido: topOpt.stressAggregation desconocida «${aggregation}»`,
    pt: (aggregation: string) =>
      `Arquivo de análise inválido: topOpt.stressAggregation desconhecida "${aggregation}"`,
  },
  elementOrder: {
    en: (got: string) =>
      `Invalid analysis file: "elementOrder" must be 1 or 2, got ${got}`,
    de: (got: string) =>
      `Ungültige Analysedatei: „elementOrder“ muss 1 oder 2 sein, gefunden: ${got}`,
    fr: (got: string) =>
      `Fichier d'analyse invalide : « elementOrder » doit être 1 ou 2, trouvé : ${got}`,
    it: (got: string) =>
      `File di analisi non valido: «elementOrder» deve essere 1 o 2, trovato: ${got}`,
    es: (got: string) =>
      `Archivo de análisis no válido: «elementOrder» debe ser 1 o 2, se encontró: ${got}`,
    pt: (got: string) =>
      `Arquivo de análise inválido: "elementOrder" deve ser 1 ou 2, encontrado: ${got}`,
  },
  modelName: {
    en: 'Invalid analysis file: "modelName" must be a string',
    de: "Ungültige Analysedatei: „modelName“ muss ein String sein",
    fr: "Fichier d'analyse invalide : « modelName » doit être une chaîne",
    it: "File di analisi non valido: «modelName» deve essere una stringa",
    es: "Archivo de análisis no válido: «modelName» debe ser una cadena",
    pt: 'Arquivo de análise inválido: "modelName" deve ser uma string',
  },
  unknownMode: {
    en: (mode: string) => `Invalid analysis file: unknown mode "${mode}"`,
    de: (mode: string) => `Ungültige Analysedatei: unbekannter Modus „${mode}“`,
    fr: (mode: string) =>
      `Fichier d'analyse invalide : mode inconnu « ${mode} »`,
    it: (mode: string) =>
      `File di analisi non valido: modalità sconosciuta «${mode}»`,
    es: (mode: string) =>
      `Archivo de análisis no válido: modo desconocido «${mode}»`,
    pt: (mode: string) =>
      `Arquivo de análise inválido: modo desconhecido "${mode}"`,
  },
  unknownViewRepr: {
    en: (view: string) => `Invalid analysis file: unknown viewRepr "${view}"`,
    de: (view: string) =>
      `Ungültige Analysedatei: unbekannte viewRepr „${view}“`,
    fr: (view: string) =>
      `Fichier d'analyse invalide : viewRepr inconnue « ${view} »`,
    it: (view: string) =>
      `File di analisi non valido: viewRepr sconosciuta «${view}»`,
    es: (view: string) =>
      `Archivo de análisis no válido: viewRepr desconocida «${view}»`,
    pt: (view: string) =>
      `Arquivo de análise inválido: viewRepr desconhecida "${view}"`,
  },
  unknownResultType: {
    en: (type: string) => `Invalid analysis file: unknown resultType "${type}"`,
    de: (type: string) =>
      `Ungültige Analysedatei: unbekannter resultType „${type}“`,
    fr: (type: string) =>
      `Fichier d'analyse invalide : resultType inconnu « ${type} »`,
    it: (type: string) =>
      `File di analisi non valido: resultType sconosciuto «${type}»`,
    es: (type: string) =>
      `Archivo de análisis no válido: resultType desconocido «${type}»`,
    pt: (type: string) =>
      `Arquivo de análise inválido: resultType desconhecido "${type}"`,
  },
  unknownElementType: {
    en: (type: string) =>
      `Invalid analysis file: unknown element type "${type}"`,
    de: (type: string) =>
      `Ungültige Analysedatei: unbekannter Elementtyp „${type}“`,
    fr: (type: string) =>
      `Fichier d'analyse invalide : type d'élément inconnu « ${type} »`,
    it: (type: string) =>
      `File di analisi non valido: tipo di elemento sconosciuto «${type}»`,
    es: (type: string) =>
      `Archivo de análisis no válido: tipo de elemento desconocido «${type}»`,
    pt: (type: string) =>
      `Arquivo de análise inválido: tipo de elemento desconhecido "${type}"`,
  },
  noPiece: {
    en: "Invalid analysis file: missing <Piece> with NumberOfPoints / NumberOfCells",
    de: "Ungültige Analysedatei: <Piece> mit NumberOfPoints / NumberOfCells fehlt",
    fr: "Fichier d'analyse invalide : <Piece> avec NumberOfPoints / NumberOfCells manquant",
    it: "File di analisi non valido: manca <Piece> con NumberOfPoints / NumberOfCells",
    es: "Archivo de análisis no válido: falta <Piece> con NumberOfPoints / NumberOfCells",
    pt: "Arquivo de análise inválido: falta <Piece> com NumberOfPoints / NumberOfCells",
  },
  missingDataArray: {
    en: (name: string) => `Invalid analysis file: missing DataArray "${name}"`,
    de: (name: string) => `Ungültige Analysedatei: DataArray „${name}“ fehlt`,
    fr: (name: string) =>
      `Fichier d'analyse invalide : DataArray « ${name} » manquant`,
    it: (name: string) =>
      `File di analisi non valido: manca il DataArray «${name}»`,
    es: (name: string) =>
      `Archivo de análisis no válido: falta el DataArray «${name}»`,
    pt: (name: string) =>
      `Arquivo de análise inválido: falta o DataArray "${name}"`,
  },
  nonNumeric: {
    en: (token: string, array: string) =>
      `Invalid analysis file: non-numeric value "${token}" in "${array}"`,
    de: (token: string, array: string) =>
      `Ungültige Analysedatei: nicht numerischer Wert „${token}“ in „${array}“`,
    fr: (token: string, array: string) =>
      `Fichier d'analyse invalide : valeur non numérique « ${token} » dans « ${array} »`,
    it: (token: string, array: string) =>
      `File di analisi non valido: valore non numerico «${token}» in «${array}»`,
    es: (token: string, array: string) =>
      `Archivo de análisis no válido: valor no numérico «${token}» en «${array}»`,
    pt: (token: string, array: string) =>
      `Arquivo de análise inválido: valor não numérico "${token}" em "${array}"`,
  },
  wrongLength: {
    en: (array: string, actual: number, expected: number) =>
      `Invalid analysis file: "${array}" has ${actual} values, expected ${expected}`,
    de: (array: string, actual: number, expected: number) =>
      `Ungültige Analysedatei: „${array}“ hat ${actual} Werte, erwartet ${expected}`,
    fr: (array: string, actual: number, expected: number) =>
      `Fichier d'analyse invalide : « ${array} » a ${actual} valeurs, ${expected} attendues`,
    it: (array: string, actual: number, expected: number) =>
      `File di analisi non valido: «${array}» ha ${actual} valori, attesi ${expected}`,
    es: (array: string, actual: number, expected: number) =>
      `Archivo de análisis no válido: «${array}» tiene ${actual} valores, se esperaban ${expected}`,
    pt: (array: string, actual: number, expected: number) =>
      `Arquivo de análise inválido: "${array}" tem ${actual} valores, eram esperados ${expected}`,
  },
  cellOffset: {
    en: (cell: number, offset: number, length: number) =>
      `Invalid analysis file: cell ${cell} has offset ${offset} outside the connectivity array (length ${length})`,
    de: (cell: number, offset: number, length: number) =>
      `Ungültige Analysedatei: Zelle ${cell} hat den Offset ${offset} außerhalb des Connectivity-Arrays (Länge ${length})`,
    fr: (cell: number, offset: number, length: number) =>
      `Fichier d'analyse invalide : la cellule ${cell} a le décalage ${offset} hors du tableau connectivity (longueur ${length})`,
    it: (cell: number, offset: number, length: number) =>
      `File di analisi non valido: la cella ${cell} ha l'offset ${offset} fuori dall'array connectivity (lunghezza ${length})`,
    es: (cell: number, offset: number, length: number) =>
      `Archivo de análisis no válido: la celda ${cell} tiene el desplazamiento ${offset} fuera del array connectivity (longitud ${length})`,
    pt: (cell: number, offset: number, length: number) =>
      `Arquivo de análise inválido: a célula ${cell} tem o deslocamento ${offset} fora do array connectivity (comprimento ${length})`,
  },
  cellPoint: {
    en: (cell: number, index: number, points: number) =>
      `Invalid analysis file: cell ${cell} references point index ${index}, but the file has ${points} points`,
    de: (cell: number, index: number, points: number) =>
      `Ungültige Analysedatei: Zelle ${cell} verweist auf den Punktindex ${index}, die Datei hat aber ${points} Punkte`,
    fr: (cell: number, index: number, points: number) =>
      `Fichier d'analyse invalide : la cellule ${cell} référence l'indice de point ${index}, mais le fichier a ${points} points`,
    it: (cell: number, index: number, points: number) =>
      `File di analisi non valido: la cella ${cell} fa riferimento all'indice di punto ${index}, ma il file ha ${points} punti`,
    es: (cell: number, index: number, points: number) =>
      `Archivo de análisis no válido: la celda ${cell} hace referencia al índice de punto ${index}, pero el archivo tiene ${points} puntos`,
    pt: (cell: number, index: number, points: number) =>
      `Arquivo de análise inválido: a célula ${cell} referencia o índice de ponto ${index}, mas o arquivo tem ${points} pontos`,
  },
  contactNotObject: {
    en: "Invalid analysis file: the contact result is not an object",
    de: "Ungültige Analysedatei: das Kontaktergebnis ist kein Objekt",
    fr: "Fichier d'analyse invalide : le résultat de contact n'est pas un objet",
    it: "File di analisi non valido: il risultato di contatto non è un oggetto",
    es: "Archivo de análisis no válido: el resultado de contacto no es un objeto",
    pt: "Arquivo de análise inválido: o resultado de contato não é um objeto",
  },
  contactNoList: {
    en: (list: string) =>
      `Invalid analysis file: the contact result has no list of numbers "${list}"`,
    de: (list: string) =>
      `Ungültige Analysedatei: das Kontaktergebnis hat keine Zahlenliste „${list}“`,
    fr: (list: string) =>
      `Fichier d'analyse invalide : le résultat de contact n'a pas de liste de nombres « ${list} »`,
    it: (list: string) =>
      `File di analisi non valido: il risultato di contatto non ha una lista di numeri «${list}»`,
    es: (list: string) =>
      `Archivo de análisis no válido: el resultado de contacto no tiene una lista de números «${list}»`,
    pt: (list: string) =>
      `Arquivo de análise inválido: o resultado de contato não tem uma lista de números "${list}"`,
  },
  contactLength: {
    en: (count: number, list: string, nodes: number) =>
      `Invalid analysis file: the contact result has ${count} ${list} for ${nodes} nodes`,
    de: (count: number, list: string, nodes: number) =>
      `Ungültige Analysedatei: das Kontaktergebnis hat ${count} ${list} für ${nodes} Knoten`,
    fr: (count: number, list: string, nodes: number) =>
      `Fichier d'analyse invalide : le résultat de contact a ${count} ${list} pour ${nodes} nœuds`,
    it: (count: number, list: string, nodes: number) =>
      `File di analisi non valido: il risultato di contatto ha ${count} ${list} per ${nodes} nodi`,
    es: (count: number, list: string, nodes: number) =>
      `Archivo de análisis no válido: el resultado de contacto tiene ${count} ${list} para ${nodes} nodos`,
    pt: (count: number, list: string, nodes: number) =>
      `Arquivo de análise inválido: o resultado de contato tem ${count} ${list} para ${nodes} nós`,
  },
  contactUnknownNode: {
    en: (node: number) =>
      `Invalid analysis file: the contact result names node ${node}, which the mesh does not have`,
    de: (node: number) =>
      `Ungültige Analysedatei: das Kontaktergebnis nennt Knoten ${node}, den das Netz nicht hat`,
    fr: (node: number) =>
      `Fichier d'analyse invalide : le résultat de contact cite le nœud ${node}, que le maillage n'a pas`,
    it: (node: number) =>
      `File di analisi non valido: il risultato di contatto nomina il nodo ${node}, che la mesh non ha`,
    es: (node: number) =>
      `Archivo de análisis no válido: el resultado de contacto nombra el nodo ${node}, que la malla no tiene`,
    pt: (node: number) =>
      `Arquivo de análise inválido: o resultado de contato cita o nó ${node}, que a malha não tem`,
  },
  contactClosed: {
    en: "Invalid analysis file: the contact result marks a node touching with a value other than 0 or 1",
    de: "Ungültige Analysedatei: das Kontaktergebnis kennzeichnet einen berührenden Knoten mit einem anderen Wert als 0 oder 1",
    fr: "Fichier d'analyse invalide : le résultat de contact marque un nœud en contact avec une valeur autre que 0 ou 1",
    it: "File di analisi non valido: il risultato di contatto segna un nodo a contatto con un valore diverso da 0 o 1",
    es: "Archivo de análisis no válido: el resultado de contacto marca un nodo en contacto con un valor distinto de 0 o 1",
    pt: "Arquivo de análise inválido: o resultado de contato marca um nó em contato com um valor diferente de 0 ou 1",
  },
  contactIndex: {
    en: "Invalid analysis file: the contact result names a contact for a node that is not a whole number of 0 or more",
    de: "Ungültige Analysedatei: das Kontaktergebnis nennt für einen Knoten einen Kontakt, der keine ganze Zahl ab 0 ist",
    fr: "Fichier d'analyse invalide : le résultat de contact attribue à un nœud un contact qui n'est pas un entier positif ou nul",
    it: "File di analisi non valido: il risultato di contatto assegna a un nodo un contatto che non è un numero intero da 0 in su",
    es: "Archivo de análisis no válido: el resultado de contacto asigna a un nodo un contacto que no es un número entero de 0 o más",
    pt: "Arquivo de análise inválido: o resultado de contato atribui a um nó um contato que não é um número inteiro de 0 ou mais",
  },
  contactNoForce: {
    en: "Invalid analysis file: the contact result has no force or iteration count",
    de: "Ungültige Analysedatei: das Kontaktergebnis hat keine Kraft oder Iterationszahl",
    fr: "Fichier d'analyse invalide : le résultat de contact n'a pas de force ni de nombre d'itérations",
    it: "File di analisi non valido: il risultato di contatto non ha forza né numero di iterazioni",
    es: "Archivo de análisis no válido: el resultado de contacto no tiene fuerza ni número de iteraciones",
    pt: "Arquivo de análise inválido: o resultado de contato não tem força nem número de iterações",
  },
  interfacesNoCadIds: {
    en: "Invalid analysis file: it lists interfaces, but its geometry carries no CAD face ids to locate them",
    de: "Ungültige Analysedatei: sie listet Kontaktflächen auf, ihre Geometrie hat aber keine CAD-Flächen-IDs, um sie zu finden",
    fr: "Fichier d'analyse invalide : il liste des interfaces, mais sa géométrie n'a pas d'identifiants de faces CAO pour les situer",
    it: "File di analisi non valido: elenca interfacce, ma la sua geometria non ha id di facce CAD per individuarle",
    es: "Archivo de análisis no válido: enumera interfaces, pero su geometría no tiene ids de caras CAD para ubicarlas",
    pt: "Arquivo de análise inválido: lista interfaces, mas sua geometria não tem ids de faces CAD para localizá-las",
  },
  interfaceCount: {
    en: (saved: number, found: number) =>
      `Invalid analysis file: it lists ${saved} interface(s), but its geometry has ${found}`,
    de: (saved: number, found: number) =>
      `Ungültige Analysedatei: sie listet ${saved} Kontaktfläche(n) auf, ihre Geometrie hat aber ${found}`,
    fr: (saved: number, found: number) =>
      `Fichier d'analyse invalide : il liste ${saved} interface(s), mais sa géométrie en a ${found}`,
    it: (saved: number, found: number) =>
      `File di analisi non valido: elenca ${saved} interfaccia/e, ma la sua geometria ne ha ${found}`,
    es: (saved: number, found: number) =>
      `Archivo de análisis no válido: enumera ${saved} interfaz/interfaces, pero su geometría tiene ${found}`,
    pt: (saved: number, found: number) =>
      `Arquivo de análise inválido: lista ${saved} interface(s), mas sua geometria tem ${found}`,
  },
  interfaceNotObject: {
    en: (n: number) => `Invalid analysis file: interface ${n} is not an object`,
    de: (n: number) =>
      `Ungültige Analysedatei: Kontaktfläche ${n} ist kein Objekt`,
    fr: (n: number) =>
      `Fichier d'analyse invalide : l'interface ${n} n'est pas un objet`,
    it: (n: number) =>
      `File di analisi non valido: l'interfaccia ${n} non è un oggetto`,
    es: (n: number) =>
      `Archivo de análisis no válido: la interfaz ${n} no es un objeto`,
    pt: (n: number) =>
      `Arquivo de análise inválido: a interface ${n} não é um objeto`,
  },
  interfaceMismatch: {
    en: (n: number, solidA: number, solidB: number, faces: string) =>
      `Invalid analysis file: interface ${n} does not match the geometry (expected solids ${solidA} ↔ ${solidB} on faces ${faces})`,
    de: (n: number, solidA: number, solidB: number, faces: string) =>
      `Ungültige Analysedatei: Kontaktfläche ${n} passt nicht zur Geometrie (erwartet: Körper ${solidA} ↔ ${solidB} auf den Flächen ${faces})`,
    fr: (n: number, solidA: number, solidB: number, faces: string) =>
      `Fichier d'analyse invalide : l'interface ${n} ne correspond pas à la géométrie (attendu : solides ${solidA} ↔ ${solidB} sur les faces ${faces})`,
    it: (n: number, solidA: number, solidB: number, faces: string) =>
      `File di analisi non valido: l'interfaccia ${n} non corrisponde alla geometria (attesi i solidi ${solidA} ↔ ${solidB} sulle facce ${faces})`,
    es: (n: number, solidA: number, solidB: number, faces: string) =>
      `Archivo de análisis no válido: la interfaz ${n} no coincide con la geometría (se esperaban los sólidos ${solidA} ↔ ${solidB} en las caras ${faces})`,
    pt: (n: number, solidA: number, solidB: number, faces: string) =>
      `Arquivo de análise inválido: a interface ${n} não corresponde à geometria (esperados os sólidos ${solidA} ↔ ${solidB} nas faces ${faces})`,
  },
  meshRemovedInterfaceUnknown: {
    en: (id: string) =>
      `Invalid analysis file: the mesh is opened at interface ${id}, which the file does not list as removed`,
    de: (id: string) =>
      `Ungültige Analysedatei: Das Netz ist an Kontaktfläche ${id} getrennt, die die Datei nicht als entfernt führt`,
    fr: (id: string) =>
      `Fichier d'analyse invalide : le maillage est ouvert à l'interface ${id}, que le fichier n'indique pas comme supprimée`,
    it: (id: string) =>
      `File di analisi non valido: la mesh è aperta all'interfaccia ${id}, che il file non indica come rimossa`,
    es: (id: string) =>
      `Archivo de análisis no válido: la malla está abierta en la interfaz ${id}, que el archivo no indica como eliminada`,
    pt: (id: string) =>
      `Arquivo de análise inválido: a malha está aberta na interface ${id}, que o arquivo não indica como removida`,
  },
  interfaceRemoved: {
    en: (n: number, value: string) =>
      `Invalid analysis file: interface ${n} has removed = ${value}; it is true or absent`,
    de: (n: number, value: string) =>
      `Ungültige Analysedatei: Kontaktfläche ${n} hat removed = ${value}; erlaubt ist true oder kein Eintrag`,
    fr: (n: number, value: string) =>
      `Fichier d'analyse invalide : l'interface ${n} a removed = ${value} ; la valeur est true ou absente`,
    it: (n: number, value: string) =>
      `File di analisi non valido: l'interfaccia ${n} ha removed = ${value}; il valore è true o assente`,
    es: (n: number, value: string) =>
      `Archivo de análisis no válido: la interfaz ${n} tiene removed = ${value}; el valor es true o falta`,
    pt: (n: number, value: string) =>
      `Arquivo de análise inválido: a interface ${n} tem removed = ${value}; o valor é true ou ausente`,
  },
  interfaceName: {
    en: (n: number, value: string) =>
      `Invalid analysis file: interface ${n} has name = ${value}; it is non-blank text or absent`,
    de: (n: number, value: string) =>
      `Ungültige Analysedatei: Kontaktfläche ${n} hat name = ${value}; erlaubt ist nicht leerer Text oder kein Eintrag`,
    fr: (n: number, value: string) =>
      `Fichier d'analyse invalide : l'interface ${n} a name = ${value} ; la valeur est un texte non vide ou absente`,
    it: (n: number, value: string) =>
      `File di analisi non valido: l'interfaccia ${n} ha name = ${value}; il valore è un testo non vuoto o assente`,
    es: (n: number, value: string) =>
      `Archivo de análisis no válido: la interfaz ${n} tiene name = ${value}; el valor es un texto no vacío o falta`,
    pt: (n: number, value: string) =>
      `Arquivo de análise inválido: a interface ${n} tem name = ${value}; o valor é um texto não vazio ou ausente`,
  },
  interfaceType: {
    en: (n: number, type: string) =>
      `Invalid analysis file: interface ${n} has unknown type "${type}"`,
    de: (n: number, type: string) =>
      `Ungültige Analysedatei: Kontaktfläche ${n} hat den unbekannten Typ „${type}“`,
    fr: (n: number, type: string) =>
      `Fichier d'analyse invalide : l'interface ${n} a le type inconnu « ${type} »`,
    it: (n: number, type: string) =>
      `File di analisi non valido: l'interfaccia ${n} ha il tipo sconosciuto «${type}»`,
    es: (n: number, type: string) =>
      `Archivo de análisis no válido: la interfaz ${n} tiene el tipo desconocido «${type}»`,
    pt: (n: number, type: string) =>
      `Arquivo de análise inválido: a interface ${n} tem o tipo desconhecido "${type}"`,
  },
  // Problem reports (lib/bugReport.ts). `manifest` is the report's report.json.
  manifestNotJson: {
    en: (manifest: string) => `${manifest} is not valid JSON`,
    de: (manifest: string) => `${manifest} ist kein gültiges JSON`,
    fr: (manifest: string) => `${manifest} n'est pas du JSON valide`,
    it: (manifest: string) => `${manifest} non è JSON valido`,
    es: (manifest: string) => `${manifest} no es JSON válido`,
    pt: (manifest: string) => `${manifest} não é JSON válido`,
  },
  manifestNotObject: {
    en: (manifest: string) => `${manifest} is not a JSON object`,
    de: (manifest: string) => `${manifest} ist kein JSON-Objekt`,
    fr: (manifest: string) => `${manifest} n'est pas un objet JSON`,
    it: (manifest: string) => `${manifest} non è un oggetto JSON`,
    es: (manifest: string) => `${manifest} no es un objeto JSON`,
    pt: (manifest: string) => `${manifest} não é um objeto JSON`,
  },
  reportWrongFormat: {
    en: "not a KoFEM problem report (wrong format marker)",
    de: "kein KoFEM-Problembericht (falsche Formatkennung)",
    fr: "ce n'est pas un rapport de problème KoFEM (mauvais marqueur de format)",
    it: "non è una segnalazione di problema KoFEM (marcatore di formato errato)",
    es: "no es un informe de problema de KoFEM (marcador de formato incorrecto)",
    pt: "não é um relatório de problema do KoFEM (marcador de formato errado)",
  },
  reportVersion: {
    en: (version: string, supported: number) =>
      `report version ${version} is not supported (this KoFEM reads version ${supported})`,
    de: (version: string, supported: number) =>
      `Berichtsversion ${version} wird nicht unterstützt (dieses KoFEM liest Version ${supported})`,
    fr: (version: string, supported: number) =>
      `la version de rapport ${version} n'est pas prise en charge (ce KoFEM lit la version ${supported})`,
    it: (version: string, supported: number) =>
      `la versione di segnalazione ${version} non è supportata (questo KoFEM legge la versione ${supported})`,
    es: (version: string, supported: number) =>
      `la versión de informe ${version} no es compatible (este KoFEM lee la versión ${supported})`,
    pt: (version: string, supported: number) =>
      `a versão de relatório ${version} não é suportada (este KoFEM lê a versão ${supported})`,
  },
  manifestNotStep: {
    en: (manifest: string, key: string) =>
      `${manifest}: "${key}" is missing or not a model step`,
    de: (manifest: string, key: string) =>
      `${manifest}: „${key}“ fehlt oder ist kein Modellschritt`,
    fr: (manifest: string, key: string) =>
      `${manifest} : « ${key} » manque ou n'est pas une étape du modèle`,
    it: (manifest: string, key: string) =>
      `${manifest}: «${key}» manca o non è una fase del modello`,
    es: (manifest: string, key: string) =>
      `${manifest}: «${key}» falta o no es un paso del modelo`,
    pt: (manifest: string, key: string) =>
      `${manifest}: "${key}" está ausente ou não é uma etapa do modelo`,
  },
  manifestNotDate: {
    en: (manifest: string, key: string) =>
      `${manifest}: "${key}" is missing or not a date`,
    de: (manifest: string, key: string) =>
      `${manifest}: „${key}“ fehlt oder ist kein Datum`,
    fr: (manifest: string, key: string) =>
      `${manifest} : « ${key} » manque ou n'est pas une date`,
    it: (manifest: string, key: string) =>
      `${manifest}: «${key}» manca o non è una data`,
    es: (manifest: string, key: string) =>
      `${manifest}: «${key}» falta o no es una fecha`,
    pt: (manifest: string, key: string) =>
      `${manifest}: "${key}" está ausente ou não é uma data`,
  },
  manifestNotText: {
    en: (manifest: string, key: string) =>
      `${manifest}: "${key}" is missing or not text`,
    de: (manifest: string, key: string) =>
      `${manifest}: „${key}“ fehlt oder ist kein Text`,
    fr: (manifest: string, key: string) =>
      `${manifest} : « ${key} » manque ou n'est pas du texte`,
    it: (manifest: string, key: string) =>
      `${manifest}: «${key}» manca o non è testo`,
    es: (manifest: string, key: string) =>
      `${manifest}: «${key}» falta o no es texto`,
    pt: (manifest: string, key: string) =>
      `${manifest}: "${key}" está ausente ou não é texto`,
  },
  manifestNotTextOrNull: {
    en: (manifest: string, key: string) =>
      `${manifest}: "${key}" is missing or not text or null`,
    de: (manifest: string, key: string) =>
      `${manifest}: „${key}“ fehlt oder ist weder Text noch null`,
    fr: (manifest: string, key: string) =>
      `${manifest} : « ${key} » manque ou n'est ni du texte ni null`,
    it: (manifest: string, key: string) =>
      `${manifest}: «${key}» manca o non è né testo né null`,
    es: (manifest: string, key: string) =>
      `${manifest}: «${key}» falta o no es texto ni null`,
    pt: (manifest: string, key: string) =>
      `${manifest}: "${key}" está ausente ou não é texto nem null`,
  },
  manifestNotBoolean: {
    en: (manifest: string, key: string) =>
      `${manifest}: "${key}" is missing or not true or false`,
    de: (manifest: string, key: string) =>
      `${manifest}: „${key}“ fehlt oder ist weder true noch false`,
    fr: (manifest: string, key: string) =>
      `${manifest} : « ${key} » manque ou n'est ni true ni false`,
    it: (manifest: string, key: string) =>
      `${manifest}: «${key}» manca o non è né true né false`,
    es: (manifest: string, key: string) =>
      `${manifest}: «${key}» falta o no es true ni false`,
    pt: (manifest: string, key: string) =>
      `${manifest}: "${key}" está ausente ou não é true nem false`,
  },
  manifestEntry: {
    en: (manifest: string, key: string, file: string) =>
      `${manifest}: "${key}" must be ${file}`,
    de: (manifest: string, key: string, file: string) =>
      `${manifest}: „${key}“ muss ${file} sein`,
    fr: (manifest: string, key: string, file: string) =>
      `${manifest} : « ${key} » doit être ${file}`,
    it: (manifest: string, key: string, file: string) =>
      `${manifest}: «${key}» deve essere ${file}`,
    es: (manifest: string, key: string, file: string) =>
      `${manifest}: «${key}» debe ser ${file}`,
    pt: (manifest: string, key: string, file: string) =>
      `${manifest}: "${key}" deve ser ${file}`,
  },
  manifestCad: {
    en: (manifest: string, step: string, iges: string) =>
      `${manifest}: "cad" must be null or name ${step} or ${iges} with its format`,
    de: (manifest: string, step: string, iges: string) =>
      `${manifest}: „cad“ muss null sein oder ${step} bzw. ${iges} mit seinem Format nennen`,
    fr: (manifest: string, step: string, iges: string) =>
      `${manifest} : « cad » doit être null ou nommer ${step} ou ${iges} avec son format`,
    it: (manifest: string, step: string, iges: string) =>
      `${manifest}: «cad» deve essere null o indicare ${step} o ${iges} con il suo formato`,
    es: (manifest: string, step: string, iges: string) =>
      `${manifest}: «cad» debe ser null o nombrar ${step} o ${iges} con su formato`,
    pt: (manifest: string, step: string, iges: string) =>
      `${manifest}: "cad" deve ser null ou nomear ${step} ou ${iges} com seu formato`,
  },
  reportUnreadable: {
    en: (detail: string) => `not a KoFEM problem report: ${detail}`,
    de: (detail: string) => `kein KoFEM-Problembericht: ${detail}`,
    fr: (detail: string) =>
      `ce n'est pas un rapport de problème KoFEM : ${detail}`,
    it: (detail: string) =>
      `non è una segnalazione di problema KoFEM: ${detail}`,
    es: (detail: string) => `no es un informe de problema de KoFEM: ${detail}`,
    pt: (detail: string) =>
      `não é um relatório de problema do KoFEM: ${detail}`,
  },
  reportNoManifest: {
    en: (manifest: string) => `not a KoFEM problem report (no ${manifest})`,
    de: (manifest: string) => `kein KoFEM-Problembericht (keine ${manifest})`,
    fr: (manifest: string) =>
      `ce n'est pas un rapport de problème KoFEM (pas de ${manifest})`,
    it: (manifest: string) =>
      `non è una segnalazione di problema KoFEM (manca ${manifest})`,
    es: (manifest: string) =>
      `no es un informe de problema de KoFEM (falta ${manifest})`,
    pt: (manifest: string) =>
      `não é um relatório de problema do KoFEM (falta ${manifest})`,
  },
  reportMissing: {
    en: (file: string) => `the report is missing ${file}`,
    de: (file: string) => `im Bericht fehlt ${file}`,
    fr: (file: string) => `il manque ${file} au rapport`,
    it: (file: string) => `nella segnalazione manca ${file}`,
    es: (file: string) => `al informe le falta ${file}`,
    pt: (file: string) => `falta ${file} no relatório`,
  },
  reportExtraFiles: {
    en: (files: string) =>
      `the report contains files KoFEM does not write: ${files}`,
    de: (files: string) =>
      `der Bericht enthält Dateien, die KoFEM nicht schreibt: ${files}`,
    fr: (files: string) =>
      `le rapport contient des fichiers que KoFEM n'écrit pas : ${files}`,
    it: (files: string) =>
      `la segnalazione contiene file che KoFEM non scrive: ${files}`,
    es: (files: string) =>
      `el informe contiene archivos que KoFEM no escribe: ${files}`,
    pt: (files: string) =>
      `o relatório contém arquivos que o KoFEM não escreve: ${files}`,
  },
  reportAnalysisInvalid: {
    en: (file: string, detail: string) =>
      `the report's ${file} is not a valid analysis: ${detail}`,
    de: (file: string, detail: string) =>
      `${file} im Bericht ist keine gültige Analyse: ${detail}`,
    fr: (file: string, detail: string) =>
      `le fichier ${file} du rapport n'est pas une analyse valide : ${detail}`,
    it: (file: string, detail: string) =>
      `il file ${file} della segnalazione non è un'analisi valida: ${detail}`,
    es: (file: string, detail: string) =>
      `el archivo ${file} del informe no es un análisis válido: ${detail}`,
    pt: (file: string, detail: string) =>
      `o arquivo ${file} do relatório não é uma análise válida: ${detail}`,
  },
  reportCadEmpty: {
    en: (file: string) => `the report's ${file} is empty`,
    de: (file: string) => `${file} im Bericht ist leer`,
    fr: (file: string) => `le fichier ${file} du rapport est vide`,
    it: (file: string) => `il file ${file} della segnalazione è vuoto`,
    es: (file: string) => `el archivo ${file} del informe está vacío`,
    pt: (file: string) => `o arquivo ${file} do relatório está vazio`,
  },
  otherCadFile: {
    en: "the CAD file is not the one the analysis was made with: after the analysis's splits and repairs it has other faces",
    de: "die CAD-Datei ist nicht die, mit der die Analyse erstellt wurde: nach deren Teilungen und Reparaturen hat sie andere Flächen",
    fr: "le fichier CAO n'est pas celui de l'analyse : après les divisions et réparations de celle-ci, ses faces sont différentes",
    it: "il file CAD non è quello con cui è stata creata l'analisi: dopo le sue divisioni e riparazioni ha altre facce",
    es: "el archivo CAD no es el que se usó para crear el análisis: tras sus divisiones y reparaciones tiene otras caras",
    pt: "o arquivo CAD não é aquele com que a análise foi criada: após as divisões e os reparos dela, as faces são outras",
  },
});
