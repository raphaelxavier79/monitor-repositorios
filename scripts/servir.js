#!/usr/bin/env node
/*
 * Servidor local para ver o dash antes de publicar: node scripts/servir.js  →  http://localhost:8080
 * Serve a pasta site/ e, em /dados/, os arquivos de dados/ e cadastro/historico.csv.
 */
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const RAIZ = path.join(__dirname, '..');
const PORTA = +(process.argv[2] || 8080);
const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  let arq;
  if (p === '/dados/historico.csv') arq = path.join(RAIZ, 'cadastro', 'historico.csv');
  else if (p.startsWith('/dados/')) arq = path.join(RAIZ, 'dados', path.basename(p));
  else arq = path.join(RAIZ, 'site', path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  fs.readFile(arq, (e, buf) => {
    if (e) { res.writeHead(404); return res.end('não encontrado'); }
    res.writeHead(200, { 'Content-Type': TIPOS[path.extname(arq)] || 'application/octet-stream' });
    res.end(buf);
  });
}).listen(PORTA, () => console.log(`Dash em http://localhost:${PORTA}  (Ctrl+C para parar)`));
