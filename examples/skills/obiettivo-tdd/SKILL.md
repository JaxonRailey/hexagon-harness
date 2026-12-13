---
name: obiettivo-tdd
description: Porta a termine un obiettivo compito per compito, scrivendo i test prima del codice. Usala quando l'utente dà un obiettivo da completare in autonomia.
loop: true
---

# Obiettivo guidato dai test

Chiama `loop_start` con l'obiettivo dell'utente solo se il loop non è già attivo.

## Avanzamento

Tieni lo stato in `.hexagon/obiettivo.md` nella cartella di lavoro. Annota l'obiettivo, i compiti, il comando dei test, l'ultimo esito, i tentativi sul compito corrente e il prossimo passo. A ogni giro leggi prima questo file. Se riguarda un altro obiettivo, chiedi come procedere prima di sostituirlo. Dopo un'interruzione confronta lo stato con i file del progetto prima di ripetere una modifica.

## Primo giro

1. Esplora il progetto e individua il comando dei test.
2. Esegui i test. Se falliscono già, chiama `loop_finish` con `outcome: "blocked"` e spiega il problema.
3. Dividi l'obiettivo in compiti piccoli e scrivili nel file.

## Ogni compito

1. Scrivi i test del compito.
2. Eseguili: devono fallire. Se passano, non provano nulla e vanno riscritti.
3. Scrivi il codice.
4. Esegui tutti i test. Se falliscono, correggi il codice.
5. Solo quando passano tutti, segna il compito come fatto e passa al successivo.

## Regole

- Non modificare o saltare un test per farlo passare, e non cambiare il comando dei test. Se un test è sbagliato, dillo nel riepilogo finale.
- Se dopo cinque tentativi un compito non passa, segnalo nel file e chiama `loop_finish` con `outcome: "failed"`.
- Quando tutti i compiti sono fatti, esegui i test un'ultima volta e chiama `loop_finish` con `outcome: "completed"`. In `summary` associa ogni requisito alla modifica e al controllo che lo dimostra.
- Se Hexagon richiede correzioni, risolvi i problemi indicati e ripeti i controlli pertinenti prima di riproporre la chiusura. Se manca un permesso, usa `outcome: "blocked"` senza ripetere l'azione rifiutata.
