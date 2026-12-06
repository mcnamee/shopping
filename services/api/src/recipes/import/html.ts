/** Small, dependency-free HTML text helpers for the recipe importer (D-133). */

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  sbquo: '‚',
  bdquo: '„',
  hellip: '…',
  bull: '•',
  middot: '·',
  deg: '°',
  times: '×',
  divide: '÷',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  plusmn: '±',
  copy: '©',
  reg: '®',
  trade: '™',
  prime: '′',
  Prime: '″',
  eacute: 'é',
  egrave: 'è',
  ecirc: 'ê',
  euml: 'ë',
  aacute: 'á',
  agrave: 'à',
  acirc: 'â',
  auml: 'ä',
  aring: 'å',
  iacute: 'í',
  igrave: 'ì',
  icirc: 'î',
  iuml: 'ï',
  oacute: 'ó',
  ograve: 'ò',
  ocirc: 'ô',
  ouml: 'ö',
  uacute: 'ú',
  ugrave: 'ù',
  ucirc: 'û',
  uuml: 'ü',
  ccedil: 'ç',
  ntilde: 'ñ',
  Eacute: 'É',
  szlig: 'ß',
  shy: '',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  zwnj: '',
  zwj: '',
};

/** Decode named and numeric character references; unknown names are left as they are. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code =
        ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (
        !Number.isFinite(code) ||
        code <= 0 ||
        code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff)
      ) {
        return '';
      }
      return String.fromCodePoint(code);
    }
    const hit = NAMED[ref] ?? NAMED[ref.toLowerCase()];
    return hit === undefined ? whole : hit;
  });
}

const BLOCK_BREAK =
  /<\/?(?:p|div|li|ul|ol|br|h[1-6]|tr|table|section|article|header|footer|blockquote|dt|dd|hr)\b[^>]*>/gi;

/** Remove comments, scripts, styles and the like (content included). */
export function dropNonContent(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1\s*>/gi, ' ');
}

const INLINE_TAG =
  /<\/?(?:a|b|i|em|strong|span|u|small|sup|sub|mark|abbr|cite|font|time|label)\b[^>]*>/gi;

/**
 * Control, zero-width and line-separator characters become spaces. `keepNewlines` leaves
 * \n alone (for textLines, which splits on it).
 */
export function spaceControls(text: string, keepNewlines = false): string {
  let out = '';
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    const control =
      (c < 0x20 && !(keepNewlines && c === 0x0a)) ||
      (c >= 0x7f && c <= 0x9f) ||
      (c >= 0x200b && c <= 0x200f) ||
      c === 0x2028 ||
      c === 0x2029 ||
      c === 0xfeff;
    out += control ? ' ' : ch;
  }
  return out;
}

/** Inline tags vanish (so "<a>link</a>," keeps its comma); any other tag is a space. */
function stripTagsKeepingWords(html: string): string {
  return html.replace(INLINE_TAG, '').replace(/<\/?[a-z!][^>]*>/gi, ' ');
}

/** Tags out, entities decoded, whitespace collapsed to single spaces (one line). */
export function textOf(html: string): string {
  return spaceControls(decodeEntities(stripTagsKeepingWords(dropNonContent(html))))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Like textOf but block elements and <br> become line breaks (blank lines collapse). */
export function textLines(html: string): string {
  const withBreaks = dropNonContent(html).replace(BLOCK_BREAK, '\n');
  return spaceControls(decodeEntities(stripTagsKeepingWords(withBreaks)), true)
    .split(/\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** Attribute value of the first tag matching `tagRe` (e.g. /<meta[^>]*>/). */
export function attrOf(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
}

/** Content of <meta property|name=key content=...>. */
export function metaContent(html: string, key: string): string | null {
  const re = /<meta\b[^>]*>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const tag = m[0];
    const k = attrOf(tag, 'property') ?? attrOf(tag, 'name');
    if (k && k.toLowerCase() === key) {
      const c = attrOf(tag, 'content');
      if (c) return c;
    }
  }
  return null;
}

/** Resolve a possibly relative URL against the page; http(s) only, else null. */
export function absoluteHttpUrl(value: string, base: string): string | null {
  try {
    const u = new URL(value.trim(), base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}
