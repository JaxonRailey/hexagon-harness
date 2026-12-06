import { describe, expect, it } from "vitest";
import { ACCENTS, accentCss, COLORS, DEFAULT_ACCENT, isAccent, SKINS } from "./theme";
import { validateConfig } from "./storage";

// Contrasto WCAG fra due colori #rrggbb.
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
const stops = (gradient: string) => gradient.match(/#[0-9a-f]{6}/gi) ?? [];

// Pannelli e testo di styles.css (chiaro e scuro); le skin hanno i loro.
const PANEL = { light: "#ffffff", dark: "#18181f" };
const PANEL_2 = { light: "#f3f3f7", dark: "#1f1f28" };
const TEXT = { light: "#16161d", dark: "#ececf2" };

describe("colori d'accento", () => {
  for (const a of ACCENTS) {
    for (const mode of ["light", "dark"] as const) {
      const v = a[mode];
      const s = a.surfaces?.[mode];
      const panel = s?.panel ?? PANEL[mode];
      const panel2 = s?.panel2 ?? PANEL_2[mode];
      const text = s?.text ?? TEXT[mode];
      it(`${a.id} (${mode}): testo e link leggibili, pulsanti pieni leggibili`, () => {
        // Testo colorato (link, voci attive) sui pannelli: almeno 4,5:1 (WCAG AA).
        expect(contrast(v.accent, panel)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(v.accent, panel2)).toBeGreaterThanOrEqual(4.5);
        if (s) {
          // Skin: testo principale, secondario e attenuato sui suoi pannelli e sugli sfondi.
          for (const bg of [s.panel, s.panel2, s.main, s.bg, s.sidebar]) {
            expect(contrast(s.text, bg)).toBeGreaterThanOrEqual(7);
            expect(contrast(s.text2, bg)).toBeGreaterThanOrEqual(4.5);
            expect(contrast(s.muted, bg)).toBeGreaterThanOrEqual(4.5);
          }
        }
        // Testo sui pulsanti pieni, a ogni estremo del gradiente: almeno 4,5:1.
        for (const stop of stops(v.gradient)) expect(contrast(v.text, stop)).toBeGreaterThanOrEqual(4.5);
        // Testo normale sul fumetto dell'utente.
        expect(contrast(text, v.bubble)).toBeGreaterThanOrEqual(7);
      });
    }
  }

  it("CSS con chiaro e scuro; config valida solo gli accenti noti", () => {
    const css = accentCss("emerald");
    expect(css).toContain("--accent: #047857");
    expect(css).toMatch(/prefers-color-scheme: dark[\s\S]*--accent: #34d399/);
    expect(isAccent("teal")).toBe(true);
    expect(isAccent("rosa")).toBe(false);
    // Righe piene: 12 colori (due righe da sei) e 6 skin (una riga), ognuno una volta sola.
    expect(COLORS.length).toBe(12);
    expect(SKINS.length).toBe(6);
    expect(new Set([...COLORS, ...SKINS].map((a) => a.id)).size).toBe(ACCENTS.length);
    expect(SKINS.every((a) => a.surfaces) && COLORS.every((a) => !a.surfaces)).toBe(true);
    // Le skin portano anche gli sfondi, in chiaro e in scuro.
    const ocean = accentCss("ocean");
    expect(ocean).toContain("--panel: #ffffff");
    expect(ocean).toMatch(/prefers-color-scheme: dark[\s\S]*--bg: #07111d/);
    expect(accentCss("blue")).not.toContain("--bg:");
    expect(validateConfig({ accent: "coral" }).config.accent).toBe("coral");
    // Il predefinito non si scrive: config.json resta pulito.
    expect(validateConfig({ accent: DEFAULT_ACCENT }).config.accent).toBeUndefined();
    expect(validateConfig({ accent: "rosa" }).errors.length).toBe(1);
    // Skin tolte: si passa alla più simile, senza errori.
    expect(validateConfig({ accent: "plum" })).toMatchObject({ errors: [], config: { accent: "lavender" } });
    expect(validateConfig({ accent: "slate" }).config.accent).toBe("jade");
  });
});
