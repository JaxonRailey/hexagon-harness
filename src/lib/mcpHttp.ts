import { t } from "../i18n";
import { backend } from "./backend";
import { SseParser } from "./sse";

/** Collegamento perso. `retry`: la richiesta non è stata eseguita, si può riprovare dopo aver riavviato il server. */
export class McpHttpLost extends Error {
  constructor(message: string, readonly retry = false) {
    super(message);
  }
}

/** Il server ha risposto, ma con un errore HTTP: il collegamento in sé funziona. */
class McpHttpRefused extends Error {}

/**
 * Trasporto MCP "Streamable HTTP": ogni messaggio è una POST, la risposta è JSON o uno stream SSE.
 * Negli errori non compaiono mai l'URL né gli header, che possono contenere un token.
 */
export class McpHttp {
  private session: string | null = null;
  private protocol: string | null = null;
  private abort = new AbortController();

  constructor(
    private url: string,
    private extra: Record<string, string>,
    private onMessage: (line: string) => void,
  ) {}

  /** Versione concordata con `initialize`: da qui in poi va in ogni richiesta. */
  setProtocol(version: string | undefined) {
    this.protocol = version ?? null;
  }

  private headers(): Record<string, string> {
    return {
      // Vuoto = non inviato (vedi Cargo.toml). I server locali rifiutano le richieste con un Origin,
      // per difendersi dalle pagine web; nel browser il valore viene ignorato.
      Origin: "",
      ...this.extra,
      ...(this.session ? { "Mcp-Session-Id": this.session } : {}),
      ...(this.protocol ? { "MCP-Protocol-Version": this.protocol } : {}),
    };
  }

  /** Spedisce un messaggio e consegna a `onMessage` ciò che il server risponde. */
  async send(message: string) {
    const b = await backend();
    try {
      const res = await b.fetch(this.url, {
        method: "POST",
        headers: { ...this.headers(), "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: message,
        signal: this.abort.signal,
      });
      // 404 su una sessione aperta: il server l'ha dimenticata, per esempio perché è ripartito.
      if (res.status === 404 && this.session) throw new McpHttpLost(t.mcpPage.sessionExpired, true);
      if (!res.ok) throw new McpHttpRefused(t.mcpPage.httpError(res.status));
      this.session = res.headers.get("mcp-session-id") ?? this.session;
      if ((res.headers.get("content-type") ?? "").includes("text/event-stream") && res.body) {
        await this.read(res.body);
      } else {
        const text = await res.text();
        if (text.trim()) this.onMessage(text);
      }
    } catch (e) {
      if (e instanceof McpHttpLost || e instanceof McpHttpRefused) throw e;
      throw new McpHttpLost(t.mcpPage.unreachable);
    }
  }

  private async read(body: ReadableStream<Uint8Array>) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();
    const deliver = (events: string[]) => events.forEach((data) => data.trim() && this.onMessage(data));
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      deliver(parser.feed(decoder.decode(value, { stream: true })));
    }
    deliver(parser.feed(decoder.decode()));
    deliver(parser.end());
  }

  /** Interrompe le richieste in corso e chiude la sessione; i server che non lo prevedono rispondono 405. */
  close() {
    this.abort.abort();
    if (!this.session) return;
    void backend()
      .then((b) => b.fetch(this.url, { method: "DELETE", headers: this.headers(), signal: AbortSignal.timeout(3000) }))
      .catch(() => {});
  }
}
