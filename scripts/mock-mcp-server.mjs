// Server MCP di prova (stdio, JSON-RPC una riga per messaggio) con due strumenti.
// Configurazione in config.json:
//   "mcpServers": { "prova": { "command": "node", "args": ["<percorso>/scripts/mock-mcp-server.mjs"] } }
import readline from "node:readline";

const tools = [
  {
    name: "somma",
    description: "Somma due numeri.",
    inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] },
  },
  {
    name: "ora",
    description: "Restituisce data e ora attuali.",
    inputSchema: { type: "object", properties: {} },
  },
];

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined) return; // notifiche
  switch (msg.method) {
    case "initialize":
      return send({
        id: msg.id,
        result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "prova", version: "1.0.0" } },
      });
    case "tools/list":
      return send({ id: msg.id, result: { tools } });
    case "tools/call": {
      const { name, arguments: args } = msg.params;
      if (name === "somma") return send({ id: msg.id, result: { content: [{ type: "text", text: String(args.a + args.b) }] } });
      if (name === "ora") return send({ id: msg.id, result: { content: [{ type: "text", text: new Date().toISOString() }] } });
      return send({ id: msg.id, result: { content: [{ type: "text", text: `Strumento sconosciuto: ${name}` }], isError: true } });
    }
    default:
      return send({ id: msg.id, error: { code: -32601, message: "Metodo non supportato" } });
  }
});

process.stderr.write("server MCP di prova avviato\n");
