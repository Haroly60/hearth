/** Who did not answer during a search, from Core's reasons (pipeline._why_down): «не ответили YouTube и hitparad».
 * Null: everyone answered, the track is really not there. */
export function silentSources(reasons: string | null | undefined): string | null {
  const out = (reasons ?? "")
    .split("; ")
    .filter((r) => r.includes("попробуй позже"))
    .map((r) =>
      r.startsWith("YouTube") ? "YouTube не отвечает" : r.startsWith("сайт") ? "hitparad не отвечает" : r.startsWith("источники") ? "источники не отвечают" : r.replace(/ — попробуй позже.*/, ""),
    );
  return out.length ? [...new Set(out)].join(", ") : null;
}
