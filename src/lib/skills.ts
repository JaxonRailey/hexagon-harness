import type { AppConfig, Skill } from "../types";
import { backend } from "./backend";

/** Legge il frontmatter YAML semplice (chiave: valore) di un file SKILL.md. */
export function parseSkill(text: string, folder: string): Skill {
  const normalized = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta: Record<string, string> = {};
  let body = normalized;
  if (match) {
    body = match[2];
    let key = "";
    for (const line of match[1].split("\n")) {
      const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (kv) {
        key = kv[1];
        meta[key] = kv[2].trim();
      } else if (key && /^\s+\S/.test(line)) {
        // Valore su più righe (stile YAML "piegato").
        meta[key] = (meta[key] + " " + line.trim()).trim();
      }
    }
    for (const k of Object.keys(meta)) {
      meta[k] = meta[k].replace(/^[>|]-?\s*/, "").replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  return {
    name: meta.name || folder,
    description: meta.description || "",
    body: body.trim(),
    folder,
    ...(meta.loop === "true" ? { loop: true } : {}),
  };
}

export async function listSkills(): Promise<Skill[]> {
  const b = await backend();
  const dirs = (await b.list(null, "skills")).filter((e) => e.isDir);
  const skills: Skill[] = [];
  for (const dir of dirs) {
    const text = await b.read(null, `skills/${dir.name}/SKILL.md`).catch(() => null);
    if (text !== null) skills.push(parseSkill(text, dir.name));
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name, "it"));
}

/** Skill accese: quelle spente con lo switch (`config.disabledSkills`) non arrivano al modello. */
export function enabledSkills(skills: Skill[], config: Pick<AppConfig, "disabledSkills">): Skill[] {
  const off = config.disabledSkills;
  return off?.length ? skills.filter((s) => !off.includes(s.folder)) : skills;
}

/** Elenco delle skill spente dopo lo switch; vuoto = il campo sparisce da config.json. */
export function setSkillEnabled(disabled: string[] | undefined, folder: string, on: boolean): string[] | undefined {
  const next = (disabled ?? []).filter((f) => f !== folder);
  if (!on) next.push(folder);
  return next.length ? next : undefined;
}

export async function deleteSkill(folder: string): Promise<void> {
  await (await backend()).remove(null, `skills/${folder}`);
}

/** Elenco delle skill da mettere nel system prompt: solo nome e descrizione. */
export function skillsPrompt(skills: Skill[]): string {
  if (!skills.length) return "";
  return (
    "## Skill disponibili\n" +
    "Hai a disposizione queste skill. Quando una è utile per la richiesta, caricane le istruzioni con lo strumento `load_skill` prima di rispondere.\n\n" +
    skills.map((s) => `- **${s.name}**: ${s.description || "(nessuna descrizione)"}${s.loop ? " (ciclica: dopo averla caricata avviala con `loop_start`)" : ""}`).join("\n")
  );
}
