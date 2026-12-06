# Hexagon

**Un posto tranquillo dove lavorare con l'AI.** Hexagon collega i modelli del provider che scegli tu a una cartella del tuo computer. L'AI può leggere e scrivere lì dentro, e ogni modifica aspetta il tuo sì.

È gratuita, senza account e a codice aperto. Porti tu provider e chiave.

![Hexagon](docs/og.jpg)

> L'interfaccia e la documentazione sono in italiano.

## Stato

| Sistema | Stato |
|---|---|
| Windows | Provato |
| macOS | Compilato da GitHub (Apple Silicon e Intel), non ancora provato a fondo |
| Linux | Compilato da GitHub, non ancora provato a fondo |

Gli installer non sono firmati con un certificato del sistema operativo.

## Funzionalità

- **Più provider insieme.** Va bene qualsiasi servizio compatibile con l'API OpenAI (OpenAI, OpenRouter, Groq, Mistral, Ollama, LM Studio, …), anche più di uno insieme.
- **Chat** in streaming con Markdown, formule, diagrammi, conteggio dei token, modifica e rigenerazione dei messaggi, allegati (immagini, PDF, DOCX, testo e codice).
- **Lavoro su una cartella:** il modello legge, cerca e modifica i file ed esegue comandi, in modalità **Plan** o **Build**. Le modifiche si vedono come diff e si possono annullare, anche quelle fatte dai comandi (con limiti di dimensione).
- **Più agenti:** un coordinatore divide il lavoro, i sotto-agenti scrivono in aree separate e un revisore controlla il risultato.
- **Assistenti, workspace e knowledge:** istruzioni riutilizzabili, gruppi di chat con un contesto comune, file usati come fonti con citazioni.
- **Skill** (`SKILL.md`), anche cicliche, **server MCP** (stdio e Streamable HTTP) e file **`AGENTS.md`**.
- **Memoria** fra le chat, in file `MEMORY.md` leggibili e modificabili a mano.
- **Attività pianificate**, eseguite mentre l'app è aperta.
- **Telegram:** comandi Hexagon da remoto con un bot tuo, senza server intermedi.
- **Go Live** e **inspect_page:** server locale per le pagine della cartella; il modello può controllarle (console, risorse e, su Windows, screenshot).
- **Riga di comando** `hexagon`, per script e orchestratori.
- **Parametri del modello** e **JSON Schema** (Structured Outputs) per chat.

Molte di queste parti si possono spegnere in **Impostazioni → Funzionalità**.

## Installazione

1. Scarica l'installer dalla pagina delle [release](../../releases):
   - **Windows:** `Hexagon_x.y.z_x64-setup.exe` (consigliato: aggiunge anche il comando `hexagon` al PATH);
   - **macOS:** `.dmg` (`aarch64` per Apple Silicon, `x64` per Intel);
   - **Linux:** `.AppImage`, `.deb` oppure `.rpm`.
2. Avvia l'installer. Se Windows mostra "Windows ha protetto il PC", scegli **Ulteriori informazioni → Esegui comunque**. Su macOS apri l'app con click destro → **Apri**.
3. In Hexagon vai in **Provider**, inserisci URL base e chiave API, premi **Verifica connessione** e poi **Salva**.
4. Torna alla chat, scegli il modello e scrivi.

Su Windows serve WebView2, già presente su Windows 11. Per i server MCP avviati con `npx` serve [Node.js](https://nodejs.org/), per quelli con `uvx` serve [uv](https://docs.astral.sh/uv/).

## Sicurezza e dati

- **File:** gli strumenti sui file lavorano solo dentro la cartella scelta. Il controllo dei percorsi è nel backend Rust.
- **Conferme:** scritture, comandi e chiamate MCP chiedono conferma, salvo che tu abbia scelto di approvarli in automatico. Le attività pianificate usano senza chiedere i server MCP che hai scelto per loro.
- **Comandi:** partono nella cartella di lavoro ma **non sono confinati** al suo interno. Quelli distruttivi riconosciuti chiedono conferma anche con l'approvazione automatica: è una rete contro gli errori, non una barriera di sicurezza.
- **Chiavi API:** sono salvate **in chiaro** in `config.json`. Non condividere quel file.
- **Rete:** quello che scrivi e alleghi va al provider che hai configurato. L'app controlla gli aggiornamenti sul sito del progetto e si collega a Telegram, ai server MCP o ad altri indirizzi solo per ciò che configuri o approvi.
- **Aggiornamenti:** si installano solo file firmati con la chiave del progetto.

La cartella dati contiene configurazione, chat, assistenti, skill, knowledge e attività:

| Sistema | Percorso |
|---|---|
| Windows | `%APPDATA%\Hexagon\` |
| macOS | `~/Library/Application Support/Hexagon/` |
| Linux | `~/.local/share/Hexagon/` |

## Riga di comando

`hexagon` esegue un compito senza interfaccia e termina. Lavora nella cartella da cui lo lanci, con il provider e il modello predefiniti scelti nell'app.

```bash
hexagon run "aggiungi i test per il parser" --yes
```

Il prompt si può dare anche con `--prompt-file <percorso>` o `--stdin`. Senza `--yes` la prima operazione che richiede conferma termina l'esecuzione; `--max-turns <n>` limita i passaggi del modello. Tutte le opzioni: `hexagon --help`.

| Codice di uscita | Significato |
|---|---|
| 0 | Compito completato |
| 1 | Errore del provider, di configurazione o di avvio |
| 2 | Uso scorretto |
| 3 | Raggiunto `--max-turns` |
| 4 | Serviva una conferma: mancava `--yes`, oppure il comando era distruttivo |
| 130 | Interrotto |

`hexagon telegram "messaggio"` scrive alla chat Telegram abbinata nell'app. Con `--ask` aspetta **Approva** o **Rifiuta** (codice 5 se rifiutato, 6 se scade il tempo).

## Sviluppo

Hexagon è un'app [Tauri 2](https://v2.tauri.app/): interfaccia in React e TypeScript (`src/`), backend in Rust (`src-tauri/`).

Servono [Node.js](https://nodejs.org/) LTS, [Rust](https://rustup.rs/) stabile e i [prerequisiti di Tauri](https://v2.tauri.app/start/prerequisites/).

```bash
npm install
npm run tauri dev        # app desktop
npm run dev              # solo interfaccia nel browser, con backend simulato
npm run mock-provider    # provider finto: http://127.0.0.1:8787/v1, chiave "test"
npm run mock-telegram    # Telegram finto, da usare con "npm run dev:telegram"
```

Test:

```bash
npm run typecheck
npm test
cargo test --manifest-path src-tauri/Cargo.toml
```

Test end-to-end della riga di comando:

```bash
npx tauri build --debug --no-bundle
npm run test:cli
```

Installer: `npm run build:win` su Windows, `npm run build:mac` su un Mac. GitHub Actions ([build.yml](.github/workflows/build.yml)) esegue i test a ogni push e, con un tag `v*`, prepara una release in bozza con gli installer. Il rilascio completo, con l'installer Windows firmato sul proprio PC, è `npm run release -- X.Y.Z` (serve [GitHub CLI](https://cli.github.com/)).

> **Se fai un fork:** l'app cerca gli aggiornamenti sul sito di questo progetto e accetta solo la sua firma. Cambia `MANIFEST_URL` in [src/lib/updater.ts](src/lib/updater.ts), `REPO` in [scripts/release-lib.mjs](scripts/release-lib.mjs) e genera la tua chiave con `npm run release:keygen`.

## Contribuire

Prima di modificare il codice leggi [AGENTS.md](AGENTS.md): struttura, regole e controlli da eseguire. Una skill di esempio è in [examples/skills](examples/skills).

## Licenza

[MIT](LICENSE).
