// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineMessages } from "../messages";

// The cookie banner (vite-analytics.ts) in the app's language (KOF-622). The
// banner is the same HTML on every page; the app writes these into it. The
// English is the banner's own, which the public pages show.
export const consentMessages = defineMessages({
  label: {
    en: "Cookie consent",
    de: "Cookie-Einwilligung",
    fr: "Consentement aux cookies",
    it: "Consenso ai cookie",
    es: "Consentimiento de cookies",
    pt: "Consentimento de cookies",
  },
  // Before the link to the privacy notice.
  intro: {
    en: "We use Google Analytics cookies to understand how KoFEM is used. They are only set if you accept. See our",
    de: "Wir verwenden Cookies von Google Analytics, um zu verstehen, wie KoFEM genutzt wird. Sie werden nur gesetzt, wenn Sie zustimmen. Mehr dazu unter",
    fr: "Nous utilisons des cookies Google Analytics pour comprendre comment KoFEM est utilisé. Ils ne sont déposés que si vous acceptez. Voir notre page",
    it: "Usiamo i cookie di Google Analytics per capire come viene usato KoFEM. Vengono impostati solo se accetti. Vedi la nostra informativa",
    es: "Usamos cookies de Google Analytics para entender cómo se usa KoFEM. Solo se instalan si las aceptas. Consulta nuestro aviso de",
    pt: "Usamos cookies do Google Analytics para entender como o KoFEM é usado. Eles só são definidos se você aceitar. Veja nosso aviso de",
  },
  link: {
    en: "Privacy & Cookies",
    de: "Datenschutz und Cookies",
    fr: "Confidentialité et cookies",
    it: "Privacy e cookie",
    es: "Privacidad y cookies",
    pt: "Privacidade e cookies",
  },
  // After the link.
  outro: {
    en: " notice.",
    de: ".",
    fr: ".",
    it: ".",
    es: ".",
    pt: ".",
  },
  decline: {
    en: "Decline",
    de: "Ablehnen",
    fr: "Refuser",
    it: "Rifiuta",
    es: "Rechazar",
    pt: "Recusar",
  },
  accept: {
    en: "Accept",
    de: "Zustimmen",
    fr: "Accepter",
    it: "Accetta",
    es: "Aceptar",
    pt: "Aceitar",
  },
});
