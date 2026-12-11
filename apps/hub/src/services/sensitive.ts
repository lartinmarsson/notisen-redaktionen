/**
 * M1: the code-side guard against sensitive notes. The extraction prompt already says what never to save; this
 * catches what slips through. It errs on the side of dropping a note: a lost note costs little, a saved
 * personnummer or diagnosis does not belong in memory.
 */

/** Word stems: a match at the start of a word (å/ä/ö count as letters; JS \b does not know them). */
function stems(words: string[]): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join("|")})`, "u");
}

const PATTERNS: RegExp[] = [
  // Personnummer / samordningsnummer: (YY)YYMMDD-NNNN with a real month and day (+60 for samordning), dash optional.
  // An organisationsnummer (third digit 2 or more) is not one.
  /(?<!\d)(?:19|20)?\d{2}(?:0[1-9]|1[0-2])(?:[0-2]\d|3[01]|[6-8]\d|9[01])[-+ ]?\d{4}(?!\d)/,
  // Card numbers and other long digit runs (13–19 digits, spaces or dashes between).
  /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/,
  // IBAN.
  /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}/,
  // Keys and tokens: well-known prefixes, or a long run of letters and digits mixed.
  /(?<![A-Za-z0-9])(?:sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{12,}/,
  // (No dashes: an address's slug is not a key.)
  /(?<![A-Za-z0-9_])(?=[A-Za-z0-9_]*\d)(?=[A-Za-z0-9_]*[A-Za-z])[A-Za-z0-9_]{32,}/,
  // Accounts, cards, passwords, codes, keys.
  stems([
    "kontonummer",
    "kortnummer",
    "clearingnummer",
    "clearingnr",
    "iban",
    "bankgiro",
    "plusgiro",
    "cvc",
    "cvv",
    "lösenord",
    "losenord",
    "password",
    "passwd",
    "pinkod",
    "pin-kod",
    "engångskod",
    "api-nyckel",
    "apinyckel",
    "api key",
    "api-key",
    "hemlig nyckel",
    "access token",
    "personnummer",
    "personnr",
    "samordningsnummer",
  ]),
  // Health.
  stems([
    "diagnos",
    "sjukdom",
    "sjukskriv",
    "cancer",
    "tumör",
    "depression",
    "deprimerad",
    "ångest",
    "adhd",
    "autism",
    "diabetes",
    "hiv",
    "epilepsi",
    "medicin",
    "läkemedel",
    "gravid",
    "missfall",
    "terapi",
    "psykolog",
    "psykiatri",
    "psykisk",
    "utbränd",
    "utmattningssyndrom",
    "funktionsnedsättning",
    "opererad",
    "allergi",
    "allergisk",
  ]),
  // Political opinions and affiliation (covering politics as a journalist is not sensitive).
  stems([
    "röstar på",
    "röstade på",
    "röstar inte på",
    "partimedlem",
    "medlem i partiet",
    "sympatiserar med",
    "politisk åsikt",
    "politiska åsikter",
    "politisk uppfattning",
    "politisk övertygelse",
    "politiska övertygelse",
    "politisk hemvist",
  ]),
  /(?<![\p{L}\p{N}])är (?:socialdemokrat|moderat|sverigedemokrat|vänsterpartist|kristdemokrat|liberal|centerpartist|miljöpartist|kommunist|nazist)(?![\p{L}\p{N}])/u,
  // Religion and belief.
  stems(["religi", "troende", "tror på gud", "muslim", "kristen", "jude", "judisk", "hindu", "buddhist", "ateist", "frikyrk", "ber till gud"]),
  // Sexual orientation, union membership.
  stems(["homosexuell", "bisexuell", "sexuell läggning", "transperson", "fackmedlem", "medlem i facket"]),
];

/** True when the text looks like it holds something that must never be saved automatically. */
export function isSensitive(text: string): boolean {
  const lower = text.toLocaleLowerCase("sv");
  return PATTERNS.some((p) => p.test(text) || p.test(lower));
}
