// Server MCP di prova con trasporto Streamable HTTP (strumento `somma`).
//   npm run mock-mcp-http
// In Server MCP:
//   { "json": { "url": "http://127.0.0.1:8789/mcp" }, "stream": { "url": "http://127.0.0.1:8789/sse" } }
// /mcp risponde in JSON, /sse con uno stream; /auth vuole "Authorization: Bearer test".
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const TOOLS = [{
  name: "somma",
  description: "Somma due numeri",
  inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] },
}];

function answer(msg) {
  if (msg.method === "initialize") {
    return { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "prova-http", version: "1" } };
  }
  if (msg.method === "tools/list") return { tools: TOOLS };
  if (msg.method === "tools/call") {
    const { a, b } = msg.params.arguments;
    return { content: [{ type: "text", text: String(a + b) }] };
  }
  return {};
}

export function mockMcpHttp() {
  const sessions = new Set();
  const deleted = [];
  const server = createServer((req, res) => {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Allow-Methods": "POST, DELETE, OPTIONS",
      "Access-Control-Expose-Headers": "Mcp-Session-Id",
    };
    const send = (status, headers = {}, body = "") => res.writeHead(status, { ...cors, ...headers }).end(body);
    if (req.method === "OPTIONS") return send(204);
    const session = req.headers["mcp-session-id"];
    if (req.method === "DELETE") {
      sessions.delete(session);
      deleted.push(session);
      return send(200);
    }
    if (req.method !== "POST") return send(405);
    if (req.url === "/auth" &&req.headers.authorization !== "Bearer test") return send(401);
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const msg = JSON.parse(body);
      if (msg.method !== "initialize" && !sessions.has(session)) return send(404);
      if (msg.id === undefined) return send(202);
      const reply = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: answer(msg) });
      const headers = {};
      if (msg.method === "initialize") {
        headers["Mcp-Session-Id"] = randomUUID();
        sessions.add(headers["Mcp-Session-Id"]);
      }
      if (req.url !== "/sse") return send(200, { ...headers, "Content-Type": "application/json" }, reply);
      // Una notifica prima della risposta, spezzata a metà come può capitare in rete.
      const notice = 'data: {"jsonrpc":"2.0","method":"notifications/message"}\n\n';
      // L'evento vuoto iniziale è quello di BrowserOS neo.
      const stream = `data: \nid: 0\nretry: 3000\n\n: commento\n${notice}data: ${reply}\n\n`;
      res.writeHead(200, { ...cors, ...headers, "Content-Type": "text/event-stream" });
      res.write(stream.slice(0, 20));
      setTimeout(() => res.end(stream.slice(20)), 5);
    });
  });
  return { server, sessions, deleted };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  mockMcpHttp().server.listen(8789, "127.0.0.1", () => console.log("Server MCP di prova su http://127.0.0.1:8789/mcp"));
}
