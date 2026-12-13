import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const host = process.env.TAURI_DEV_HOST;

// Il parser precompilato contiene sia il motore sia tutte le grammatiche JSON.
// Separa i dati senza modificare le stringhe generate o il codice di parsing.
function mermaidGrammars(): Plugin {
  const id = "virtual:mermaid-grammars";
  const grammars = new Map<string, string[]>();
  return {
    name: "mermaid-grammars",
    apply: "build",
    transform(code, file) {
      if (!file.includes("/@mermaid-js/parser/") || !file.endsWith(".mjs")) return;
      const data: string[] = [];
      const result = code.replace(/loadGrammarFromJson\(((`|')\{"\$type":"Grammar",[^\n]*\}\2)\)/g,
        (_, literal) => `loadGrammarFromJson(mermaidGrammars[${data.push(literal) - 1}])`);
      if (!data.length) return;
      const key = id + ":" + file;
      grammars.set(key, data);
      return `import mermaidGrammars from ${JSON.stringify(key)};\n${result}`;
    },
    resolveId(source) {
      if (grammars.has(source)) return "\0" + source;
    },
    load(source) {
      const data = grammars.get(source.slice(1));
      if (data) return `export default [${data.join(",")}];`;
    },
  };
}

// https://v2.tauri.app/start/frontend/vite/
export default defineConfig({
  plugins: [react(), mermaidGrammars()],
  resolve: {
    alias: {
      "elkjs/lib/elk.bundled.js": fileURLToPath(new URL("./src/lib/mermaidElk.ts", import.meta.url)),
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: "es2022",
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "mermaid-grammars", test: /virtual:mermaid-grammars/ },
            { name: "react", test: /node_modules\/(react|react-dom|scheduler)\// },
          ],
        },
      },
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
