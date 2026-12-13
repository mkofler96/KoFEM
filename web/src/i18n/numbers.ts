// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Numbers as each language writes them (KOF-622): every number the app shows
// or reads goes through here, so a German screen writes "1,909 mm" beside
// "10.000 mm²" and a German number field reads "0,3".
//
// Each function takes the Intl tag of the language (useIntlTag() in a
// component, intlTag() outside React). The app's own text stays in the
// language-neutral form JavaScript writes ("1.909e+0") wherever it is not
// shown: logs, files, data attributes.

// The separators each language writes, from the runtime's Intl data.
function separators(intl: string): { decimal: string; group: string } {
  const parts = new Intl.NumberFormat(intl).formatToParts(12345.5);
  const decimal = parts.find((p) => p.type === "decimal")?.value;
  const group = parts.find((p) => p.type === "group")?.value;
  if (decimal === undefined || group === undefined)
    throw new Error(`Intl has no number separators for "${intl}"`);
  return { decimal, group };
}

// A number JavaScript wrote ("1.909", "-1.909e+3") in the language's decimal
// separator. JavaScript writes no thousands separator, so the "." is always
// the decimal one.
function localDecimal(text: string, intl: string): string {
  return text.replace(".", separators(intl).decimal);
}

/** A number with Intl's options: digit grouping and the decimal separator. */
export function formatNumber(
  value: number,
  intl: string,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(intl, options).format(value);
}

/** `value.toFixed(digits)`, in the language's decimal separator. */
export function formatFixed(value: number, digits: number, intl: string) {
  return localDecimal(value.toFixed(digits), intl);
}

/** `digits` significant digits without trailing zeros ("2,95"). */
export function formatSignificant(
  value: number,
  digits: number,
  intl: string,
): string {
  return localDecimal(String(Number(value.toPrecision(digits))), intl);
}

/** Every digit JavaScript writes, so the text reads back as the same number:
 *  a value prefilled in a field the user may save unchanged. */
export function formatExact(value: number, intl: string): string {
  return localDecimal(String(value), intl);
}

/** `value.toPrecision(digits)`, trailing zeros kept ("1,900"). */
export function formatPrecision(
  value: number,
  digits: number,
  intl: string,
): string {
  return localDecimal(value.toPrecision(digits), intl);
}

/** `value.toExponential(digits)`, in the language's decimal separator. */
export function formatExponential(
  value: number,
  digits: number,
  intl: string,
): string {
  return localDecimal(value.toExponential(digits), intl);
}

/** Numbers already formatted, as one tuple: "(500, 50.5, 100)";
 *  "(500; 50,5; 100)" where the decimal separator is a comma, so the two
 *  cannot be confused. */
export function formatTuple(parts: readonly string[], intl: string): string {
  return `(${formatList(parts, intl)})`;
}

/** formatTuple without the brackets, for a message that writes its own. */
export function formatList(parts: readonly string[], intl: string): string {
  return parts.join(separators(intl).decimal === "," ? "; " : ", ");
}

/** A point's coordinates to six significant digits, as formatTuple. */
export function formatPoint(values: readonly number[], intl: string): string {
  return formatTuple(
    values.map((v) => formatSignificant(v, 6, intl)),
    intl,
  );
}

const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;
// "1.000" or "12.500.000": thousands grouped with points, as German, Italian,
// Spanish and Portuguese write them.
const POINT_GROUPED = /^[+-]?[1-9]\d{0,2}(\.\d{3})+$/;

/**
 * A number the user typed: the language's decimal separator, or a point,
 * which every language reads as one. NaN when the text is not a number: empty,
 * trailing text, or a separator that may be a thousands separator ("1,5" in
 * English, "1.000" in German). Thousands are never grouped in input.
 */
export function parseDecimal(text: string, intl: string): number {
  const typed = text.trim().replace("−", "-");
  const { decimal, group } = separators(intl);
  if (group === "." && POINT_GROUPED.test(typed)) return Number.NaN;
  const plain = decimal === "," ? typed.replace(/,(?=[^,]*$)/, ".") : typed;
  if (plain.split(".").length > 2 || !DECIMAL.test(plain)) return Number.NaN;
  return Number(plain);
}

const SAVED_DECIMAL = /^[+-]?\d*\.\d+(e[+-]?\d+)?$/i;

/**
 * A field's stored text as the field shows it while not being edited
 * (KOF-622): a number saved with a decimal point, as a file or an example
 * holds it, in the language's separator ("0.5" → "0,5"). Text the language
 * reads otherwise ("1.000" in German, a half-typed "0,") shows as typed.
 */
export function shownText(text: string, intl: string): string {
  return SAVED_DECIMAL.test(text) && Number.isFinite(parseDecimal(text, intl))
    ? localDecimal(text, intl)
    : text;
}
