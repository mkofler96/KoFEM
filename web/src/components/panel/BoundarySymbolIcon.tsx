// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ReactNode } from "react";
import styles from "./BoundarySymbol.module.css";

export type BoundarySymbol =
  | "support"
  | "force"
  | "moment"
  | "pressure"
  | "tie"
  | "contact"
  | "coupling"
  | "temperature"
  | "acceleration"
  | "interface";

const PATHS: Record<BoundarySymbol, ReactNode> = {
  support: (
    <>
      <path
        d="M8 2.5 L13 10 H3 Z"
        fill="currentColor"
        fillOpacity=".22"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M1.5 10 H14.5" strokeWidth="1.5" />
      <path
        d="M3.5 10.5 L1.8 13.5 M7 10.5 L5.3 13.5 M10.5 10.5 L8.8 13.5 M14 10.5 L12.3 13.5"
        strokeWidth="1.1"
      />
    </>
  ),
  force: (
    <>
      <path d="M8 1.5 V8.6" strokeWidth="1.7" />
      <path d="M8 11.4 L4.9 7.4 H11.1 Z" fill="currentColor" stroke="none" />
      <path d="M2 13.6 H14" strokeWidth="1.5" />
    </>
  ),
  moment: (
    <>
      <path d="M8 2.6 A5.4 5.4 0 1 1 2.6 8" strokeWidth="1.7" />
      <path d="M2.6 4.6 L0.2 9 H5 Z" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  pressure: (
    <>
      {[3.5, 8, 12.5].map((x) => (
        <g key={x}>
          <path d={`M${x} 1.8 V7.6`} strokeWidth="1.4" />
          <path
            d={`M${x} 10.6 L${x - 2} 7.3 H${x + 2} Z`}
            fill="currentColor"
            stroke="none"
          />
        </g>
      ))}
      <path d="M1.5 13 H14.5" strokeWidth="1.5" />
    </>
  ),
  tie: (
    <>
      <path d="M1.5 3.8 H14.5 M1.5 12.2 H14.5" strokeWidth="1.8" />
      <path d="M4 4.5 V11.5 M8 4.5 V11.5 M12 4.5 V11.5" strokeWidth="1.3" />
    </>
  ),
  contact: (
    <>
      <circle
        cx="8"
        cy="6.6"
        r="4.4"
        fill="currentColor"
        fillOpacity=".22"
        strokeWidth="1.5"
      />
      <path d="M1.5 11.8 H14.5" strokeWidth="1.6" />
      <path
        d="M3.5 12.3 L2 14.8 M7 12.3 L5.5 14.8 M10.5 12.3 L9 14.8 M14 12.3 L12.5 14.8"
        strokeWidth="1"
      />
    </>
  ),
  coupling: (
    <>
      <path d="M8 3.5 L2.5 13 M8 3.5 V13 M8 3.5 L13.5 13" strokeWidth="1.2" />
      <path d="M1.5 13.4 Q8 11.4 14.5 13.4" strokeWidth="1.5" />
      <circle cx="8" cy="3.3" r="2.2" fill="currentColor" stroke="none" />
    </>
  ),
  temperature: (
    <>
      <path d="M6.5 9.4 V3 A1.5 1.5 0 0 1 9.5 3 V9.4" strokeWidth="1.4" />
      <circle cx="8" cy="11.8" r="2.7" fill="currentColor" stroke="none" />
      <path d="M8 5 V11" strokeWidth="1.6" />
      <path d="M10.8 4 H12.6 M10.8 6.5 H12.6" strokeWidth="1.1" />
    </>
  ),
  acceleration: (
    <>
      <rect x="4" y="2" width="8" height="5.5" rx="1" strokeWidth="1.4" />
      <path d="M8 7.5 V13.5 M5.6 11.1 L8 13.5 L10.4 11.1" strokeWidth="1.4" />
    </>
  ),
  interface: (
    <>
      <rect
        x="1.5"
        y="3.5"
        width="6.5"
        height="9"
        rx="1"
        fill="currentColor"
        fillOpacity=".18"
        strokeWidth="1.2"
      />
      <rect
        x="8"
        y="3.5"
        width="6.5"
        height="9"
        rx="1"
        fill="currentColor"
        fillOpacity=".18"
        strokeWidth="1.2"
      />
      <path d="M8 2 V14" strokeWidth="2" />
    </>
  ),
};

const SYMBOL_CLASS: Record<BoundarySymbol, string> = {
  support: styles.support,
  force: styles.load,
  moment: styles.load,
  pressure: styles.load,
  tie: styles.tie,
  contact: styles.contact,
  coupling: styles.coupling,
  temperature: styles.temperature,
  acceleration: styles.acceleration,
  interface: styles.interface,
};

export function BoundarySymbolIcon({ symbol }: { symbol: BoundarySymbol }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={`${styles.symbol} ${SYMBOL_CLASS[symbol]}`}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      aria-hidden="true"
      data-symbol={symbol}
    >
      {PATHS[symbol]}
    </svg>
  );
}
