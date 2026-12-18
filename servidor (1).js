// Servidor do jogo: serve a página e, para cada @ de TikTok pedido na página, escuta a live
// e leva os presentes até a tela. Feito para rodar em hospedagem (Render, Railway, etc.).
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORTA = process.env.PORT || 3000;
const MAX_SALAS = 20;
const salas = new Map(); // usuário -> sala

function abrirSala(user) {
  const sala = { clientes: new Set(), fila: new Map(), vistos: new Set(), fechada: false, vazioDesde: Date.now(), live: null };
  salas.set(user, sala);

  const conectar = () => {
    if (sala.fechada) return;
    let live;
    try {
      const { WebcastPushConnection } = require('tiktok-live-connector'); // carregado só quando precisa
      live = new WebcastPushConnection(user);
    } catch (e) {
      console.error(`[${user}] Erro ao carregar a biblioteca do TikTok:`, e.message || e);
      setTimeout(conectar, 30000);
      return;
    }
    sala.live = live;
    live.on('gift', (d) => {
      // presente em sequência: só conta quando a sequência termina
      if (d.giftType === 1 && !d.repeatEnd) return;
      const nome = d.giftName;
      if (!sala.vistos.has(nome)) {
        sala.vistos.add(nome);
        console.log(`[${user}] Presente novo visto:`, nome);
      }
      const atual = sala.fila.get(nome) || { q: 0, u: '' };
      atual.q += d.repeatCount || 1;
      atual.u = String(d.nickname || d.uniqueId || '').slice(0, 20);
      sala.fila.set(nome, atual);
    });
    live.on('disconnected', () => setTimeout(conectar, 10000));
    live
      .connect()
      .then((s) => console.log(`[${user}] Conectado na live, sala`, s.roomId))
      .catch((e) => {
        console.error(`[${user}] Falha ao conectar (a live precisa estar ao vivo):`, e.message || e);
        setTimeout(conectar, 10000);
      });
  };
  conectar();

  // a cada segundo manda para as telas o que acumulou; fecha a sala se ficar vazia por 1 minuto
  sala.timer = setInterval(() => {
    if (sala.fila.size > 0) {
      const itens = [...sala.fila].map(([p, v]) => ({ p, q: v.q, u: v.u }));
      sala.fila.clear();
      for (const c of sala.clientes) c.write(`data: ${JSON.stringify(itens)}\n\n`);
    }
    if (sala.clientes.size === 0 && Date.now() - sala.vazioDesde > 60000) {
      sala.fechada = true;
      clearInterval(sala.timer);
      try { sala.live && sala.live.disconnect(); } catch (e) {}
      salas.delete(user);
      console.log(`[${user}] Sala fechada (ninguém assistindo)`);
    }
  }, 1000);
  return sala;
}

// mantém as conexões abertas atrás de proxies de hospedagem
setInterval(() => {
  for (const s of salas.values()) for (const c of s.clientes) c.write(':\n\n');
}, 15000);

http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/saude') { res.end('ok'); return; }

    if (url.pathname === '/eventos') {
      const user = (url.searchParams.get('user') || '').replace(/^@/, '');
      if (!/^[A-Za-z0-9._]{1,40}$/.test(user)) { res.writeHead(400); res.end('usuario invalido'); return; }
      let sala = salas.get(user);
      if (!sala) {
        if (salas.size >= MAX_SALAS) { res.writeHead(503); res.end('servidor cheio'); return; }
        sala = abrirSala(user);
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(':ok\n\n');
      sala.clientes.add(res);
      req.on('close', () => {
        sala.clientes.delete(res);
        if (sala.clientes.size === 0) sala.vazioDesde = Date.now();
      });
      return;
    }

    fs.readFile(path.join(__dirname, 'index.html'), (e, d) => {
      res.writeHead(e ? 500 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(e ? 'index.html não encontrado' : d);
    });
  })
  .listen(PORTA, '0.0.0.0', () => console.log(`Servidor no ar na porta ${PORTA}`));
