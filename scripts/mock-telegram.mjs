// Telegram finto, per provare il bot senza un account vero.
// Avvio: npm run mock-telegram  →  http://127.0.0.1:8788
// Nello sviluppo l'app lo usa con VITE_TELEGRAM_API=http://127.0.0.1:8788 (vedi npm run dev:telegram).
//
// Qualsiasi token è valido (il bot si chiama @HexagonProvaBot). Il "telefono" si comanda così:
// - GET /phone                    pagina con la conversazione e un campo per scrivere;
// - POST /phone/send {text}       messaggio dell'utente (chat 42);
// - POST /phone/press {data}      tocco su un pulsante dell'ultimo messaggio che lo contiene;
// - GET /phone/log                messaggi in JSON.
import http from "node:http";

const PORT = Number(process.env.PORT ?? 8788);
const CHAT = { id: 42, type: "private" };
const USER = { id: 42, first_name: "Prova", username: "prova" };

let updateId = 1;
let messageId = 1;
const queue = [];
const waiting = [];
/** Conversazione: { id, from: "user" | "bot", text, html, buttons } */
const log = [];

function push(update) {
  queue.push({ update_id: updateId++, ...update });
  while (waiting.length) waiting.shift()();
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
  });
}

const PAGE = `<!doctype html><meta charset="utf-8"><title>Telefono finto</title>
<style>body{font:14px system-ui;max-width:560px;margin:20px auto;background:#17212b;color:#e6e6e6}
.m{padding:8px 12px;border-radius:10px;margin:6px 0;white-space:pre-wrap;max-width:85%}
.user{background:#2b5278;margin-left:auto}.bot{background:#232e3c}button{margin:4px 4px 0 0}
form{display:flex;gap:6px;position:sticky;bottom:0;padding:10px 0;background:#17212b}input{flex:1;padding:8px}</style>
<div id="log"></div><form id="f"><input id="t" placeholder="Messaggio"><button>Invia</button></form>
<script>
async function load(){const l=await (await fetch('/phone/log')).json();const el=document.getElementById('log');el.innerHTML='';
for(const m of l){const d=document.createElement('div');d.className='m '+m.from;d.innerHTML=m.html?m.text:m.text.replace(/</g,'&lt;');
for(const row of m.buttons||[])for(const b of row){const x=document.createElement('button');x.textContent=b.text;x.type='button';
x.onclick=()=>fetch('/phone/press',{method:'POST',body:JSON.stringify({data:b.callback_data,message:m.id})});d.appendChild(document.createElement('br'));d.appendChild(x);}
el.appendChild(d);}}
document.getElementById('f').onsubmit=async e=>{e.preventDefault();const t=document.getElementById('t');await fetch('/phone/send',{method:'POST',body:JSON.stringify({text:t.value})});t.value='';load();};
setInterval(load,1000);load();
</script>`;

http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  if (req.method === "OPTIONS") return json(res, 204, {});

  if (url.pathname === "/phone") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(PAGE);
  }
  if (url.pathname === "/phone/log") return json(res, 200, log);
  if (url.pathname === "/phone/send") {
    const { text } = await readBody(req);
    const message = { message_id: messageId++, chat: CHAT, from: USER, date: Math.floor(Date.now() / 1000), text: String(text ?? "") };
    log.push({ id: message.message_id, from: "user", text: message.text });
    push({ message });
    return json(res, 200, { ok: true });
  }
  if (url.pathname === "/phone/press") {
    const { data, message } = await readBody(req);
    const target = message ? log.find((m) => m.id === message) : [...log].reverse().find((m) => m.buttons?.flat().some((b) => b.callback_data === data));
    if (!target) return json(res, 404, { ok: false });
    push({ callback_query: { id: String(updateId), from: USER, data, message: { message_id: target.id, chat: CHAT } } });
    return json(res, 200, { ok: true });
  }

  // API dei bot: /bot<token>/<metodo>
  const m = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname);
  if (!m) return json(res, 404, { ok: false, description: "Not Found" });
  const body = await readBody(req);
  switch (m[2]) {
    case "getMe":
      return json(res, 200, { ok: true, result: { id: 1, is_bot: true, first_name: "Hexagon Prova", username: "HexagonProvaBot" } });
    case "getUpdates": {
      const offset = Number(body.offset ?? 0);
      // Telegram conferma gli aggiornamenti fino a offset - 1.
      while (queue.length && queue[0].update_id < offset) queue.shift();
      if (!queue.length) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, Math.min(Number(body.timeout ?? 0), 25) * 1000);
          waiting.push(() => {
            clearTimeout(timer);
            resolve();
          });
          req.on("close", resolve);
        });
      }
      return json(res, 200, { ok: true, result: queue.filter((u) => u.update_id >= offset) });
    }
    case "sendMessage": {
      const id = messageId++;
      log.push({ id, from: "bot", text: String(body.text), html: body.parse_mode === "HTML", buttons: body.reply_markup?.inline_keyboard });
      return json(res, 200, { ok: true, result: { message_id: id, chat: CHAT, text: body.text } });
    }
    case "editMessageText": {
      const target = log.find((x) => x.id === body.message_id);
      if (target) Object.assign(target, { text: String(body.text), html: body.parse_mode === "HTML", buttons: body.reply_markup?.inline_keyboard });
      return json(res, 200, { ok: true, result: true });
    }
    default:
      // answerCallbackQuery, sendChatAction, setMyCommands…
      return json(res, 200, { ok: true, result: true });
  }
}).listen(PORT, "127.0.0.1", () => console.log(`Telegram finto su http://127.0.0.1:${PORT} – telefono: http://127.0.0.1:${PORT}/phone`));
