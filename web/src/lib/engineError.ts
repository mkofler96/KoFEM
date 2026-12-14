// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Emscripten (-fexceptions) surfaces an uncaught C++ exception to JS as the
// raw heap pointer of the exception object, a bare number such as 12190840
// (issue #250). The engine is built with EXPORT_EXCEPTION_HANDLING_HELPERS
// (engine/CMakeLists.txt), so its getExceptionMessage decodes the pointer to
// the exception's type and what() text.

/** The engine's getExceptionMessage: [type, what() text] of an exception. */
export type ExceptionDecoder = (ptr: number) => [string, string];

/**
 * The text of anything a worker task threw. `decode` is the loaded engine's
 * decoder, or null before the engine has loaded.
 */
export function describeError(
  err: unknown,
  decode: ExceptionDecoder | null,
): string {
  if (err instanceof Error)
    return `${err.name}: ${err.message}\n${err.stack ?? ""}`;
  if (typeof err !== "number") return String(err);
  if (decode === null)
    return `A bare number, ${err}, was thrown before the engine had loaded`;
  let decoded: [string, string];
  try {
    decoded = decode(err);
  } catch (failure) {
    // This text is the task's error report, so a throw here would lose it.
    const reason =
      failure instanceof Error
        ? `${failure.name}: ${failure.message}`
        : String(failure);
    return `C++ exception at pointer ${err}, whose message could not be decoded: ${reason}`;
  }
  const [type, message] = decoded;
  return message ? `${type}: ${message}` : type;
}

/**
 * The user's text of anything a worker task threw: its message without the
 * stack (KOF-490). A plain `Error` adds no name, so a reason reads
 * "Solver error: <reason>", not "Solver error: Error: <reason>" (KOF-633); a
 * named kind such as `RangeError` keeps its name, which says what failed.
 */
export function errorSummary(
  err: unknown,
  decode: ExceptionDecoder | null,
): string {
  if (!(err instanceof Error)) return describeError(err, decode);
  return err.name === "Error" ? err.message : `${err.name}: ${err.message}`;
}
