// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { PluginOption } from "vite";

// Google Analytics (GA4 / gtag.js), gated behind explicit opt-in consent.
//
// The measurement ID can be supplied two ways:
//   1. Build time — the VITE_GA_ID env var is baked into the HTML by Vite
//      (handy for local dev and fully-static hosts).
//   2. Run time — when VITE_GA_ID is NOT set at build time, the HTML ships the
//      GA_PLACEHOLDER token instead, and the Docker image fills it in at
//      container start from the runtime VITE_GA_ID env var (see
//      docker-entrypoint.d/40-kofem-ga-config.sh). This lets one prebuilt image
//      be configured — or left disabled — without a rebuild.
// If neither supplies an ID, the placeholder is never replaced and the loader
// stays inert: no banner, no gtag.js, no cookies.
//
// GA4 sets first-party cookies (_ga, _ga_<id>) that are NOT strictly
// necessary, so under GDPR / the ePrivacy directive they require prior
// consent. We therefore never load gtag.js until the visitor clicks "Accept".
// "Decline" (or a later opt-out via the footer "Cookie settings" link) sets
// Google's documented window['ga-disable-<ID>'] flag and expires the _ga
// cookies. The choice is persisted in localStorage under
// "kofem_analytics_consent".
//
// The loader is also the single source of truth for the app's product events
// (src/lib/analytics.ts): it publishes the current state as
// window.__kofemAnalyticsConsent ("granted" | "denied" | "disabled", absent
// while the visitor has not answered) and announces every change with a
// "kofem:analytics-consent" event. The stored choice is applied as soon as the
// script runs, before the app's deferred module script, so a returning visitor's
// first app event already sees it.

// Token baked into the HTML when no build-time ID is given; replaced at runtime
// by the Docker entrypoint. Kept in sync with docker-entrypoint.d/40-kofem-ga-config.sh.
export const GA_PLACEHOLDER = "__KOFEM_GA_ID__";

const GA_ID_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Build the consent banner + gated gtag.js loader. When `gaId` is provided it
 * is baked in; otherwise the placeholder is emitted for runtime substitution.
 * The block is injected verbatim before `</body>` on every page (see
 * `injectAnalytics`) and stays inert until a real measurement ID is present.
 */
export function analyticsSnippet(gaId: string | undefined): string {
  const raw = (gaId ?? "").trim();
  if (raw && !GA_ID_RE.test(raw)) {
    throw new Error(
      `VITE_GA_ID="${raw}" is not a valid GA measurement ID (expected characters [A-Za-z0-9_-], e.g. G-XXXXXXXXXX).`,
    );
  }
  const id = raw || GA_PLACEHOLDER;

  // The script uses string concatenation (no template literals) so it survives
  // esbuild's HTML minifier untouched and never collides with this TS template.
  return `
    <!-- Google Analytics (gtag.js) — loaded only after explicit consent. -->
    <style>
      /* Every page's theme tokens, so the banner follows the page. */
      #kofem-cookie-consent {
        position: fixed;
        left: 16px;
        right: 16px;
        bottom: 16px;
        z-index: 2147483000;
        margin: 0 auto;
        max-width: 660px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 12px 18px;
        padding: 16px 18px;
        border-radius: 12px;
        background: var(--bg);
        color: var(--text);
        border: 1px solid var(--border);
        font-family: inherit;
        font-size: 13.5px;
        line-height: 1.5;
      }
      #kofem-cookie-consent[hidden] { display: none; }
      #kofem-cookie-consent p {
        margin: 0;
        flex: 1 1 260px;
        font: inherit;
        color: inherit;
      }
      #kofem-cookie-consent a { color: var(--accent); text-decoration: underline; }
      #kofem-cookie-consent .kofem-consent-actions {
        display: flex;
        gap: 10px;
        margin-left: auto;
      }
      #kofem-cookie-consent button {
        font: inherit;
        font-weight: 600;
        cursor: pointer;
        padding: 8px 16px;
        border-radius: 6px;
        border: 1px solid var(--border);
        background: transparent;
        color: inherit;
      }
      #kofem-cookie-consent button[data-consent="granted"] {
        background: var(--accent);
        border-color: var(--accent);
        color: var(--bg);
      }
    </style>
    <div
      id="kofem-cookie-consent"
      role="dialog"
      aria-live="polite"
      aria-label="Cookie consent"
      hidden
    >
      <p>
        <span data-consent-text="intro">We use Google Analytics cookies to
        understand how KoFEM is used. They are only set if you accept. See
        our</span>
        <a href="/privacy/" data-consent-text="link">Privacy &amp; Cookies</a
        ><span data-consent-text="outro"> notice.</span>
      </p>
      <div class="kofem-consent-actions">
        <button type="button" data-consent="denied" data-consent-text="decline">Decline</button>
        <button type="button" data-consent="granted" data-consent-text="accept">Accept</button>
      </div>
    </div>
    <script>
      (function () {
        var GA_ID = "${id}";
        // Inert until a real measurement ID is present. An unreplaced runtime
        // placeholder starts with "_"; real IDs (G-…, UA-…) never do.
        if (!GA_ID || GA_ID.charAt(0) === "_") {
          window.__kofemAnalyticsConsent = "disabled";
          return;
        }
        var KEY = "kofem_analytics_consent";
        var disableFlag = "ga-disable-" + GA_ID;

        function getChoice() {
          try { return localStorage.getItem(KEY); } catch (e) { return null; }
        }
        function setChoice(v) {
          try { localStorage.setItem(KEY, v); } catch (e) {}
        }

        // A hit after 30 min of silence opens a new GA4 session; without a
        // page_view its landing page is "(not set)" (KOF-569).
        // https://support.google.com/analytics/answer/9191807
        // https://support.google.com/analytics/answer/9234069
        // https://support.google.com/analytics/answer/9143382
        var SESSION_TIMEOUT_MS = 30 * 60 * 1000;
        var lastHitAt = 0;

        // gtag.js takes commands only as arguments objects, not arrays.
        function push() { window.dataLayer.push(arguments); }

        function beforeHit() {
          var now = Date.now();
          if (now - lastHitAt > SESSION_TIMEOUT_MS) push("event", "page_view");
          lastHitAt = now;
        }

        function loadGA() {
          window[disableFlag] = false;
          if (window.__kofemGALoaded) return;
          window.__kofemGALoaded = true;
          var s = document.createElement("script");
          s.async = true;
          s.src =
            "https://www.googletagmanager.com/gtag/js?id=" +
            encodeURIComponent(GA_ID);
          document.head.appendChild(s);
          window.dataLayer = window.dataLayer || [];
          window.gtag = function () {
            if (arguments[0] === "event" && arguments[1] !== "page_view")
              beforeHit();
            else if (arguments[0] === "event" || arguments[0] === "config")
              lastHitAt = Date.now();
            push.apply(null, arguments);
          };
          // gtag.js reports engagement when the page is hidden or loses
          // focus. Added before gtag.js loads, and visibilitychange in the
          // capture phase, so these run before gtag.js's own listeners.
          window.addEventListener(
            "visibilitychange",
            function () {
              if (document.visibilityState === "hidden" && !window[disableFlag])
                beforeHit();
            },
            true
          );
          window.addEventListener("blur", function (e) {
            if (e.target === window && !window[disableFlag]) beforeHit();
          });
          window.gtag("js", new Date());
          // No Google signals or ad personalisation: GA4 then never joins
          // visits to signed-in Google accounts.
          window.gtag("config", GA_ID, {
            allow_google_signals: false,
            allow_ad_personalization_signals: false
          });
        }

        // Withdrawing consent also removes the cookies GA already set. They are
        // written on the widest domain the host allows, so try every suffix.
        function clearGACookies() {
          var names = document.cookie.split(";");
          var host = location.hostname.split(".");
          for (var i = 0; i < names.length; i++) {
            var name = names[i].split("=")[0].trim();
            if (name.indexOf("_ga") !== 0) continue;
            for (var j = 0; j < host.length; j++) {
              var domain = host.slice(j).join(".");
              document.cookie =
                name + "=; Max-Age=0; path=/; domain=" + domain;
            }
            document.cookie = name + "=; Max-Age=0; path=/";
          }
        }

        function apply(choice) {
          if (choice === "granted") loadGA();
          else {
            window[disableFlag] = true; // documented gtag.js opt-out
            clearGACookies();
          }
          window.__kofemAnalyticsConsent = choice;
          window.dispatchEvent(
            new CustomEvent("kofem:analytics-consent", { detail: choice })
          );
        }

        var stored = getChoice();
        if (stored === "granted" || stored === "denied") apply(stored);

        function init() {
          var banner = document.getElementById("kofem-cookie-consent");
          if (banner) {
            var btns = banner.querySelectorAll("[data-consent]");
            for (var i = 0; i < btns.length; i++) {
              btns[i].addEventListener("click", function () {
                var v = this.getAttribute("data-consent");
                setChoice(v);
                apply(v);
                banner.hidden = true;
              });
            }
          }
          var settings = document.getElementById("kofem-cookie-settings");
          if (settings && banner) {
            settings.addEventListener("click", function (e) {
              e.preventDefault();
              banner.hidden = false;
            });
          }
          if (stored !== "granted" && stored !== "denied" && banner)
            banner.hidden = false;
        }

        if (document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", init);
        } else {
          init();
        }
      })();
    </script>`;
}

/** Insert the analytics block just before `</body>` (falls back to append). */
export function injectAnalytics(html: string, snippet: string): string {
  if (!snippet) return html;
  if (html.includes("</body>")) {
    return html.replace("</body>", `${snippet}\n  </body>`);
  }
  return html + snippet;
}

/**
 * Vite plugin that injects the analytics block via `transformIndexHtml`. This
 * covers the dev server (all pages) and the production build of the app entry
 * (app/index.html). The static marketing pages are copied outside Vite's HTML
 * pipeline, so they are injected separately in copyStaticPages().
 */
export function analyticsPlugin(snippet: string): PluginOption {
  return {
    name: "kofem-analytics",
    transformIndexHtml(html) {
      return injectAnalytics(html, snippet);
    },
  };
}
