// @vitest-environment node
// @ts-nocheck - prova script Node: i tipi di Node non fanno parte del progetto.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildManifest, checkAssets, checkLocalFiles, generateKeys, installerName, releaseFiles, sha256Hex } from "../../scripts/release-lib.mjs";
import { publishRelease } from "../../scripts/release-github.mjs";

type Asset = { name: string; digest: string };
type Release = { tag_name: string; draft: boolean; assets: Asset[] };

const keys = generateKeys() as { privatePem: string; publicB64: string };
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function releaseDir(version = "1.2.3") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hexagon-test-"));
  dirs.push(dir);
  const data = Buffer.from("MZ installer finto");
  fs.writeFileSync(path.join(dir, installerName(version)), data);
  fs.writeFileSync(path.join(dir, "hexagon.exe"), data);
  fs.writeFileSync(path.join(dir, "latest.json"), JSON.stringify(buildManifest({ version, notes: "- novità", data, privatePem: keys.privatePem })));
  return dir;
}

/** GitHub finto: una bozza con l'installer della CI, aggiornata da upload, delete-asset ed edit. */
function fakeGitHub({ conclusion = "success", releases }: { conclusion?: string; releases?: Release[] } = {}) {
  const list = releases ?? [
    { tag_name: "v1.2.3", draft: true, assets: [{ name: installerName("1.2.3"), digest: "sha256:della-ci" }, { name: "Hexagon_1.2.3_x64_it-IT.msi", digest: "sha256:msi" }] },
  ];
  const calls: string[] = [];
  const gh = (args: string[]) => {
    const [a, b] = args;
    calls.push(`${a} ${b}`);
    if (a === "run" && b === "list") return JSON.stringify([{ databaseId: 7, headSha: "abc" }]);
    if (a === "run" && b === "view") return JSON.stringify({ conclusion });
    if (a === "api") return JSON.stringify(list);
    if (b === "upload") {
      for (const p of args.slice(3, args.indexOf("--repo"))) {
        const name = path.basename(p);
        list[0].assets = list[0].assets.filter((x) => x.name !== name).concat({ name, digest: `sha256:${sha256Hex(fs.readFileSync(p))}` });
      }
    }
    if (b === "delete-asset") list[0].assets = list[0].assets.filter((x) => x.name !== args[3]);
    if (b === "edit" && args.includes("--draft=false")) list[0].draft = false;
    return "";
  };
  return { gh, calls, list };
}

const publish = (dir: string, gh: (args: string[]) => string, answer = true) =>
  publishRelease({ version: "1.2.3", commit: "abc", dir, publicB64: keys.publicB64, gh, confirm: async () => answer, log: () => {}, wait: async () => {} });

describe("file locali", () => {
  const check = (dir: string, publicB64 = keys.publicB64) =>
    checkLocalFiles({ version: "1.2.3", read: (n: string) => fs.readFileSync(path.join(dir, n)), publicB64 });

  it("accetta solo installer e manifesto coerenti e firmati", () => {
    const dir = releaseDir();
    expect(check(dir).version).toBe("1.2.3");
    expect(() => check(dir, (generateKeys() as { publicB64: string }).publicB64)).toThrow(/firma/);
    fs.writeFileSync(path.join(dir, "hexagon.exe"), "altro");
    expect(() => check(dir)).toThrow(/hexagon\.exe non corrisponde/);
  });

  it("segnala file mancanti o diversi su GitHub", () => {
    expect(checkAssets([{ name: "a", digest: "sha256:1" }], { a: "sha256:2", b: "sha256:3" })).toEqual(["a su GitHub è diverso da quello locale", "manca b"]);
  });
});

describe("pubblicazione su GitHub", () => {
  it("sostituisce l'installer della CI, toglie il .msi e pubblica", async () => {
    const hub = fakeGitHub();
    expect(await publish(releaseDir(), hub.gh)).toBe("pubblicata");
    expect(hub.list[0].draft).toBe(false);
    expect(hub.list[0].assets.map((a) => a.name).sort()).toEqual(releaseFiles("1.2.3").sort());
    expect(hub.list[0].assets.every((a) => a.digest !== "sha256:della-ci")).toBe(true);
  });

  it("senza conferma lascia la bozza", async () => {
    const hub = fakeGitHub();
    expect(await publish(releaseDir(), hub.gh, false)).toBe("bozza");
    expect(hub.list[0].draft).toBe(true);
  });

  it("non tocca la release se la build è fallita o le release sono due", async () => {
    const failed = fakeGitHub({ conclusion: "failure" });
    await expect(publish(releaseDir(), failed.gh)).rejects.toThrow(/non è riuscita/);
    expect(failed.calls).not.toContain("release upload");
    const draft = { tag_name: "v1.2.3", draft: true, assets: [] };
    const double = fakeGitHub({ releases: [draft, { ...draft }] });
    await expect(publish(releaseDir(), double.gh)).rejects.toThrow(/2 release/);
    expect(double.calls).not.toContain("release upload");
  });

  it("non sovrascrive i file di una release già pubblicata", async () => {
    const hub = fakeGitHub({ releases: [{ tag_name: "v1.2.3", draft: false, assets: [] }] });
    await expect(publish(releaseDir(), hub.gh)).rejects.toThrow(/manca/);
    expect(hub.calls).not.toContain("release upload");
  });
});
