import { beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error script Node senza tipi
import { buildManifest, bumpVersion, generateKeys } from "../../scripts/release-lib.mjs";

// Rete finta: manifesto e installer serviti da una mappa.
const served = new Map<string, Response | (() => Response)>();
vi.mock("./backend", () => ({
  backend: async () => ({
    desktop: true,
    async fetch(url: string) {
      const hit = served.get(url.split("?")[0]);
      if (!hit) throw new TypeError("error sending request for url");
      return typeof hit === "function" ? hit() : hit;
    },
  }),
}));

const { canSelfUpdate, checkUpdate, compareVersions, downloadVerified, parseManifest, verifyManifest } = await import("./updater");

describe("canSelfUpdate", () => {
  it("installa da solo solo su Windows", () => {
    expect(canSelfUpdate("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/120")).toBe(true);
    expect(canSelfUpdate("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15")).toBe(false);
    expect(canSelfUpdate("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toBe(false);
    expect(canSelfUpdate("")).toBe(true);
  });
});

const keys = generateKeys() as { privatePem: string; publicB64: string };
const other = generateKeys() as { privatePem: string; publicB64: string };
const installer = new TextEncoder().encode("MZ installer finto");
const URL_JSON = "http://127.0.0.1:1/latest.json";

function manifest(version = "0.2.0", privatePem = keys.privatePem) {
  return buildManifest({ version, notes: "- novità", data: installer, privatePem, repo: "http://127.0.0.1:1" });
}

beforeEach(() => served.clear());

describe("versioni", () => {
  it("confronta i numeri, non il testo", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("0.2.0", "0.2.0")).toBe(0);
    expect(compareVersions("0.1.9", "0.2.0")).toBeLessThan(0);
    expect(compareVersions("v1.0", "0.99.99")).toBeGreaterThan(0);
  });
});

describe("firma", () => {
  it("accetta solo manifesti firmati con la chiave dell'app", async () => {
    const m = parseManifest(manifest());
    expect(await verifyManifest(m, keys.publicB64)).toBe(true);
    expect(await verifyManifest(m, other.publicB64)).toBe(false);
    expect(await verifyManifest(m, "")).toBe(false);
  });

  it("rifiuta una firma riusata per un'altra versione o un hash cambiato", async () => {
    const m = parseManifest(manifest("0.2.0"));
    expect(await verifyManifest({ ...m, version: "0.3.0" }, keys.publicB64)).toBe(false);
    expect(await verifyManifest({ ...m, sha256: "0".repeat(64) }, keys.publicB64)).toBe(false);
  });

  it("indica l'installer nella release di GitHub", () => {
    const m = buildManifest({ version: "0.2.0", notes: "", data: installer, privatePem: keys.privatePem });
    expect(m.url).toBe("https://github.com/JaxonRailey/hexagon-harness/releases/download/v0.2.0/Hexagon_0.2.0_x64-setup.exe");
  });

  it("rifiuta manifesti incompleti", () => {
    expect(() => parseManifest({ version: "0.2.0" })).toThrow(/non è valido/);
    expect(() => parseManifest(null)).toThrow();
  });
});

describe("controllo all'avvio", () => {
  it("propone solo versioni più nuove e firmate", async () => {
    served.set(URL_JSON, () => new Response(JSON.stringify(manifest("0.2.0"))));
    expect((await checkUpdate("0.1.0", { url: URL_JSON, publicKey: keys.publicB64 }))?.version).toBe("0.2.0");
    expect(await checkUpdate("0.2.0", { url: URL_JSON, publicKey: keys.publicB64 })).toBeNull();
    // Firmato con un'altra chiave: errore nel controllo manuale, nulla all'avvio.
    served.set(URL_JSON, () => new Response(JSON.stringify(manifest("0.2.0", other.privatePem))));
    await expect(checkUpdate("0.1.0", { url: URL_JSON, publicKey: keys.publicB64 })).rejects.toThrow(/firma/);
    expect(await checkUpdate("0.1.0", { url: URL_JSON, publicKey: keys.publicB64, quiet: true })).toBeNull();
  });

  it("senza rete all'avvio non succede nulla", async () => {
    expect(await checkUpdate("0.1.0", { url: URL_JSON, publicKey: keys.publicB64, quiet: true })).toBeNull();
    await expect(checkUpdate("0.1.0", { url: URL_JSON, publicKey: keys.publicB64 })).rejects.toThrow(/non riuscito/);
  });

  it("senza chiave configurata non controlla", async () => {
    served.set(URL_JSON, () => new Response(JSON.stringify(manifest("0.2.0"))));
    expect(await checkUpdate("0.1.0", { url: URL_JSON, publicKey: "" })).toBeNull();
  });
});

describe("download", () => {
  it("restituisce il file solo se l'hash è quello firmato", async () => {
    const m = parseManifest(manifest());
    served.set(m.url, () => new Response(installer, { headers: { "content-length": String(installer.length) } }));
    const progress: number[] = [];
    expect(await downloadVerified(m, (r) => progress.push(r))).toEqual(installer);
    expect(progress.at(-1)).toBe(1);
    served.set(m.url, () => new Response(new TextEncoder().encode("MZ installer alterato")));
    await expect(downloadVerified(m)).rejects.toThrow(/non corrisponde/);
  });
});

describe("rilascio", () => {
  it("aggiorna la versione nei tre file", () => {
    const out = bumpVersion({
      packageJson: '{"name":"harness","version":"0.1.0"}',
      tauriConf: '{"productName":"Hexagon","version":"0.1.0"}',
      cargoToml: '[package]\nname = "hexagon"\nversion = "0.1.0"\n\n[dependencies]\ntauri = { version = "2" }\n',
    }, "0.2.0");
    expect(JSON.parse(out.packageJson).version).toBe("0.2.0");
    expect(JSON.parse(out.tauriConf).version).toBe("0.2.0");
    expect(out.cargoToml).toContain('version = "0.2.0"');
    expect(out.cargoToml).toContain('tauri = { version = "2" }');
    expect(() => bumpVersion({ packageJson: "{}", tauriConf: "{}", cargoToml: "" }, "2")).toThrow(/non valida/);
  });
});
