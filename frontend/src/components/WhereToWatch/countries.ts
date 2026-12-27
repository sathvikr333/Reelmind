/* Country codes to English names, using the browser's own list. */

/** The code itself is the fallback: Intl can be missing, or throw on an odd code. */
export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The countries with listings, plus the chosen one so the select can show it. */
export function countryOptions(regions: string[], current: string) {
  return [...new Set([...regions, current])]
    .map((code) => ({ code, name: countryName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
