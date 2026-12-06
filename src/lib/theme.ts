// Colore d'accento dell'interfaccia (Impostazioni → Aspetto). Il tema chiaro o scuro segue il sistema;
// per ogni accento ci sono due varianti, scelte perché testo e link colorati restino leggibili
// (contrasto almeno 4,5:1 sul pannello) e perché il testo dei pulsanti pieni si legga sul gradiente.

// Le skin (Oceano, Foresta, Sabbia, Lavanda, Tramonto, Giada) cambiano anche gli sfondi: pannelli, barra laterale, bordi e testo.

export type AccentId = "blue" | "sky" | "indigo" | "violet" | "emerald" | "teal" | "orange" | "coral" | "graphite"
  | "fuchsia" | "amber" | "lime"
  | "ocean" | "forest" | "sand" | "lavender" | "sunset" | "jade";

/** Skin tolte: chi le aveva scelte passa alla più simile. */
export const RENAMED_ACCENTS: Record<string, AccentId> = { plum: "lavender", slate: "jade" };

interface AccentVars {
  /** Testo, link, bordi attivi. */
  accent: string;
  /** Secondo colore del gradiente e dei dettagli. */
  accent2: string;
  /** Testo sopra i pulsanti pieni. */
  text: string;
  /** Sfondo tenue (badge, voci attive). */
  soft: string;
  /** Alone del focus. */
  ring: string;
  /** Pulsanti pieni. */
  gradient: string;
  /** Fumetto dei messaggi dell'utente. */
  bubble: string;
}

/** Sfondi e testo di una skin: sostituiscono quelli neutri di styles.css. */
interface SurfaceVars {
  bg: string;
  main: string;
  panel: string;
  panel2: string;
  sidebar: string;
  text: string;
  text2: string;
  muted: string;
  border: string;
  borderStrong: string;
  codeBg: string;
  codeHead: string;
}

export interface Accent {
  id: AccentId;
  light: AccentVars;
  dark: AccentVars;
  /** Solo le skin: sfondi propri in chiaro e in scuro. */
  surfaces?: { light: SurfaceVars; dark: SurfaceVars };
}

/** Predefinito: l'indaco-viola di sempre, già scritto in styles.css. */
export const DEFAULT_ACCENT: AccentId = "indigo";

export const ACCENTS: Accent[] = [
  {
    id: "blue",
    light: { accent: "#2563eb", accent2: "#0284c7", text: "#ffffff", soft: "#e8f0fe", ring: "rgba(37, 99, 235, .18)",
      gradient: "linear-gradient(135deg, #2563eb 0%, #0369a1 100%)", bubble: "#e3edfd" },
    dark: { accent: "#60a5fa", accent2: "#38bdf8", text: "#ffffff", soft: "#172238", ring: "rgba(96, 165, 250, .25)",
      gradient: "linear-gradient(135deg, #2563eb 0%, #0369a1 100%)", bubble: "#1a2a44" },
  },
  {
    id: "sky",
    light: { accent: "#0369a1", accent2: "#0891b2", text: "#ffffff", soft: "#e0f2fe", ring: "rgba(3, 105, 161, .18)",
      gradient: "linear-gradient(135deg, #0369a1 0%, #0e7490 100%)", bubble: "#dff1fc" },
    dark: { accent: "#38bdf8", accent2: "#22d3ee", text: "#ffffff", soft: "#0f2a37", ring: "rgba(56, 189, 248, .25)",
      gradient: "linear-gradient(135deg, #0369a1 0%, #0e7490 100%)", bubble: "#12303d" },
  },
  {
    id: "indigo",
    light: { accent: "#5b4cf0", accent2: "#9a4cf0", text: "#ffffff", soft: "#eeecff", ring: "rgba(91, 76, 240, .18)",
      gradient: "linear-gradient(135deg, #5b4cf0 0%, #9a4cf0 100%)", bubble: "#ecebff" },
    dark: { accent: "#8b7eff", accent2: "#c07bff", text: "#ffffff", soft: "#221f3d", ring: "rgba(139, 126, 255, .25)",
      gradient: "linear-gradient(135deg, #6f5ff7 0%, #8b3ff0 100%)", bubble: "#262243" },
  },
  {
    id: "violet",
    light: { accent: "#7c3aed", accent2: "#c026d3", text: "#ffffff", soft: "#f3e8ff", ring: "rgba(124, 58, 237, .18)",
      gradient: "linear-gradient(135deg, #7c3aed 0%, #a21caf 100%)", bubble: "#f1e6ff" },
    dark: { accent: "#c084fc", accent2: "#e879f9", text: "#ffffff", soft: "#2a1d3d", ring: "rgba(192, 132, 252, .25)",
      gradient: "linear-gradient(135deg, #7c3aed 0%, #a21caf 100%)", bubble: "#2f2145" },
  },
  {
    id: "emerald",
    light: { accent: "#047857", accent2: "#0d9488", text: "#ffffff", soft: "#e3f6ec", ring: "rgba(4, 120, 87, .18)",
      gradient: "linear-gradient(135deg, #047857 0%, #0f766e 100%)", bubble: "#e0f4ea" },
    dark: { accent: "#34d399", accent2: "#2dd4bf", text: "#ffffff", soft: "#12291f", ring: "rgba(52, 211, 153, .25)",
      gradient: "linear-gradient(135deg, #047857 0%, #0f766e 100%)", bubble: "#15301f" },
  },
  {
    id: "teal",
    light: { accent: "#0f766e", accent2: "#0e7490", text: "#ffffff", soft: "#e2f5f3", ring: "rgba(15, 118, 110, .18)",
      gradient: "linear-gradient(135deg, #0f766e 0%, #0e7490 100%)", bubble: "#dff3f1" },
    dark: { accent: "#2dd4bf", accent2: "#22d3ee", text: "#ffffff", soft: "#10292a", ring: "rgba(45, 212, 191, .25)",
      gradient: "linear-gradient(135deg, #0f766e 0%, #0e7490 100%)", bubble: "#133031" },
  },
  {
    id: "orange",
    light: { accent: "#c2410c", accent2: "#d97706", text: "#ffffff", soft: "#fff0e6", ring: "rgba(194, 65, 12, .18)",
      gradient: "linear-gradient(135deg, #c2410c 0%, #b45309 100%)", bubble: "#ffeddc" },
    dark: { accent: "#fb923c", accent2: "#fbbf24", text: "#ffffff", soft: "#33210f", ring: "rgba(251, 146, 60, .25)",
      gradient: "linear-gradient(135deg, #c2410c 0%, #b45309 100%)", bubble: "#3a2512" },
  },
  {
    id: "coral",
    light: { accent: "#be123c", accent2: "#db2777", text: "#ffffff", soft: "#ffe9ee", ring: "rgba(190, 18, 60, .18)",
      gradient: "linear-gradient(135deg, #e11d48 0%, #be185d 100%)", bubble: "#ffe4ea" },
    dark: { accent: "#fb7185", accent2: "#f472b6", text: "#ffffff", soft: "#371a22", ring: "rgba(251, 113, 133, .25)",
      gradient: "linear-gradient(135deg, #e11d48 0%, #be185d 100%)", bubble: "#3d1c27" },
  },
  {
    // Grafite: nessun colore. In scuro i pulsanti pieni sono chiari, quindi con il testo scuro.
    id: "graphite",
    light: { accent: "#3f3f46", accent2: "#71717a", text: "#ffffff", soft: "#ededf0", ring: "rgba(63, 63, 70, .18)",
      gradient: "linear-gradient(135deg, #3f3f46 0%, #18181b 100%)", bubble: "#ececef" },
    dark: { accent: "#d4d4d8", accent2: "#a1a1aa", text: "#18181b", soft: "#26262b", ring: "rgba(212, 212, 216, .22)",
      gradient: "linear-gradient(135deg, #e4e4e7 0%, #a1a1aa 100%)", bubble: "#2a2a30" },
  },
  {
    id: "fuchsia",
    light: { accent: "#a21caf", accent2: "#c026d3", text: "#ffffff", soft: "#fbe8fd", ring: "rgba(162, 28, 175, .18)",
      gradient: "linear-gradient(135deg, #c026d3 0%, #86198f 100%)", bubble: "#f9e5fb" },
    dark: { accent: "#e879f9", accent2: "#f0abfc", text: "#ffffff", soft: "#331a38", ring: "rgba(232, 121, 249, .25)",
      gradient: "linear-gradient(135deg, #c026d3 0%, #86198f 100%)", bubble: "#371c3d" },
  },
  {
    id: "amber",
    light: { accent: "#92400e", accent2: "#d97706", text: "#ffffff", soft: "#fdf1d8", ring: "rgba(146, 64, 14, .18)",
      gradient: "linear-gradient(135deg, #b45309 0%, #92400e 100%)", bubble: "#fcefd4" },
    dark: { accent: "#fbbf24", accent2: "#fcd34d", text: "#ffffff", soft: "#32260c", ring: "rgba(251, 191, 36, .25)",
      gradient: "linear-gradient(135deg, #b45309 0%, #92400e 100%)", bubble: "#362a10" },
  },
  {
    id: "lime",
    light: { accent: "#3f6212", accent2: "#65a30d", text: "#ffffff", soft: "#ecf6d9", ring: "rgba(63, 98, 18, .18)",
      gradient: "linear-gradient(135deg, #4d7c0f 0%, #3f6212 100%)", bubble: "#e9f4d6" },
    dark: { accent: "#a3e635", accent2: "#bef264", text: "#ffffff", soft: "#1f2a10", ring: "rgba(163, 230, 53, .25)",
      gradient: "linear-gradient(135deg, #4d7c0f 0%, #3f6212 100%)", bubble: "#243114" },
  },
  {
    // Oceano: blu notte e ciano.
    id: "ocean",
    light: { accent: "#0e7490", accent2: "#0369a1", text: "#ffffff", soft: "#dcf0f5", ring: "rgba(14, 116, 144, .18)",
      gradient: "linear-gradient(135deg, #0e7490 0%, #0369a1 100%)", bubble: "#d9eaf5" },
    dark: { accent: "#22d3ee", accent2: "#38bdf8", text: "#ffffff", soft: "#0d2c3a", ring: "rgba(34, 211, 238, .25)",
      gradient: "linear-gradient(135deg, #0e7490 0%, #0369a1 100%)", bubble: "#13304a" },
    surfaces: {
      light: { bg: "#eef3f8", main: "#f5f8fc", panel: "#ffffff", panel2: "#e9f0f7", sidebar: "#e4ecf5", text: "#0f1c2e", text2: "#33475e",
        muted: "#566a80", border: "#d9e3ee", borderStrong: "#c3d1e0", codeBg: "#eef3f8", codeHead: "#e3ebf4" },
      dark: { bg: "#07111d", main: "#0a1626", panel: "#0f1d30", panel2: "#14253b", sidebar: "#081320", text: "#e6eef7", text2: "#b7c6d8",
        muted: "#8ba0b8", border: "#1c2e45", borderStrong: "#27405e", codeBg: "#0b1828", codeHead: "#12223a" },
    },
  },
  {
    // Foresta: verde prato, accento verde.
    id: "forest",
    light: { accent: "#166534", accent2: "#16a34a", text: "#ffffff", soft: "#e2f2e3", ring: "rgba(22, 101, 52, .18)",
      gradient: "linear-gradient(135deg, #15803d 0%, #166534 100%)", bubble: "#e2efdc" },
    dark: { accent: "#4ade80", accent2: "#86efac", text: "#ffffff", soft: "#16291a", ring: "rgba(74, 222, 128, .25)",
      gradient: "linear-gradient(135deg, #15803d 0%, #166534 100%)", bubble: "#1d331c" },
    surfaces: {
      light: { bg: "#f2f5ee", main: "#f8faf5", panel: "#ffffff", panel2: "#edf2e7", sidebar: "#e8eee1", text: "#14201a", text2: "#36463c",
        muted: "#566759", border: "#dce5d3", borderStrong: "#c8d4bd", codeBg: "#f1f5ec", codeHead: "#e6ede0" },
      dark: { bg: "#0d120a", main: "#11180d", panel: "#172012", panel2: "#1e2a17", sidebar: "#0e140b", text: "#e8f0e6", text2: "#bfcfbc",
        muted: "#8fa38c", border: "#26341d", borderStrong: "#34472a", codeBg: "#131b0f", codeHead: "#1a2414" },
    },
  },
  {
    // Sabbia: beige caldo, accento caramello.
    id: "sand",
    light: { accent: "#854d0e", accent2: "#a16207", text: "#ffffff", soft: "#f5ead3", ring: "rgba(133, 77, 14, .18)",
      gradient: "linear-gradient(135deg, #a16207 0%, #854d0e 100%)", bubble: "#f1e6d2" },
    dark: { accent: "#eab308", accent2: "#facc15", text: "#ffffff", soft: "#33290f", ring: "rgba(234, 179, 8, .25)",
      gradient: "linear-gradient(135deg, #a16207 0%, #854d0e 100%)", bubble: "#352a17" },
    surfaces: {
      light: { bg: "#f6f1ea", main: "#faf7f2", panel: "#fffdf9", panel2: "#f2ebe1", sidebar: "#efe7db", text: "#241a12", text2: "#4a3b2e",
        muted: "#6b5a4a", border: "#e8dfd2", borderStrong: "#d8cbb9", codeBg: "#f5efe6", codeHead: "#ece4d8" },
      dark: { bg: "#14100c", main: "#1a1510", panel: "#221b15", panel2: "#2b231b", sidebar: "#15110d", text: "#f2ebe2", text2: "#d0c4b5",
        muted: "#a8998a", border: "#352b22", borderStrong: "#4a3d30", codeBg: "#1d1712", codeHead: "#272019" },
    },
  },
  {
    // Lavanda: lilla chiaro o notte viola, accento violetto.
    id: "lavender",
    light: { accent: "#6d28d9", accent2: "#8b5cf6", text: "#ffffff", soft: "#ede7fd", ring: "rgba(109, 40, 217, .18)",
      gradient: "linear-gradient(135deg, #7c3aed 0%, #5b21b6 100%)", bubble: "#e9e3fb" },
    dark: { accent: "#a78bfa", accent2: "#c4b5fd", text: "#ffffff", soft: "#251f40", ring: "rgba(167, 139, 250, .25)",
      gradient: "linear-gradient(135deg, #7c3aed 0%, #5b21b6 100%)", bubble: "#2a2346" },
    surfaces: {
      light: { bg: "#f4f2fb", main: "#f9f8fd", panel: "#ffffff", panel2: "#efecf9", sidebar: "#ebe7f7", text: "#1a1630", text2: "#3f3a5c",
        muted: "#5f5980", border: "#e2ddf2", borderStrong: "#cfc8e8", codeBg: "#f2f0fa", codeHead: "#e8e4f6" },
      dark: { bg: "#0f0d1a", main: "#131122", panel: "#19162b", panel2: "#211d37", sidebar: "#100e1c", text: "#ece9f8", text2: "#c4bfdd",
        muted: "#9a94b8", border: "#2a2545", borderStrong: "#3a345c", codeBg: "#151227", codeHead: "#1e1a33" },
    },
  },
  {
    // Tramonto: pesca chiaro o bruno caldo, accento arancio.
    id: "sunset",
    light: { accent: "#b13a0a", accent2: "#ea580c", text: "#ffffff", soft: "#fde6d6", ring: "rgba(177, 58, 10, .18)",
      gradient: "linear-gradient(135deg, #c2410c 0%, #9a3412 100%)", bubble: "#fbe3d2" },
    dark: { accent: "#fb923c", accent2: "#fdba74", text: "#ffffff", soft: "#3a2212", ring: "rgba(251, 146, 60, .25)",
      gradient: "linear-gradient(135deg, #c2410c 0%, #9a3412 100%)", bubble: "#3d2414" },
    surfaces: {
      light: { bg: "#fbf3ec", main: "#fdf8f4", panel: "#ffffff", panel2: "#f8ede4", sidebar: "#f5e7db", text: "#26170d", text2: "#4d3626",
        muted: "#6e5241", border: "#f0e0d2", borderStrong: "#e2cbb8", codeBg: "#f9f0e8", codeHead: "#f2e5d9" },
      dark: { bg: "#150d07", main: "#1b110a", panel: "#23170e", panel2: "#2d1e13", sidebar: "#160e08", text: "#f6ebe2", text2: "#d8c3b2",
        muted: "#ad9583", border: "#3a2718", borderStrong: "#503622", codeBg: "#1e140c", codeHead: "#2a1c11" },
    },
  },
  {
    // Giada: verde acqua profondo, accento smeraldo.
    id: "jade",
    light: { accent: "#047857", accent2: "#0d9488", text: "#ffffff", soft: "#dcf2e9", ring: "rgba(4, 120, 87, .18)",
      gradient: "linear-gradient(135deg, #047857 0%, #065f46 100%)", bubble: "#dcf0e8" },
    dark: { accent: "#34d399", accent2: "#5eead4", text: "#ffffff", soft: "#0f2e25", ring: "rgba(52, 211, 153, .25)",
      gradient: "linear-gradient(135deg, #047857 0%, #065f46 100%)", bubble: "#133a2e" },
    surfaces: {
      light: { bg: "#eef6f3", main: "#f5faf8", panel: "#ffffff", panel2: "#e8f3ef", sidebar: "#e2efea", text: "#0f1f1a", text2: "#31463f",
        muted: "#4f645c", border: "#d6e6df", borderStrong: "#bfd6cc", codeBg: "#edf5f2", codeHead: "#e1eee9" },
      dark: { bg: "#06120f", main: "#091814", panel: "#0d201b", panel2: "#122a23", sidebar: "#07140f", text: "#e4f2ed", text2: "#b6cdc5",
        muted: "#88a49a", border: "#1a3a31", borderStrong: "#245045", codeBg: "#0a1b17", codeHead: "#102620" },
    },
  },
];

const byId = (id: AccentId) => ACCENTS.find((a) => a.id === id)!;
/** Solo colore d'accento, nell'ordine dei colori (due righe da sei). */
export const COLORS = (["blue", "sky", "teal", "emerald", "lime", "amber", "orange", "coral", "fuchsia", "violet", "indigo", "graphite"] as const)
  .map(byId);
/** Sfondo e accento insieme (una riga da sei). */
export const SKINS = (["ocean", "forest", "sand", "lavender", "sunset", "jade"] as const).map(byId);

export function isAccent(value: unknown): value is AccentId {
  return ACCENTS.some((a) => a.id === value);
}

function block(v: AccentVars, s?: SurfaceVars): string {
  const accent = `--accent: ${v.accent}; --accent-2: ${v.accent2}; --accent-text: ${v.text}; --accent-soft: ${v.soft}; ` +
    `--accent-ring: ${v.ring}; --gradient: ${v.gradient}; --user-bubble: ${v.bubble};`;
  if (!s) return accent;
  return `${accent} --bg: ${s.bg}; --main: ${s.main}; --panel: ${s.panel}; --panel-2: ${s.panel2}; --sidebar: ${s.sidebar}; ` +
    `--text: ${s.text}; --text-2: ${s.text2}; --muted: ${s.muted}; --border: ${s.border}; --border-strong: ${s.borderStrong}; ` +
    `--code-bg: ${s.codeBg}; --code-head: ${s.codeHead};`;
}

/** Regole CSS dell'accento (e degli sfondi, per le skin): chiaro di base, scuro quando lo chiede il sistema. */
export function accentCss(id: AccentId): string {
  const a = ACCENTS.find((x) => x.id === id) ?? ACCENTS.find((x) => x.id === DEFAULT_ACCENT)!;
  return `:root { ${block(a.light, a.surfaces?.light)} }\n` +
    `@media (prefers-color-scheme: dark) { :root { ${block(a.dark, a.surfaces?.dark)} } }`;
}

const STYLE_ID = "hexagon-accent";

/** Applica l'accento: un foglio di stile dopo styles.css, che a pari specificità prevale. Il predefinito non serve. */
export function applyAccent(id: AccentId | undefined): void {
  if (typeof document === "undefined") return;
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!id || id === DEFAULT_ACCENT) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement("style");
    el.id = STYLE_ID;
  }
  el.textContent = accentCss(id);
  // Sempre in fondo al <head>: anche se Vite aggiunge altri fogli dopo, l'accento resta l'ultimo.
  document.head.appendChild(el);
}
