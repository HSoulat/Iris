// WCAG 2.1 colour helpers shared by the e2e contrast checks.
export type Rgb = [number, number, number];

const NUMBER = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[-+]?\\d+)?';

function channel(token: string, scale: number): number {
  return token.endsWith('%') ? (Number.parseFloat(token) / 100) * scale : Number.parseFloat(token);
}

function encode(linear: number): number {
  const v = Math.min(1, Math.max(0, linear));
  const gamma = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.round(gamma * 255);
}

/** OKLab to sRGB (Ottosson's matrices), clamped to the gamut. */
export function oklabToRgb(l: number, a: number, b: number): Rgb {
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    encode(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_),
    encode(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_),
    encode(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_),
  ];
}

/** Matches `oklab(L a b / A)` and `oklch(L C H / A)`; returns the sRGB colour and alpha. */
function parseOk(value: string): { rgb: Rgb; alpha: number } | null {
  const match = new RegExp(
    `^\\s*(oklab|oklch)\\(\\s*(${NUMBER}%?)\\s+(${NUMBER}%?)\\s+(${NUMBER}(?:deg)?%?)` +
      `(?:\\s*/\\s*(${NUMBER}%?))?\\s*\\)\\s*$`,
    'i',
  ).exec(value);
  if (!match) return null;
  const l = channel(match[2]!, 1);
  const alpha = match[5] === undefined ? 1 : channel(match[5], 1);
  if (match[1]!.toLowerCase() === 'oklab') {
    return { rgb: oklabToRgb(l, channel(match[3]!, 0.4), channel(match[4]!, 0.4)), alpha };
  }
  const chroma = channel(match[3]!, 0.4);
  const hue = (Number.parseFloat(match[4]!) * Math.PI) / 180;
  return { rgb: oklabToRgb(l, chroma * Math.cos(hue), chroma * Math.sin(hue)), alpha };
}

/** `rgb(r, g, b)`, `rgba(...)`, `oklab(...)` or `oklch(...)` as returned by `getComputedStyle`. */
export function parseRgb(value: string): Rgb {
  const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value);
  if (match) return [Number(match[1]), Number(match[2]), Number(match[3])];
  const ok = parseOk(value);
  if (!ok) throw new Error(`Not an rgb colour: ${value}`);
  return ok.rgb;
}

/** The alpha channel of a computed colour (1 when it has none). */
export function parseAlpha(value: string): number {
  const match = /rgba\([^)]*,\s*([\d.]+)\)/.exec(value);
  if (match) return Number(match[1]);
  return parseOk(value)?.alpha ?? 1;
}

export function hexToRgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function luminance([r, g, b]: Rgb): number {
  const [lr, lg, lb] = [r, g, b].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `top` painted at `alpha` over `under`. */
export function composite(top: Rgb, alpha: number, under: Rgb): Rgb {
  return top.map((c, i) => Math.round(c * alpha + under[i]! * (1 - alpha))) as Rgb;
}
