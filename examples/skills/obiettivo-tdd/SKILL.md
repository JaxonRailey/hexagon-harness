---
name: obiettivo-tdd
description: Porta a termine un obiettivo compito per compito, scrivendo i test prima del codice. Usala quando l'utente dà un obiettivo da completare in autonomia.
loop: true
---

# Obiettivo guidato dai test

Se il loop non è già attivo, esplora il progetto, individua il comando dei test e chiama `loop_start` con l'obiettivo dell'utente e il piano in `tasks`. Per ogni compito indica un `title` breve e condizioni osservabili in `criteria`. Per esempio, per il login verifica sia l'accesso con credenziali valide sia il rifiuto di quelle errate. Riserva l'ultimo compito alla verifica complessiva.

## Avanzamento

Quando un compito dipende da altri, indica in `dependsOn` i numeri dei compiti precedenti necessari, contando da 1.

Segui il compito corrente del piano salvato nella chat. Dopo un'interruzione confronta lo stato con i file del progetto prima di ripetere una modifica. Se scopri altri requisiti necessari per l'obiettivo, aggiungili con `loop_extend`.

Se disponibile, usa `loop_note` con il numero del compito corrente in `task`. Annota le decisioni con la motivazione, i tentativi con l'esito, i problemi aperti e il prossimo passo in `next`. Ometti credenziali e dati sensibili. Alla ripresa, usa `loop_recall` per recuperare i dettagli di un compito o di una sua dipendenza. Verifica le condizioni di accettazione con controlli diretti.

## Primo giro

Esegui i test prima di modificare il codice. Se falliscono già, chiama `loop_finish` con `outcome: "blocked"` e spiega il problema.

## Ogni compito

1. Scrivi i test del compito.
2. Eseguili: devono fallire. Se passano, non provano nulla e vanno riscritti.
3. Scrivi il codice.
4. Esegui tutti i test. Se falliscono, correggi il codice.
5. Quando passano tutti, chiama `loop_task` con il numero del compito in `task` e una prova per criterio in `evidence`, nello stesso ordine. Avanza solo dopo l'accettazione. Per l'ultimo compito usa direttamente `loop_finish`.

## Regole

- Non modificare o saltare un test per farlo passare, e non cambiare il comando dei test. Se un test è sbagliato, dillo nel riepilogo finale.
- Se dopo cinque tentativi un compito non passa, chiama `loop_finish` con `outcome: "failed"` e riassumi i tentativi.
- Per la verifica finale esegui i test un'ultima volta e chiama `loop_finish` con `outcome: "completed"` e le prove dell'ultimo compito in `evidence`. In `summary` associa ogni requisito alla modifica e al controllo che lo dimostra.
- Se Hexagon richiede correzioni, risolvi i problemi indicati e ripeti i controlli pertinenti prima di riproporre la chiusura. Se manca un permesso, usa `outcome: "blocked"` senza ripetere l'azione rifiutata.
