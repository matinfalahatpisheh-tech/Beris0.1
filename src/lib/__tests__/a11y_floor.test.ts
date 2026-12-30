/**
 * The accessibility floor of docs/design-tokens.md, section 13, kept by a test so it cannot erode:
 * no text under 12px, and every light-theme text colour reads at 4.5:1 or better.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../..');
const INDEX_CSS = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8');

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : filesUnder(full);
    return /\.(tsx?|css)$/.test(entry.name) ? [full] : [];
  });
}

type Rgb = [number, number, number];
const hex = (value: string): Rgb => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)) as Rgb;
const mix = (fg: Rgb, bg: Rgb, alpha: number): Rgb => fg.map((v, i) => v * alpha + bg[i] * (1 - alpha)) as Rgb;
function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
const CANVAS = hex('#F2F2F7');
/** The first declaration of a token is the light theme's (`:root`). */
function lightToken(name: string): Rgb {
  const match = INDEX_CSS.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`));
  if (!match) throw new Error(`token --${name} not found`);
  return hex(match[1]);
}

describe('accessibility floor', () => {
  it('has no text smaller than 12px', () => {
    const offenders = filesUnder(SRC).filter((file) => {
      const source = fs.readFileSync(file, 'utf8');
      return /text-\[(?:[0-9]|1[01])(?:\.\d+)?px\]/.test(source) || /font-size:\s*(?:[0-9]|1[01])(?:\.\d+)?px/.test(source);
    });
    expect(offenders.map((file) => path.relative(SRC, file))).toEqual([]);
  }, 30_000); // reads every source file; slow when the whole suite runs beside it

  it.each(['text-secondary', 'text-tertiary', 'status-success', 'status-warning', 'status-danger'])(
    '--%s reads on white and on the canvas',
    (name) => {
      const colour = lightToken(name);
      expect(contrast(colour, WHITE)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour, CANVAS)).toBeGreaterThanOrEqual(4.5);
    }
  );

  const lightAccents = [...INDEX_CSS.matchAll(/^\[data-accent="(\w+)"\] \{\s*--brand-primary:\s*(#[0-9A-Fa-f]{6})/gm)].map(
    (m) => [m[1], m[2]] as const
  );

  it('finds every accent palette', () => {
    expect(lightAccents.length).toBe(10);
  });

  it.each([...lightAccents, ['gold', INDEX_CSS.match(/--brand-gold:\s*(#[0-9A-Fa-f]{6})/)![1]] as const])(
    'accent %s carries a white label, and its ink reads on white, canvas and its own soft tint',
    (_name, value) => {
      const fill = hex(value);
      expect(contrast(WHITE, fill)).toBeGreaterThanOrEqual(4.5);
      const ink = mix(fill, BLACK, 0.74); // --brand-ink: color-mix(in srgb, accent 74%, #000)
      expect(contrast(ink, WHITE)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink, CANVAS)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink, mix(fill, CANVAS, 0.16))).toBeGreaterThanOrEqual(4.5);
    }
  );

  it('keeps the ink step and the dark-theme label colour the checks above assume', () => {
    expect(INDEX_CSS).toContain('--brand-ink: color-mix(in srgb, var(--brand-primary) 74%, #000)');
    expect(INDEX_CSS).toContain('--text-on-brand: #04110F');
  });
});
