---
name: obiettivo-tdd
description: Porta a termine un obiettivo compito per compito, scrivendo i test prima del codice. Usala quando l'utente dà un obiettivo da completare in autonomia.
loop: true
---

# Obiettivo guidato dai test

Dopo aver letto queste istruzioni chiama `loop_start` con l'obiettivo dell'utente.

## Avanzamento

Tieni lo stato in `.hexagon/obiettivo.md`, nella cartella di lavoro: elenco dei compiti, compito in corso e comando dei test. A ogni giro leggi prima questo file: è l'unica memoria sicura, perché il lavoro può interrompersi e riprendere in qualsiasi momento.

## Primo giro

1. Esplora il progetto e individua il comando dei test.
2. Esegui i test: se falliscono già, chiama `loop_finish` e spiega il problema.
3. Dividi l'obiettivo in compiti piccoli e scrivili nel file.

## Ogni compito

1. Scrivi i test del compito.
2. Eseguili: devono fallire. Se passano, non provano nulla e vanno riscritti.
3. Scrivi il codice.
4. Esegui tutti i test. Se falliscono, correggi il codice.
5. Solo quando passano tutti, segna il compito come fatto e passa al successivo.

## Regole

- Non modificare o saltare un test per farlo passare, e non cambiare il comando dei test. Se un test è sbagliato, dillo nel riepilogo finale.
- Se dopo cinque tentativi un compito non passa, segnalo nel file e chiama `loop_finish`.
- Quando tutti i compiti sono fatti, esegui i test un'ultima volta e chiama `loop_finish` con il riepilogo.
