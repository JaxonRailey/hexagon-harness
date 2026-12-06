/**
 * Parser incrementale di Server-Sent Events: riceve pezzi di testo arbitrari
 * e restituisce i payload `data:` completi.
 */
export class SseParser {
  private buffer = "";
  private data: string[] = [];

  feed(chunk: string): string[] {
    const events: string[] = [];
    const lines = (this.buffer + chunk).split("\n");
    this.buffer = lines.pop() ?? "";
    for (const raw of lines) this.line(raw.endsWith("\r") ? raw.slice(0, -1) : raw, events);
    return events;
  }

  /** Chiude lo stream restituendo l'eventuale evento rimasto senza riga vuota finale. */
  end(): string[] {
    const events: string[] = [];
    if (this.buffer) this.line(this.buffer.replace(/\r$/, ""), events);
    this.buffer = "";
    this.line("", events);
    return events;
  }

  private line(line: string, events: string[]) {
    if (line === "") {
      if (this.data.length) events.push(this.data.join("\n"));
      this.data = [];
    } else if (line.startsWith("data:")) {
      this.data.push(line.slice(5).replace(/^ /, ""));
    }
    // Commenti (":") e altri campi (event, id, retry) non servono.
  }
}
