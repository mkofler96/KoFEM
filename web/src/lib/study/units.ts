// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The units a study file may use, and what they are in KoFEM's: N, mm, MPa
// and t. The inch and the pound-force are exact by definition (NIST SP 811,
// appendix B.8, https://www.nist.gov/pml/special-publication-811).

/** A value times `times`, over `per`: dividing by a power of ten rounds once,
 *  multiplying by its inverse twice (7850 kg/m³ is 7.85e-9 t/mm³). */
interface Factor {
  times: number;
  per: number;
}

const times = (factor: number): Factor => ({ times: factor, per: 1 });
const per = (divisor: number): Factor => ({ times: 1, per: divisor });

const INCH = 25.4;
const POUND_FORCE = 4.4482216152605;

const length = { mm: times(1), cm: times(10), m: times(1e3), in: times(INCH) };
const stress = {
  Pa: per(1e6),
  kPa: per(1e3),
  MPa: times(1),
  GPa: times(1e3),
  psi: { times: POUND_FORCE, per: INCH * INCH },
  ksi: { times: POUND_FORCE * 1e3, per: INCH * INCH },
};

/** By the quantity's name in the schema's $defs. */
export const UNITS = {
  length,
  size: length,
  point: length,
  stress,
  pressure: stress,
  density: { "t/mm^3": times(1), "g/cm^3": per(1e9), "kg/m^3": per(1e12) },
  expansion: { "1/K": times(1) },
  ratio: { "1": times(1) },
  fraction: { "1": times(1) },
  energy: { "N*mm": times(1), "N*m": times(1e3) },
  force: {
    N: times(1),
    kN: times(1e3),
    MN: times(1e6),
    lbf: times(POUND_FORCE),
  },
  moment: { "N*mm": times(1), "N*m": times(1e3), "kN*m": times(1e6) },
} satisfies Record<string, Record<string, Factor>>;

type Quantity = keyof typeof UNITS;

/** A value as the file gives it. */
export interface Given<Value> {
  value: Value;
  unit: string;
}

/** The value in KoFEM's units; the schema has checked the unit. */
export function inKofemUnits(
  quantity: Quantity,
  { value, unit }: Given<number>,
): number {
  const units: Record<string, Factor | undefined> = UNITS[quantity];
  const factor = units[unit];
  if (!factor) throw new Error(`${unit} is no unit of ${quantity}`);
  const converted = (value * factor.times) / factor.per;
  // Past the largest number a double holds, or below the smallest.
  if (!Number.isFinite(converted) || (converted === 0) !== (value === 0))
    throw new Error(
      `The study cannot be used: ${value} ${unit} cannot be written in KoFEM's units`,
    );
  return converted;
}
