// Provider finto compatibile con l'API OpenAI, per provare l'interfaccia senza chiave reale.
// Avvio: npm run mock-provider  →  URL base http://127.0.0.1:8787/v1
//
// Comportamento:
// - "/v1/models" restituisce due modelli;
// - se ci sono strumenti e il messaggio contiene "file", chiama list_files e poi read_file;
// - se il messaggio contiene "scrivi", chiama write_file ("scrivi lungo": un file lungo, un pezzo alla volta);
// - se il messaggio contiene "ragiona", fa attendere e trasmette il ragionamento prima del testo;
// - "ricorda che …" chiama remember (globale); "ricorda per il progetto che …" con scope "project";
// - in modalità Plan, se il messaggio contiene "piano", fa due domande con ask_user e poi propone il piano;
// - con una skill ciclica, "loop" avvia il loop: scrive giro-N.md per tre giri, poi chiama loop_finish;
// - se nel system prompt ci sono fonti, la risposta cita [1];
// - altrimenti risponde in streaming con un testo Markdown.
import http from "node:http";

const PORT = Number(process.env.PORT ?? 8787);

const MARKDOWN_SAMPLE = [
  "## Esempio di Markdown",
  "",
  "Testo in **grassetto**, *corsivo*, ~~barrato~~, `codice` e un [link](https://example.com).",
  "",
  "> Una citazione, con un elenco:",
  "> - primo",
  "> - secondo",
  "",
  "### Attività",
  "- [x] Fatto",
  "- [ ] Da fare",
  "",
  "| Linguaggio | Tipizzazione | Anno |",
  "|---|:---:|---:|",
  "| TypeScript | statica | 2012 |",
  "| Python | dinamica | 1991 |",
  "",
  "```typescript",
  "function somma(a: number, b: number): number {",
  "  // restituisce la somma",
  "  return a + b;",
  "}",
  "```",
  "",
  "Formula in linea \\(E = mc^2\\) e a blocco:",
  "",
  "$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$",
  "",
  "```mermaid",
  "flowchart LR",
  "  A[Domanda] --> B{Knowledge?}",
  "  B -- sì --> C[Cerca fonti]",
  "  B -- no --> D[Risposta]",
  "  C --> D",
  "```",
  "",
  "1. Primo punto",
  "2. Secondo punto",
  "",
  "---",
  "Fine dell'esempio.",
].join("\n");

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
  res.end(JSON.stringify(body));
}

function chunk(delta, finish = null) {
  return `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

async function streamParts(res, parts) {
  // Come FreeLLMAPI: dice quale modello ha davvero risposto.
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "x-routed-via",
    "x-routed-via": "mistral/mistral-small-latest",
  });
  for (const p of parts) {
    res.write(p);
    await new Promise((r) => setTimeout(r, 25));
  }
  res.end("data: [DONE]\n\n");
}

function toolCall(name, args) {
  const json = JSON.stringify(args);
  const id = "call_" + Math.random().toString(36).slice(2, 8);
  return [
    chunk({ tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: "" } }] }),
    ...json.match(/.{1,24}/gs).map((part) => chunk({ tool_calls: [{ index: 0, function: { arguments: part } }] })),
    chunk({}, "tool_calls"),
  ];
}

function text(content) {
  return [...content.match(/.{1,12}/gs).map((c) => chunk({ content: c })), chunk({}, "stop")];
}

const server = http.createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    });
    return res.end();
  }
  if (req.url === "/v1/models") {
    return send(res, 200, { object: "list", data: [{ id: "mock-veloce" }, { id: "mock-grande" }] });
  }
  if (req.url !== "/v1/chat/completions" || req.method !== "POST") return send(res, 404, { error: { message: "Non trovato" } });
  if (req.headers.authorization !== "Bearer test") return send(res, 401, { error: { message: "Chiave API non valida" } });

  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", async () => {
    const body = JSON.parse(raw);
    // Con stream_options.include_usage aggiunge in fondo un pezzo con i token, come OpenAI.
    const stream = (res, parts) => {
      if (!body.stream_options?.include_usage) return streamParts(res, parts);
      const output = parts.join("").length;
      const usage = `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: Math.ceil(raw.length / 4), completion_tokens: Math.ceil(output / 12), total_tokens: 0 } })}\n\n`;
      return streamParts(res, [...parts, usage]);
    };
    const msgs = body.messages;
    const last = msgs[msgs.length - 1];
    const system = msgs[0]?.content ?? "";
    const toolNames = (body.tools ?? []).map((t) => t.function.name);
    // Con le immagini il contenuto è un elenco di parti (testo + image_url).
    const textOf = (c) => (Array.isArray(c) ? c.filter((p) => p.type === "text").map((p) => p.text).join(" ") : String(c ?? ""));
    const userMsg = [...msgs].reverse().find((m) => m.role === "user" && !textOf(m.content).startsWith("Immagini restituite"));
    const lastUser = textOf(userMsg?.content);
    const imageCount = msgs.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((p) => p.type === "image_url").length;
    const done = new Set(msgs.filter((m) => m.role === "assistant").flatMap((m) => (m.tool_calls ?? []).map((c) => c.function.name)));

    // Modalità "Più agenti": coordinatore, sotto-agenti e revisore si riconoscono dal system prompt.
    if (system.includes("## Coordinatore")) {
      if (/singolo/i.test(lastUser)) return stream(res, text('{"parallel": false}'));
      if (toolNames.includes("list_files") && !done.has("list_files")) return stream(res, toolCall("list_files", { path: "" }));
      const proposal = {
        parallel: true,
        contracts: "La pagina carica `stile.css` e usa la classe `.titolo` per il titolo.",
        tasks: [
          { title: "Pagina HTML", instructions: "Crea pagina.html con un titolo che usa la classe .titolo e collega stile.css.", area: ["pagina.html"], context: "La cartella è piccola." },
          { title: "Foglio di stile", instructions: "Crea stile.css con lo stile della classe .titolo.", area: ["stile.css"] },
          { title: "Analisi del progetto", instructions: "Elenca i file presenti e riassumi in due righe com'è organizzato il progetto.", area: [] },
        ],
      };
      return stream(res, text("```json\n" + JSON.stringify(proposal, null, 2) + "\n```"));
    }
    const agent = system.match(/## Agente «([^»]+)»/);
    if (agent) {
      const title = agent[1];
      if (/errore/i.test(lastUser) && title === "Foglio di stile") {
        return send(res, 500, { error: { message: "Errore simulato del provider per l'agente «Foglio di stile»" } });
      }
      const area = system.match(/Puoi modificare \*\*solo\*\* questi file e cartelle: «([^»]+)»/)?.[1];
      if (area && toolNames.includes("write_file") && !done.has("write_file")) {
        const content = area.endsWith(".css")
          ? ".titolo {\n  color: #5b4cf0;\n  font-family: system-ui, sans-serif;\n}\n"
          : '<!doctype html>\n<html lang="it">\n<head>\n  <meta charset="utf-8">\n  <title>Prova</title>\n  <link rel="stylesheet" href="stile.css">\n</head>\n<body>\n  <h1 class="titolo">Ciao da più agenti</h1>\n</body>\n</html>\n';
        return stream(res, toolCall("write_file", { path: area, content }));
      }
      if (!area && toolNames.includes("list_files") && !done.has("list_files")) return stream(res, toolCall("list_files", { path: "", recursive: true }));
      // Un po' di attesa, così si vedono gli agenti lavorare insieme.
      await new Promise((r) => setTimeout(r, 1200));
      return stream(res, text(area ? `Ho creato **${area}** rispettando le regole comuni.` : "Il progetto ha pochi file; nessuna modifica fatta."));
    }
    if (system.includes("## Revisore")) {
      if (toolNames.includes("read_file") && !done.has("read_file") && /pagina\.html/.test(lastUser)) return stream(res, toolCall("read_file", { path: "pagina.html" }));
      if (toolNames.includes("run_command") && !done.has("run_command")) {
        return stream(res, toolCall("run_command", { command: process.platform === "win32" ? "dir /b" : "ls", timeout_seconds: 30 }));
      }
      return stream(res, text("## Riepilogo\n\nGli agenti hanno lavorato in parallelo:\n\n- **Pagina HTML**: `pagina.html` collegata a `stile.css`.\n- **Foglio di stile**: classe `.titolo`.\n\nHo controllato che i pezzi combacino. Tutto a posto."));
    }
    if (system.startsWith("Riassumi la conversazione")) {
      return stream(res, text("- L'utente sta provando Hexagon con il provider finto.\n- Sono stati letti e modificati alcuni file.\n- Prossimo passo: continuare le prove."));
    }
    if ((last.role === "user" || last.role === "tool") && /piano/i.test(lastUser) && toolNames.includes("ask_user")) {
      // Solo le domande di questo turno (dopo l'ultimo messaggio dell'utente).
      const turn = msgs.slice(msgs.map((m) => m.role).lastIndexOf("user"));
      const asked = turn.filter((m) => m.role === "assistant").flatMap((m) => m.tool_calls ?? []).filter((c) => c.function.name === "ask_user").length;
      const questions = [
        { question: "Per quale piattaforma è il progetto?", options: ["Web", "Desktop", "Mobile"] },
        { question: "Che livello di dettaglio vuoi nel piano?", options: ["Sintetico", "Passo per passo", "Con stime dei tempi"] },
      ];
      if (asked < questions.length) return stream(res, toolCall("ask_user", questions[asked]));
      const answers = turn.filter((m) => m.role === "tool").map((m) => String(m.content).replace("Risposta dell'utente: ", ""));
      return stream(res, text(`## Piano

Risposte ricevute: ${answers.join(", ")}.

1. Analisi
2. Implementazione
3. Verifica`));
    }
    if (system.includes("## Loop attivo")) {
      if (last.role === "tool") return stream(res, text("Giro completato."));
      const turn = Number(/giro (\d+)/i.exec(lastUser)?.[1] ?? 1);
      if (turn > 3) return stream(res, toolCall("loop_finish", { summary: "Tre giri completati." }));
      return stream(res, toolCall("write_file", { path: `giro-${turn}.md`, content: `Giro ${turn}\n` }));
    }
    const cyclic = /\*\*([^*]+)\*\*:.*\(ciclica:/.exec(system)?.[1];
    if (cyclic && /loop/i.test(lastUser) && toolNames.includes("loop_start")) {
      if (last.role === "user") return stream(res, toolCall("load_skill", { name: cyclic }));
      if (!done.has("loop_start")) return stream(res, toolCall("loop_start", { skill: cyclic, goal: lastUser }));
    }
    if (last.role === "user" || last.role === "tool") {
      if (/esegui/i.test(lastUser) && toolNames.includes("run_command") && !done.has("run_command")) {
        const command = process.platform === "win32" ? "echo città && dir /b" : "echo città && ls";
        return stream(res, toolCall("run_command", { command, timeout_seconds: 30 }));
      }
      if (/file/i.test(lastUser) && toolNames.includes("list_files") && !done.has("list_files")) {
        return stream(res, toolCall("list_files", { path: "", recursive: true }));
      }
      if (/file/i.test(lastUser) && toolNames.includes("read_file") && !done.has("read_file")) {
        return stream(res, toolCall("read_file", { path: "README.md" }));
      }
      const sumTool = toolNames.find((n) => n.startsWith("mcp__") && n.endsWith("__somma"));
      if (/somma/i.test(lastUser) && sumTool && !done.has(sumTool)) {
        return stream(res, toolCall(sumTool, { a: 2, b: 3 }));
      }
      // "ricorda che X" salva X nella memoria; "ricorda per il progetto che X" nella memoria del progetto.
      const fact = /ricorda(?: per il progetto)? che (.+)/i.exec(lastUser)?.[1];
      // Solo dopo l'ultimo messaggio dell'utente: in una chat si può ricordare più volte.
      const rememberedNow = msgs.slice(msgs.findLastIndex((m) => m.role === "user")).some((m) => m.tool_calls?.some((c) => c.function.name === "remember"));
      if (fact && toolNames.includes("remember") && !rememberedNow) {
        const scope = /per il progetto/i.test(lastUser) ? "project" : "global";
        return stream(res, toolCall("remember", { text: fact.trim(), scope }));
      }
      if (/scrivi/i.test(lastUser) && toolNames.includes("write_file") && !done.has("write_file")) {
        const lines = Array.from({ length: 120 }, (_, i) => `- Riga ${i + 1} del file scritto dal provider finto.`);
        const content = /lungo/i.test(lastUser) ? `# Note lunghe\n\n${lines.join("\n")}\n` : "# Note\n\nCreato dal provider finto.\n";
        return stream(res, toolCall("write_file", { path: "note.md", content }));
      }
      if (last.role === "user" && /ragiona/i.test(lastUser)) {
        await new Promise((r) => setTimeout(r, 2500));
        const steps = Array.from({ length: 40 }, (_, i) => `Passo ${i + 1}: valuto la richiesta e controllo i dettagli.\n\n`).join("");
        return stream(res, [...steps.match(/.{1,12}/gs).map((c) => chunk({ reasoning_content: c })), ...text("Ho finito di **ragionare**.")]);
      }
    }
    if (last.role === "user" && /markdown/i.test(lastUser)) {
      return stream(res, text(MARKDOWN_SAMPLE));
    }
    if (last.role === "tool") {
      return stream(res, text(`Ho usato lo strumento. Ecco il risultato in breve:\n\n\`\`\`\n${String(last.content).slice(0, 200)}\n\`\`\``));
    }
    const cites = system.includes("## Fonti dalla knowledge") ? " Secondo i documenti caricati [1]." : "";
    const agents = system.includes("AGENTS.md") ? "\n\n_Ho letto le istruzioni di AGENTS.md._" : "";
    const seen = imageCount ? `\n\nHo ricevuto ${imageCount} ${imageCount === 1 ? "immagine" : "immagini"}.` : "";
    return stream(res, text(`Ciao! Sono **${body.model}**. Hai scritto: «${lastUser}».${cites}${agents}${seen}\n\n- punto uno\n- punto due`));
  });
});

server.listen(PORT, "127.0.0.1", () => console.log(`Provider finto su http://127.0.0.1:${PORT}/v1 (chiave: test)`));
