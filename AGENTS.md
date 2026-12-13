# AGENTS.md

Istruzioni per chi (persona o agente) lavora sul codice di Hexagon.

## Progetto

App desktop Tauri 2: frontend React + TypeScript in `src/`, backend Rust in `src-tauri/`.
Il piano e lo stato di avanzamento sono in `PLAN.md`, un file locale escluso dal repository: se c'è, aggiornalo quando completi o cambi qualcosa.

## Comandi

```bash
npm install            # dipendenze
npm run dev            # solo interfaccia nel browser (backend simulato)
npm run mock-provider  # provider finto su http://127.0.0.1:8787/v1, chiave "test"
npm run tauri dev      # app desktop (serve Rust)
npm run typecheck
npm test               # test del frontend (vitest)
npm run test:cli       # test end-to-end della riga di comando (prima: npx tauri build --debug --no-bundle)
cargo test --manifest-path src-tauri/Cargo.toml   # test Rust (sandbox)
npm run tauri build    # installer
```

Per provare l'app desktop senza toccare i tuoi dati: build di debug con `HEXAGON_DATA_DIR=<cartella di prova>` (ignorata nelle build di rilascio).

Prima di consegnare: `npm run typecheck`, `npm test` e, se hai toccato Rust, `cargo test`.

## Struttura

- `src-tauri/src/sandbox.rs`: unico punto che decide se un percorso è dentro la cartella consentita. Ogni accesso ai file passa da qui.
- `src-tauri/src/commands.rs`: comandi per file, cartella dati, AGENTS.md, installazione skill.
- `src-tauri/src/mcp.rs`: processi dei server MCP (stdio). I server con `url` non passano da Rust: `src/lib/mcpHttp.ts` (Streamable HTTP; prova con `npm run mock-mcp-http`). Il protocollo JSON-RPC è in `src/lib/mcp.ts`; configurazione e stato nella pagina `src/pages/McpPage.tsx` (voce "Server MCP" della barra laterale).
- `src/lib/backend.ts`: ponte verso Rust; nel browser usa una simulazione in memoria.
- `src/lib/agent.ts`: system prompt e ciclo modello ↔ strumenti. `src/lib/tools.ts`: strumenti esposti al modello.
- `src/lib/runner.ts` espone le funzioni di invio e ripresa. In `src/lib/runner/`, `context.ts` prepara contesto e strumenti, `turn.ts` gestisce le impostazioni e lo stato del turno, `single.ts` esegue il turno singolo.
- `src-tauri/src/cmd.rs` + `process.rs`: comandi da terminale (`run_command`) e avvio dei processi; `src/lib/commands.ts` lato frontend.
- `src/lib/undo.ts` (annullamento delle modifiche), `src/lib/rewind.ts` (Modifica e Rigenera: si toglie il turno con ciò che segue, chiedendo se annullarne gli effetti), `src/lib/turn.ts` (riepilogo del turno), `src/lib/composer.ts` (@file, /comandi), `src/lib/context.ts` (contesto e compattazione).
- `src/lib/scheduler.ts`: attività pianificate.
- `src-tauri/src/snapshot.rs`: istantanee della cartella prima dei comandi, per annullarne gli effetti (`src/lib/undo.ts` le usa).
- `src-tauri/src/inspect.rs`: strumento inspect_page (finestra nascosta, rapporto della pagina via POST al server Go Live, screenshot WebView2 su Windows). `src/lib/images.ts`: immagini allegate e restituite dagli strumenti.
- `src-tauri/src/live.rs`: Go Live, server web locale (solo libreria standard, solo 127.0.0.1, GET/HEAD) che serve la cartella di lavoro passando da `sandbox::resolve`.
- `src/lib/multiagent.ts` + `src/lib/areas.ts`: modalità "Più agenti" (coordinatore, scheduler, revisore); `sendMultiMessage` in `runner/multi.ts`. Regola: due sotto-agenti non lavorano mai insieme su aree sovrapposte, e ognuno scrive solo nella sua area (`writeScope`); i sotto-agenti non eseguono comandi né MCP, lo fa solo il revisore.
- Funzionalità accendibili (Impostazioni → Funzionalità, `config.features`): si leggono sempre con `features(config)` di `src/lib/storage.ts` (assente = attiva). Ciò che arriva al modello si filtra in `prepare` (`runner/context.ts`); l'interfaccia nasconde menu e pulsanti.
- `src/lib/params.ts` (parametri del modello: globali in `config.modelParams`, per chat in `Chat.params`) e `src/lib/schema.ts` (JSON Schema della chat → `response_format`, Structured Outputs). Si calcolano in `prepare` e arrivano a `runTurn`; lo schema va solo alla risposta finale (in Più agenti, al revisore).
- Workspace (`Space`, in `spaces.json`; `Chat.spaceId`): contesto comune alle chat del gruppo. Precedenze in `effective` e `chatAssistantId` (`runner/turn.ts`): chat → assistente → workspace.
- Domande sì/no all'utente: sempre `ask` di `src/lib/ui.ts`, cioè la finestra dell'app (`src/lib/dialog.ts` + `DialogHost`). Mai `window.confirm`/`alert` né le finestre native del sistema.
- Eliminazioni (chat, workspace, assistenti, knowledge, ricordi, provider, skill, attività, bot Telegram): sempre `HoldButton` (`src/components/HoldButton.tsx`), pressione di 1,5 s con il cerchio che si riempie; niente finestra di conferma. Con `label` è un pulsante con testo.
- `src/lib/telegram/` (`api.ts`, `bot.ts`, `format.ts`): controllo remoto da un bot Telegram dell'utente, in long polling dall'app. Regole: si accettano comandi solo dal `chat_id` abbinato (codice monouso); le approvazioni passano sempre da `confirm` dell'app, con i pulsanti Telegram come seconda via (vale la prima risposta); il token non compare mai negli errori (`hideToken`). `src-tauri/src/remote.rs`: PC sveglio e area di notifica mentre Telegram è collegato. Prova senza account: `npm run mock-telegram` + `npm run dev:telegram`.
- Memoria: `src/lib/memory.ts` (MEMORY.md globale nella cartella dati, del progetto nella cartella di lavoro; un ricordo per riga, le altre righe intatte). Gli strumenti `remember`/`forget` si costruiscono in `prepareMemory` (`runner/memory.ts`); niente strumenti ai sotto-agenti né alle attività pianificate. Ogni modifica si registra in `Chat.memoryChanges` per il box di fine risposta e l'annullamento. Un MEMORY.md che c'è ma non si legge non si sovrascrive mai (`readMemory` lancia `MemoryError`); salvato in ANSI o UTF-16 si legge lo stesso (`otherEncoding`, ANSI riga per riga; una riga con le due codifiche è un errore) e torna UTF-8 alla prima modifica. Se all'inizio del turno non si legge, l'avviso va in `ChatMessage.notice` del messaggio dell'utente, che non arriva al modello.
- Aggiornamenti: `src/lib/updater.ts` (manifesto, firma, download), `src-tauri/src/update.rs` (riverifica e avvio dell'installer), `scripts/release.mjs` (con `release-github.mjs`) e `scripts/keygen.mjs`. Regola: si avvia solo un installer con firma Ed25519 e SHA-256 verificati anche in Rust; la chiave pubblica è in `update-key.pub`, la privata non entra mai nel progetto. Installer e `latest.json` stanno nelle release di GitHub: `npm run release` (GitHub CLI) mette nella bozza quelli firmati in locale, in `release/`, al posto di quello Windows della CI, e pubblica dopo conferma. Il sito rimanda `/latest.json` all'ultima release (`deploy/_redirects`): non va rimesso un file `deploy/latest.json`. La cartella `deploy/` (il sito) è solo locale: non va mai nel repository.
- Loop agentico: `driveLoop` e `resumeLoop` in `runner/loop.ts`. `runner/loopTools.ts` gestisce gli strumenti del piano e le verifiche, `runner/session.ts` coordina limiti, salvataggi e pause. Hexagon rilancia il modello finché non chiama `loop_finish`; cosa fare a ogni giro lo dice la skill con `loop: true` nel frontmatter (esempio in `examples/skills/`). Stato in `Chat.loop`, approvazioni quelle della chat, niente loop in Più agenti, Plan e attività pianificate. Una chiusura dell'app lo fa ripartire all'avvio (`ChatPage`).
- Verifica a fine turno: `src/lib/verify.ts` (funzionalità `verify`). Se il turno ha cambiato codice senza lanciare controlli, `runTurn` manda al modello un solo richiamo. Regole: il richiamo sta in `ChatMessage.nudge` e `toApiMessages` lo trasforma in un messaggio per il modello, mai in un messaggio `user` della chat (turni, annullamento e loop si contano su quelli); niente nel system prompt; al modello arrivano solo nomi di comandi noti, mai testo preso dai file.
- Comandi distruttivi: `src/lib/danger.ts`. Le approvazioni automatiche della chat si decidono solo con `autoApproved` (`approval.ts`). È una rete contro gli errori, non una barriera di sicurezza.
- File letti e scritti (`tools.ts`): `write_file` su un file esistente richiede che il modello l'abbia letto per intero, anche a pezzi (`SeenFiles`); i file CRLF restano CRLF. `stall.ts`: modello che gira a vuoto; la nota va nel risultato dello strumento, mai in un messaggio `user` in più.
- Risultati degli strumenti: priorità alla qualità, i token vengono dopo. `src/lib/saving.ts` pulisce senza perdere informazioni (colori, avanzamenti, spazi del JSON, metadati degli schemi). Si accorcia solo quando la richiesta non entra nel contesto (`fitRequest` in `agent.ts`), mai nella chat salvata; un file accorciato va riletto prima di `write_file` (`Toolbox.forget`). Se il provider risponde che la richiesta è troppo lunga (`contextOverflow` in `llm.ts`), `runTurn` accorcia di più e riprova. Gli id di `read_result` non si riusano.
- Cache del provider: ciò che cambia da un messaggio all'altro (fonti della knowledge) va in coda alla richiesta (`runTurn`), mai nel system prompt. `cache_control` solo dove è documentato (`wantsCacheControl` in `llm.ts`).
- Riga di comando: `src-tauri/src/headless.rs` (`hexagon.exe`, da `src-tauri/src/bin/cli.rs`: argomenti, prompt, Job Object, Ctrl+C; avvia `hexagon-gui --headless` con la finestra nascosta e un profilo WebView2 suo, `headless/<pid>`, così più esecuzioni non si bloccano a vicenda; manifest «detached» in `build.rs`: senza console propria si aggancia a quella del terminale, e il doppio clic non mostra la finestra nera) e `src/lib/headless.ts` (il compito nel frontend, senza React). Regole: nessuna attesa di input umano (senza `--yes` una conferma termina con codice 4), nessuno stato fra esecuzioni, l'errore del provider si stampa così com'è (solo la chiave API mascherata). Test: `npm run test:cli` sulla build di debug.
- `hexagon telegram` (`src/lib/telegram/cli.ts`, protocollo in `src/lib/telegram/outbox.ts`): messaggio o richiesta Approva/Rifiuta alla sola chat abbinata. Il messaggio lo invia sempre la riga di comando; la risposta, se l'app è in ascolto (battito in `telegram-cli/bot.json`), la riceve il bot dell'app (`x:<id>:y|n`) e la scrive in `telegram-cli/<id>.res.json`. Altrimenti la riga di comando legge getUpdates **senza far avanzare l'offset**, così i messaggi per l'app non si perdono. Test con il Telegram finto: `HEXAGON_TELEGRAM_API` (solo build di debug, comando `telegram_api_base`).
- `src/lib/providers.ts`: più provider; i modelli si indicano come `"<id provider>::<modello>"` e si risolvono con `resolveModel`.
- `src/i18n.ts` + `src/locales/it.ts` e `en.ts`: **tutte** le stringhe dell'interfaccia, in italiano (lingua di riferimento) e inglese; `en.ts` ha il tipo `Locale` derivato da `it.ts`, quindi una chiave mancante non compila. La lingua si sceglie una volta all'avvio (Impostazioni → Lingua, salvata in localStorage; «Automatica» = italiano se `navigator.language` è italiano, altrimenti inglese) e cambiandola l'interfaccia si ricarica. Per date e numeri usa `locale` di `i18n.ts`. Non scrivere testo visibile direttamente nei componenti; ogni stringa nuova va in entrambi i file. Testi per il modello (system prompt, richiami, descrizioni degli strumenti) in `locales/it.prompts.ts` e `en.prompts.ts` (`t.prompt`). I messaggi interni (errori degli strumenti, note al modello, validazione di config.json) stanno inline nel codice con `pick(italiano, inglese)` di `i18n.ts`. Rust: `src-tauri/src/lang.rs` (`tr`, `pick`), la lingua gliela dice l'interfaccia con `set_lang` all'avvio; senza, quella del dispositivo; nei test è l'italiano; `HEXAGON_LANG=en|it` la forza nei test (anche Rust) e nelle build di debug. `src/i18n.en.test.ts` ricarica i moduli in inglese e controlla che non resti testo italiano. Il codice che legge testi prodotti dall'app (es. `stall.ts`) deve riconoscerli in entrambe le lingue.

## Regole

- L'interfaccia è in italiano e inglese (vedi `src/i18n.ts`); anche i messaggi d'errore mostrati all'utente.
- Ogni scrittura su file della cartella di lavoro, ogni comando e ogni chiamata MCP richiede la conferma dell'utente (`confirm`), salvo che l'utente abbia scelto "Approva sempre" per quella chat (`Chat.approval = "auto"`, solo per scelta esplicita dell'utente: pulsante, `/autoapprove`, oppure il predefinito delle nuove chat `config.autoApproveDefault`, scritto nella chat alla creazione con `chatDefaults`). In modalità Plan e nelle attività pianificate scritture e comandi non sono disponibili.
- Eccezione: i comandi distruttivi (`isDestructive`) chiedono conferma **anche** con "Approva sempre" e con "Consenti sempre". In `hexagon run` terminano con codice 4 anche con `--yes`, senza essere eseguiti.
- Eccezione: la memoria. L'agente modifica `MEMORY.md` a sua discrezione. Con `remember`/`forget` (globale e del progetto) le modifiche chiedono conferma solo se l'utente ha attivato "Chiedi prima di modificare la memoria" (`config.memoryConfirm`), e in quel caso **anche** con "Approva sempre"; in Plan la chiedono sempre. Ogni modifica resta visibile e annullabile a fine risposta. L'opzione è un vincolo: vale anche per `write_file`/`edit_file` su un `MEMORY.md` (richiesta `write` con `memory: true`, che `autoApproved` non approva mai). Con l'opzione spenta quelle scritture seguono le regole delle altre. Non coperti: `run_command`, strumenti MCP e `hexagon run --yes`.
- Il modello non deve poter scegliere la radice della sandbox: la decide il codice, il modello passa solo percorsi relativi.
- Non registrare mai la chiave API nei log o nei messaggi d'errore.
- Il testo prodotto dal modello si mostra sempre tramite `renderMarkdown` (DOMPurify). Le immagini remote sono bloccate dalla CSP per evitare fughe di dati.
- Mantieni la parte Rust piccola: la logica va nel frontend, Rust si occupa di sandbox, processi e sistema.
