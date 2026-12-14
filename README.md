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

### Domande e risposte

In Plan, Build e Loop puoi rispondere con un clic su un suggerimento. Scegli **Risposta personalizzata** per scrivere una risposta libera e premi Invio per inviarla o Maiusc+Invio per andare a capo. Puoi anche rispondere direttamente dalla barra della chat. Su Telegram il pulsante personalizzato lascia la domanda aperta in attesa del messaggio.

Hexagon usa le opzioni fornite dal modello tramite `ask_user` e riconosce anche le alternative più comuni scritte come elenco. Le risposte alle domande lasciano invariate le approvazioni per file, comandi e strumenti.

### Dashboard del loop e checkpoint

Seleziona **Loop** accanto a Plan e Build e invia il tuo obiettivo. Puoi anche scrivere `/loop Prepara una guida introduttiva`. Basta un modello con supporto agli strumenti. La modalità resta nella chat finché non ne scegli un'altra. Loop usa un solo agente, anche senza cartella o skill. Prima di fare modifiche deve registrare il piano con i criteri di accettazione. Se il modello non produce un piano valido entro tre giri, Hexagon mette il loop in pausa.

Per seguire una metodologia specifica, nomina una skill ciclica attiva nel messaggio. Le skill cicliche continuano a funzionare anche da **Build**. Le regole di approvazione restano quelle della chat.

Apri **Dashboard del loop** nella chat per seguire piano, criteri, prove, problemi risolti, tempo attivo e consumi. **Pausa** e **Stop graduale** aspettano la fine dell'operazione in corso. Solo la pausa permette di riprendere direttamente.

Nell'app desktop, con una cartella selezionata, ogni compito accettato genera un checkpoint, anche con verifica disattivata. Hexagon conserva le ultime dieci copie del loop nella cartella dati, fino al prossimo loop della chat. Sono copie locali in chiaro e possono includere segreti. Ogni copia esclude link, cartelle ignorate come `.git` e `node_modules` e file oltre 5 MB. Se gli altri file superano 200 MB totali, il checkpoint viene saltato e compare un avviso.

A loop fermo scegli **Confronta**. Verifica le differenze, incluse eventuali modifiche esterne, seleziona i file e conferma. Nessun file è preselezionato. Il ripristino completo del contenuto confrontato conserva i compiti accettati fino a quel punto. Con una selezione parziale si riparte dal primo compito. La ripresa è manuale. Restano la cronologia e i consumi. Le operazioni esterne alla cartella, come le chiamate ai servizi, non vengono annullate.

### Altre funzioni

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

### Backup e ripristino

In **Impostazioni → Generali → Backup e ripristino** puoi creare un backup, aprire la cartella delle copie e ripristinare i dati selezionando data e versione. Prima di procedere, termina i lavori in corso e chiudi eventuali altre istanze di Hexagon.

Su Windows, quando aggiorni dall'app, Hexagon verifica la firma dell'installer e crea una copia completa della cartella dati. Se la copia o la verifica SHA-256 falliscono, l'installer non parte. Su macOS e Linux il pulsante di aggiornamento crea la copia prima di aprire il sito. Se scarichi direttamente l'installer dal sito, crea prima un backup manuale.

Le copie si trovano nella cartella `Hexagon-backups` accanto a `Hexagon` (su Windows, `%APPDATA%\Hexagon-backups\`). Ogni copia contiene `manifest.json` e la sottocartella `data`. **Le copie contengono anche chiavi API e token in chiaro.** Tienile private. Non scadono automaticamente e occupano spazio sul disco. Per liberare spazio, apri la cartella dei backup e rimuovi solo le vecchie copie numerate che non ti servono.

Il ripristino verifica la copia, conserva lo stato corrente come nuovo backup e riavvia l'app. Ripristina anche le impostazioni di Telegram e le attività pianificate. La versione installata, i progetti esterni e le preferenze della WebView restano invariati.

Se Hexagon non si apre, chiudi tutte le istanze, rinomina la cartella dati attuale per conservarla e copia la sottocartella `data` di un backup affidabile nella posizione originale con il nome `Hexagon`. Verifica che `chats` sia direttamente dentro `Hexagon`. Il recupero manuale non effettua la verifica automatica.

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
