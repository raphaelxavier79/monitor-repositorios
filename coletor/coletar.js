#!/usr/bin/env node
/*
 * Coletor — Monitoramento de Repositórios Brasileiros
 * Levanta, via site + OAI-PMH (+ REST do DSpace), o cadastro técnico de cada repositório. Sem dependências: Node.js 18+.
 *
 * Uso (a partir da raiz do repositório):
 *   node coletor/coletar.js --contato seu@email.br                 coleta completa de cadastro/repositorios.csv
 *   node coletor/coletar.js --contato seu@email.br --limite 10     teste rápido
 *   node coletor/coletar.js --ids RDS001,RDS010 --refazer          só alguns, ignorando o cache
 *   node coletor/coletar.js --refazer-falhas                       recoleta só quem ficou sem OAI
 *   node coletor/coletar.js --descobrir                            procura OAI por plataforma e novo endereço para quem segue sem OAI
 *   node coletor/coletar.js --consolidar                           só regera coleta.csv/coleta.json a partir do cache
 *
 * Saída: dados/coletas/AAAA-MM-DD/ (raw/RDSxxx.json por repositório, coleta.json, coleta.csv)
 */
'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

// ---------------------------------------------------------------- configuração
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf('--' + k); return i < 0 ? d : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true); };

const HOJE = new Date().toISOString().slice(0, 10);
const RAIZ = path.join(__dirname, '..');
const CFG = {
  entrada: arg('entrada', path.join(RAIZ, 'cadastro', 'repositorios.csv')),
  referencia: arg('referencia', path.join(RAIZ, 'referencia', 'levantamento_manual.csv')),
  saida: arg('saida', path.join(RAIZ, 'dados', 'coletas', HOJE)),

  concorrencia: +arg('concorrencia', 4),
  timeout: +arg('timeout', 25000),
  pausa: +arg('pausa', 400),            // ms entre requisições ao mesmo repositório
  maxPaginasSets: +arg('max-paginas-sets', 30),
  limite: +arg('limite', 0),
  ids: arg('ids', '') ? String(arg('ids')).split(',').map(s => s.trim()) : null,
  refazer: !!arg('refazer', false),
  refazerFalhas: !!arg('refazer-falhas', false),
  descobrir: !!arg('descobrir', false),
  estrito: !!arg('estrito', false),     // não tolera certificado TLS inválido
  consolidar: !!arg('consolidar', false),
  contato: arg('contato', ''),
};
const UA = `ColetorRDS-Brasil/0.1 (monitoramento de repositorios brasileiros; ${CFG.contato || 'sem contato informado'})`;
const RAW = path.join(CFG.saida, 'raw');

// ---------------------------------------------------------------- leitura do cadastro (CSV com ; e aspas)
function lerCSV(arquivo) {
  const t = fs.readFileSync(arquivo, 'utf8').replace(/^﻿/, '');
  const linhas = []; let campo = '', linha = [], aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (aspas) { if (c === '"') { if (t[i + 1] === '"') { campo += '"'; i++; } else aspas = false; } else campo += c; }
    else if (c === '"') aspas = true;
    else if (c === ';') { linha.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; linha.push(campo); linhas.push(linha); linha = []; campo = ''; }
    else campo += c;
  }
  if (campo || linha.length) { linha.push(campo); linhas.push(linha); }
  const cab = linhas.shift().map(h => h.trim());
  return linhas.filter(l => l.some(v => v.trim())).map(l => Object.fromEntries(cab.map((h, i) => [h, (l[i] || '').trim()])));
}
const lista = v => (v || '').split('|').map(x => x.trim()).filter(Boolean);

/** Lê o cadastro e devolve os repositórios ativos no formato interno do coletor. */
function carregarCadastro(arquivo = CFG.entrada, referencia = CFG.referencia) {
  if (/\.json$/i.test(arquivo)) return JSON.parse(fs.readFileSync(arquivo, 'utf8'));
  const ref = {};
  try { lerCSV(referencia).forEach(r => { ref[r.id] = r; }); } catch { /* referência é opcional */ }
  return lerCSV(arquivo)
    .filter(r => r.id && r.url && (r.situacao || 'ativo') !== 'fora_do_universo')
    .map(r => ({
      id: r.id, nomes: [r.nome, ...lista(r.outros_nomes)].filter(Boolean), urls: [r.url, ...lista(r.urls_alternativas)],
      instituicao: r.instituicao, uf: r.uf, uf_sigla: r.uf, tipo: r.esfera, esfera: r.esfera, natureza: r.natureza, emails: [],
      manual: ref[r.id] ? { atualF: { software: ref[r.id].software_manual, versao_2024: ref[r.id].versao_manual_2024, versao_2025_26: ref[r.id].versao_manual_2025_26 } } : {},
    }));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------- cliente HTTP
const CERT_ERR = /CERT|SIGNATURE|SELF_SIGNED|ISSUER|ALTNAME/i;

function once(url, { accept = '*/*', insecure = false, maxBytes = 4 * 1024 * 1024, timeout = CFG.timeout } = {}) {
  return new Promise(resolve => {
    let u;
    try { u = new URL(url); } catch { return resolve({ erro: 'url_invalida' }); }
    const lib = u.protocol === 'https:' ? https : http;
    const t0 = Date.now();
    let done = false;
    const fim = r => { if (!done) { done = true; resolve({ ms: Date.now() - t0, ...r }); } };
    const req = lib.request(u, {
      method: 'GET',
      headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5' },
      timeout,
      rejectUnauthorized: !insecure,
    }, res => {
      const chunks = []; let size = 0; let truncado = false;
      res.on('data', c => {
        size += c.length; chunks.push(c);
        if (size > maxBytes) { truncado = true; res.destroy(); }
      });
      const end = () => fim({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks), truncado });
      res.on('end', end); res.on('close', end);
      res.on('error', end);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })));
    req.on('error', e => fim({ erro: e.code || e.message }));
    req.end();
  });
}

function decode(buf, headers) {
  if (!buf) return '';
  let cs = (/charset=([\w-]+)/i.exec(headers?.['content-type'] || '') || [])[1];
  if (!cs) cs = (/<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 2048).toString('latin1')) || [])[1];
  if (!cs) cs = (/<\?xml[^>]+encoding=["']([\w-]+)/i.exec(buf.subarray(0, 200).toString('latin1')) || [])[1];
  try { return new TextDecoder(cs || 'utf-8').decode(buf); } catch { return buf.toString('utf8'); }
}

/** GET com redirecionamentos, tolerância a TLS inválido (registrada) e decodificação. */
async function get(url, opts = {}) {
  const cadeia = [];
  let atual = url, tls = null;
  for (let i = 0; i < 8; i++) {
    let r = await once(atual, { ...opts, insecure: !!tls });
    if (r.erro && CERT_ERR.test(r.erro) && !CFG.estrito && !tls) {
      tls = r.erro;
      r = await once(atual, { ...opts, insecure: true });
    }
    if (r.erro) return { erro: r.erro, url: atual, cadeia, tls, ms: r.ms };
    if ([301, 302, 303, 307, 308].includes(r.status) && r.headers.location) {
      cadeia.push({ status: r.status, de: atual });
      try { atual = new URL(r.headers.location, atual).href; } catch { return { erro: 'redirect_invalido', url: atual, cadeia, tls }; }
      continue;
    }
    return { status: r.status, url: atual, headers: r.headers, body: decode(r.buf, r.headers), truncado: r.truncado, cadeia, tls, ms: r.ms };
  }
  return { erro: 'redirects_demais', url: atual, cadeia, tls };
}

async function getJSON(url) {
  const r = await get(url, { accept: 'application/json', maxBytes: 1024 * 1024 });
  if (r.erro || r.status !== 200) return { r, json: null };
  try { return { r, json: JSON.parse(r.body) }; } catch { return { r, json: null }; }
}

// ---------------------------------------------------------------- detecções
function antibot(r) {
  if (!r || r.erro) return null;
  const b = r.body || '', h = r.headers || {};
  if (/id=["']anubis|anubis_challenge|\.within\.website|Making sure you.re not a bot/i.test(b)) return 'anubis';
  if (h['cf-mitigated'] === 'challenge' || ([403, 503].includes(r.status) && /Just a moment\.\.\.|challenge-platform|cf-browser-verification/i.test(b))) return 'cloudflare';
  if (/g-recaptcha|hcaptcha\.com|captcha-delivery/i.test(b) && b.length < 30000) return 'captcha';
  return null;
}

const txt = s => s == null ? '' : String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const tag = (x, n) => { const m = new RegExp(`<(?:\\w+:)?${n}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${n}>`, 'i').exec(x || ''); return m ? txt(m[1]) : ''; };
const tags = (x, n) => [...(x || '').matchAll(new RegExp(`<(?:\\w+:)?${n}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${n}>`, 'gi'))].map(m => txt(m[1]));
const isOAI = b => /<(\w+:)?OAI-PMH\b/i.test(b || '');
const oaiErro = b => { const m = /<(?:\w+:)?error[^>]*code=["']([^"']+)["']/i.exec(b || ''); return m ? m[1] : null; };
const resumption = b => { const m = /<(?:\w+:)?resumptionToken\b([^>]*)>([^<]*)</i.exec(b || '') || /<(?:\w+:)?resumptionToken\b([^>]*)\/>/i.exec(b || ''); if (!m) return { token: '', total: null }; const t = /completeListSize=["'](\d+)["']/i.exec(m[1]); return { token: txt(m[2] || ''), total: t ? +t[1] : null }; };

function analisaSite(r) {
  const b = r.body || '';
  const s = {};
  s.titulo = txt((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(b) || [])[1] || '').slice(0, 200);
  s.generator = txt((/<meta[^>]+name=["']generator["'][^>]*content=["']([^"']+)/i.exec(b) || /<meta[^>]+content=["']([^"']+)["'][^>]*name=["']generator["']/i.exec(b) || [])[1] || '');
  const rod = /DSpace\s*(?:software\s*)?(?:version\s*|vers[aã]o\s*)?v?\s*(\d+(?:\.\d+){1,2})/i.exec(txt(b));
  s.versao_rodape = rod ? rod[1] : '';
  if (/<ds-app|<ds-root|<ds-themed|dspace-angular/i.test(b)) s.interface = 'angular (DSpace 7+)';
  else if (/\/jspui\b/i.test(r.url) || /\/jspui\//i.test(b)) s.interface = 'jspui';
  else if (/\/xmlui\b/i.test(r.url) || /\/themes\/(Mirage|Mirage2|Reference)|\/aspect\/artifactbrowser/i.test(b)) s.interface = 'xmlui';
  else s.interface = '';
  // TEDE (customização do IBICT) só faz sentido em interfaces antigas; em 7+ é só um DSpace
  let hostF = ''; try { hostF = new URL(r.url).hostname; } catch { /* */ }
  s.tede = s.interface !== 'angular (DSpace 7+)' && (/\bTEDE\b/.test(s.titulo) || /^tede/i.test(hostF) || /\/tede\/|logo[-_]?tede/i.test(b));
  s.firewall = (/FORTINET|FortiGuard|Web Page Blocked|Sophos.*block|Palo Alto Networks/i.test(b.slice(0, 20000)) || /^Invalid Connection$/i.test(s.titulo)) ? (/certificate expired|certificado.*expirado/i.test(b) || r.tls ? 'firewall: certificado vencido' : 'firewall') : '';
  s.pagina_padrao = /Apache2? .*Default Page|It works!|Welcome to nginx|IIS Windows Server|Test Page for the Apache/i.test(s.titulo);
  const outros = [
    ['Sophia', /sophia\s*biblioteca|sophia\.com\.br|primasoft/i],
    ['Pergamum', /pergamum/i],
    ['Omeka', /omeka/i],
    ['EPrints', /eprints/i],
    ['Dataverse', /dataverse/i],
    ['Joomla', /joomla/i],
    ['WordPress', /wp-content|wordpress/i],
  ];
  s.outro_software = (outros.find(([, re]) => re.test(s.generator) || re.test(b.slice(0, 200000))) || [])[0] || '';
  s.links_oai = [...new Set([...b.matchAll(/(?:href|action)=["']([^"']*\boai\b[^"']*)["']/gi)].map(m => { try { return new URL(m[1].replace(/&amp;/g, '&'), r.url).href; } catch { return null; } }).filter(Boolean))].slice(0, 5);
  // DSpace 7+: URL do backend embutida no estado SSR
  s.rest_embutido = [...new Set([...b.matchAll(/(https?:\/\/[^"'\s\\]+?\/server)(?=\/api|["'\\/])/gi)].map(m => m[1]))].slice(0, 3);
  return s;
}

// ---------------------------------------------------------------- coleta de um repositório
async function coletar(rep) {
  const out = { id: rep.id, nome: rep.nomes[0] || '', uf: rep.uf, tipo: rep.tipo, url_planilha: rep.urls[0], data_coleta: new Date().toISOString(), erros: [] };
  const passo = async (fn) => { await sleep(CFG.pausa); return fn(); };
  out.tentativas = [];
  const anota = (tipo, url, r, ok) => out.tentativas.push({ tipo, url, res: r.erro || r.status, ...(antibot(r) ? { antibot: antibot(r) } : {}), ...(ok ? { ok: true } : {}), ...(!ok && !r.erro && r.body ? { inicio: r.body.replace(/\s+/g, ' ').slice(0, 120) } : {}) });

  // 1. Site -------------------------------------------------------
  let site = await get(rep.urls[0], { accept: 'text/html,*/*' });
  const erroOriginal = site.erro || null;
  if (site.erro && rep.urls.length > 1) {   // tenta URLs alternativas da planilha
    for (const u of rep.urls.slice(1)) { const s2 = await passo(() => get(u, { accept: 'text/html,*/*' })); if (!s2.erro) { site = s2; break; } }
  }
  if (site.erro) {   // variantes: https/http e com/sem www
    const u0 = rep.urls[0];
    const troca = u0.replace(/^https?:/i, m => m.toLowerCase() === 'http:' ? 'https:' : 'http:');
    const www = u => /:\/\/www\./i.test(u) ? u.replace(/:\/\/www\./i, '://') : u.replace(/:\/\//, '://www.');
    for (const v of [troca, www(u0), www(troca)]) {
      const s2 = await passo(() => get(v, { accept: 'text/html,*/*' }));
      if (!s2.erro) { site = s2; out.variante_usada = v; break; }
    }
  }
  out.site = { erro_url_original: erroOriginal, status: site.status || null, erro: site.erro || null, url_final: site.url, redirecionamentos: site.cadeia.length, tls_problema: site.tls, ms: site.ms };
  const hostIni = new URL(rep.urls[0].match(/^https?:/i) ? rep.urls[0] : 'http://' + rep.urls[0]).hostname.replace(/^www\./, '');
  let origem = null;
  try { const uf = new URL(site.url); origem = uf.origin; out.site.mudou_dominio = uf.hostname.replace(/^www\./, '') !== hostIni; } catch { /* */ }
  try {
    const uf = new URL(site.url);
    if (!site.erro && site.status >= 400 && uf.pathname !== '/' && !antibot(site)) {
      const raiz = await passo(() => get(uf.origin + '/', { accept: 'text/html,*/*' }));
      if (!raiz.erro && raiz.status < 400) { out.site_caminho_planilha = { url: site.url, status: site.status }; site = raiz; out.site.status = raiz.status; out.site.url_final = raiz.url; out.site.ms = raiz.ms; out.usou_raiz = true; }
    }
  } catch { /* */ }
  out.antibot = antibot(site);
  const S = site.erro ? {} : analisaSite(site);
  Object.assign(out.site, S);

  // Base de caminhos (contexto) — ex.: http://host/repositorio/jspui -> /repositorio
  const ctx = [];
  try {
    const p = new URL(site.url || rep.urls[0]).pathname.replace(/\/(jspui|xmlui|home|page\/about|handle\/.*)(\/.*)?$/i, '').replace(/\/+$/, '');
    if (p) ctx.push(p);
  } catch { /* */ }
  if (!origem) { try { origem = new URL(rep.urls[0]).origin; } catch { /* */ } }

  // 2. REST DSpace 7+ --------------------------------------------
  out.rest = {};
  if (origem) {
    const doConfig = [];
    for (const c of ['', ...ctx]) {
      const { r, json } = await passo(() => getJSON(origem + c + '/assets/config.json'));
      if (json?.rest?.host) {
        const rr = json.rest;
        const porta = rr.port && ![80, 443].includes(+rr.port) ? ':' + rr.port : '';
        doConfig.push(`${rr.ssl ? 'https' : 'http'}://${rr.host}${porta}${(rr.nameSpace || '/server').replace(/\/+$/, '')}`);
        out.site.config_angular = doConfig[0];
        break;
      } else if (r && !r.erro && r.status !== 404) anota('config', origem + c + '/assets/config.json', r, false);
    }
    const cands = [...new Set([...doConfig, ...(S.rest_embutido || []), origem + '/server', ...ctx.map(c => origem + c + '/server')])];
    for (const base of cands) {
      const { r: rr, json } = await passo(() => getJSON(base + '/api'));
      const okRest = !!(json && (json.dspaceVersion || json.dspaceServer || json._links));
      anota('rest7', base + '/api', rr, okRest);
      if (okRest) {
        out.rest = { tipo: 'dspace7+', base, versao: json.dspaceVersion || '', dspaceUI: json.dspaceUI || '', dspaceServer: json.dspaceServer || '' };
        const itens = await passo(() => getJSON(base + '/api/discover/search/objects?dsoType=ITEM&size=1'));
        const tot = itens.json?._embedded?.searchResult?.page?.totalElements;
        if (tot != null) out.rest.itens = tot;
        for (const [k, p] of [['comunidades', 'core/communities'], ['colecoes', 'core/collections']]) {
          const r = await passo(() => getJSON(`${base}/api/${p}?size=1`));
          if (r.json?.page?.totalElements != null) out.rest[k] = r.json.page.totalElements;
        }
        const et = await passo(() => getJSON(base + '/api/core/entitytypes?size=100'));
        const lista = et.json?._embedded?.entitytypes?.map(e => e.label) || null;
        if (lista) out.rest.tipos_entidade = lista.filter(l => l && l.toLowerCase() !== 'none');
        break;
      }
    }
    // 3. REST DSpace 5/6 -----------------------------------------
    if (!out.rest.tipo) {
      for (const base of [...new Set([origem + '/rest', ...ctx.map(c => origem + c + '/rest')])]) {
        const { r: rr, json } = await passo(() => getJSON(base + '/status'));
        anota('rest6', base + '/status', rr, !!json);
        if (json && (json.sourceVersion || json.apiVersion || 'okay' in json)) {
          out.rest = { tipo: 'dspace-rest-legado', base, versao: json.sourceVersion || '', apiVersion: json.apiVersion || '' };
          break;
        }
      }
    }
  }

  // 4. Descoberta do endpoint OAI ---------------------------------
  out.oai = {};
  if (origem) {
    const c = [];
    (S.links_oai || []).forEach(l => c.push(l.split('?')[0]));
    if (out.rest.base && out.rest.tipo === 'dspace7+') c.push(out.rest.base + '/oai/request');
    c.push(origem + '/server/oai/request', origem + '/oai/request');
    ctx.forEach(p => c.push(origem + p + '/oai/request', origem + p + '/server/oai/request'));
    c.push(origem + '/dspace-oai/request', origem + '/oai');
    // outras plataformas
    const extras = [
      '/oai-pmh-repository/request',          // Omeka Classic
      '/oai/tese/oai.asp', '/oai/artigo/oai.asp', '/oai/oai.asp',   // Sophia
      '/cgi/oai2',                            // EPrints
      '/cgi-bin/oai2.pl',                     // BDTD USP e similares
      '/index.php/index/oai',                 // OJS
      '/greenstone/cgi-bin/oaiserver.cgi',    // Greenstone
    ];
    [...ctx, ''].forEach(p => extras.forEach(e => c.push(origem + p + e)));
    try { const h = new URL(origem); if (/^tede/i.test(h.hostname) && !h.port) c.push(`${h.protocol}//${h.hostname}:8080/oai/request`); } catch { /* */ }
    const alt = origem.startsWith('https:') ? origem.replace('https:', 'http:') : origem.replace('http:', 'https:');
    c.push(alt + '/oai/request', alt + '/server/oai/request');
    const vistos = new Set();
    for (const base of c) {
      if (vistos.has(base)) continue; vistos.add(base);
      const r = await passo(() => get(base + '?verb=Identify', { accept: 'text/xml,application/xml,*/*' }));
      const ab = antibot(r);
      anota('oai', base, r, !r.erro && isOAI(r.body) && /<(\w+:)?Identify\b/i.test(r.body));
      if (ab) { out.oai.antibot = ab; out.oai.candidato_bloqueado = base; continue; }
      if (!r.erro && isOAI(r.body) && /<(\w+:)?Identify\b/i.test(r.body)) {
        const x = r.body;
        Object.assign(out.oai, {
          endpoint: base,
          baseURL: tag(x, 'baseURL'),
          nome: tag(x, 'repositoryName'),
          protocolo: tag(x, 'protocolVersion'),
          emails_admin: tags(x, 'adminEmail'),
          earliestDatestamp: tag(x, 'earliestDatestamp'),
          deletedRecord: tag(x, 'deletedRecord'),
          granularity: tag(x, 'granularity'),
          repositoryIdentifier: tag(x, 'repositoryIdentifier'),
          toolkit: [tag(x, 'title'), tag(x, 'version')].filter(Boolean).join(' '),
          xoai: /xoai|lyncode/i.test(x),
          tls_problema: r.tls,
          ms: r.ms,
        });
        break;
      }
    }
  }

  if (out.oai.endpoint && /\/oai\/(tese|artigo)\/oai\.asp$/i.test(out.oai.endpoint)) {
    out.oai.endpoints_sophia = [];
    for (const t of ['tese', 'artigo']) {
      const u = out.oai.endpoint.replace(/\/oai\/(tese|artigo)\/oai\.asp$/i, `/oai/${t}/oai.asp`);
      const r = await passo(() => get(u + '?verb=Identify', { accept: 'text/xml' }));
      if (!r.erro && isOAI(r.body) && /<(\w+:)?Identify\b/i.test(r.body)) out.oai.endpoints_sophia.push(u);
    }
  }
  if (out.oai.endpoint) {
    const ep = out.oai.endpoint;
    // ListMetadataFormats
    const mf = await passo(() => get(ep + '?verb=ListMetadataFormats', { accept: 'text/xml' }));
    out.oai.formatos = mf.erro ? [] : tags(mf.body, 'metadataPrefix');
    if (out.oai.formatos.includes('xoai')) out.oai.xoai = true;

    // ListSets (paginado)
    let sets = [], tok = '', pag = 0, erroSets = null;
    do {
      const u = tok ? `${ep}?verb=ListSets&resumptionToken=${encodeURIComponent(tok)}` : `${ep}?verb=ListSets`;
      const r = await passo(() => get(u, { accept: 'text/xml' }));
      if (r.erro) { erroSets = r.erro; break; }
      const e = oaiErro(r.body); if (e) { erroSets = e; break; }
      const blocos = [...r.body.matchAll(/<(?:\w+:)?set>([\s\S]*?)<\/(?:\w+:)?set>/gi)].map(m => ({ spec: tag(m[1], 'setSpec'), nome: tag(m[1], 'setName') }));
      sets = sets.concat(blocos);
      tok = resumption(r.body).token; pag++;
    } while (tok && pag < CFG.maxPaginasSets);
    out.oai.n_sets = sets.length;
    out.oai.sets_incompleto = !!tok;
    out.oai.n_colecoes = sets.filter(s => /^col_/i.test(s.spec)).length;
    out.oai.n_comunidades = sets.filter(s => /^com_/i.test(s.spec)).length;
    const reTese = /tese|disserta|thes[ie]s|stricto|p[oó]s-gradua|bdtd|mestrado|doutorado/i;
    out.oai.sets_teses = sets.filter(s => reTese.test(s.nome)).map(s => `${s.spec}=${s.nome}`).slice(0, 50);
    if (erroSets) out.oai.erro_sets = erroSets;

    // ListIdentifiers — total e atividade recente
    const pref = out.oai.formatos.includes('oai_dc') ? 'oai_dc' : (out.oai.formatos[0] || 'oai_dc');
    const li = await passo(() => get(`${ep}?verb=ListIdentifiers&metadataPrefix=${pref}`, { accept: 'text/xml' }));
    if (!li.erro && isOAI(li.body)) {
      const e = oaiErro(li.body);
      if (e) out.oai.erro_identifiers = e;
      else {
        const rt = resumption(li.body);
        const n = (li.body.match(/<(?:\w+:)?header\b/gi) || []).length;
        out.oai.completeListSize = rt.total != null ? rt.total : (rt.token ? null : n);
        out.oai.deletados_1a_pagina = (li.body.match(/<(?:\w+:)?header[^>]*status=["']deleted/gi) || []).length;
      }
    }
    const desde = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
    const rec = await passo(() => get(`${ep}?verb=ListIdentifiers&metadataPrefix=${pref}&from=${desde}`, { accept: 'text/xml' }));
    if (!rec.erro && isOAI(rec.body)) {
      const e = oaiErro(rec.body);
      if (e === 'noRecordsMatch') out.oai.modificados_12m = 0;
      else if (!e) { const rt = resumption(rec.body); out.oai.modificados_12m = rt.total != null ? rt.total : (rt.token ? '>1 página' : (rec.body.match(/<(?:\w+:)?header\b/gi) || []).length); }
    }

    // Entidades via OAI (quando não há REST 7+)
    if (!out.rest.tipos_entidade && out.oai.formatos.includes('xoai')) {
      const lr = await passo(() => get(`${ep}?verb=ListRecords&metadataPrefix=xoai`, { accept: 'text/xml' }));
      if (!lr.erro && isOAI(lr.body) && !oaiErro(lr.body)) {
        const b = lr.body;
        const m = [...b.matchAll(/<element name=["']entity["']>\s*<element name=["']type["']>[\s\S]*?<field[^>]*>([^<]+)</gi)].map(x => x[1].trim());
        out.oai.entidades_amostra = [...new Set(m)];
        out.oai.relacoes_amostra = /<element name=["']relation["']>\s*<element name=["']is[A-Z]\w+Of\w+["']/.test(b) || /relationship\.type|dspace\.entity\.type/i.test(b);
      }
    }
  }

  out.resumo = resumir(rep, out);
  return out;
}

// ---------------------------------------------------------------- descoberta de novo endereço
function dominioInstitucional(host) {
  const p = host.replace(/^www\./, '').split('.');
  if (p.length >= 3 && p[p.length - 1] === 'br' && /^(edu|gov|org|com|leg|jus|mil|net|art|mp|def|tc)$/.test(p[p.length - 2])) return p.slice(-3).join('.');
  return p.slice(-2).join('.');
}

async function pareceRepositorio(url) {
  // teste rápido: a página responde e há OAI ou REST DSpace na raiz
  const r = await get(url, { accept: 'text/html,*/*', timeout: 12000 });
  if (r.erro || r.status >= 400) return null;
  let origem; try { origem = new URL(r.url).origin; } catch { return null; }
  const S = analisaSite(r);
  if (S.pagina_padrao) return null;
  for (const t of ['/server/oai/request', '/oai/request', '/oai-pmh-repository/request', '/oai/tese/oai.asp']) {
    const o = await get(origem + t + '?verb=Identify', { accept: 'text/xml', timeout: 12000 });
    if (!o.erro && isOAI(o.body) && /<(\w+:)?Identify\b/i.test(o.body)) return { url: r.url, por: 'OAI ' + t };
  }
  const a = await getJSON(origem + '/server/api');
  if (a.json?.dspaceVersion) return { url: r.url, por: 'REST DSpace' };
  if (/^DSpace/i.test(S.generator) || /angular|jspui|xmlui/.test(S.interface)) return { url: r.url, por: 'interface DSpace' };
  return null;
}

async function descobrir(rep, anterior) {
  const d = { tentado: new Date().toISOString(), candidatos: [] };
  const u0 = rep.urls[0];
  let host; try { host = new URL(/^https?:/i.test(u0) ? u0 : 'http://' + u0).hostname; } catch { return d; }
  const dom = dominioInstitucional(host);
  const ehIP = /^\d+\.\d+\.\d+\.\d+$/.test(host);

  // 1. Wayback Machine: última captura conhecida
  try {
    const { json } = await getJSON(`https://archive.org/wayback/available?url=${encodeURIComponent(u0)}`);
    const c = json?.archived_snapshots?.closest;
    if (c) d.wayback = { data: `${c.timestamp.slice(0, 4)}-${c.timestamp.slice(4, 6)}-${c.timestamp.slice(6, 8)}`, url: c.url, status: c.status };
  } catch { /* */ }

  const cands = new Map();   // url -> fonte
  // 2. links "repositório" no site da instituição
  for (const home of ehIP ? [] : [`https://www.${dom}/`, `https://${dom}/`]) {
    const r = await get(home, { accept: 'text/html', timeout: 15000 });
    if (r.erro || r.status >= 400) continue;
    const links = [...(r.body || '').matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)]
      .filter(m => /reposit[oó]rio|bdtd|biblioteca digital|teses e disserta|dspace|produ[cç][aã]o (cient|intelect)/i.test(m[1] + ' ' + txt(m[2])))
      .map(m => { try { return new URL(m[1].replace(/&amp;/g, '&'), r.url).href; } catch { return null; } })
      .filter(Boolean);
    links.slice(0, 8).forEach(l => cands.set(l, 'link no site da instituição'));
    if (links.length) break;
  }
  // 3. nomes de host usuais no domínio da instituição
  if (!ehIP) for (const h of ['repositorio', 'ri', 'repositorioinstitucional', 'repositorio-institucional', 'bdtd', 'tede', 'tede2', 'dspace', 'bd', 'arquivo', 'producao'])
    cands.set(`https://${h}.${dom}/`, 'nome de host usual');

  const hostOrig = host.replace(/^www\./, '');
  for (const [url, fonte] of cands) {
    let h; try { h = new URL(url).hostname.replace(/^www\./, ''); } catch { continue; }
    if (h === hostOrig) continue;  // o próprio endereço já foi testado
    await sleep(CFG.pausa);
    const ok = await pareceRepositorio(url);
    d.candidatos.push({ url, fonte, ok: !!ok });
    if (ok) { d.encontrado = { url: ok.url, fonte, evidencia: ok.por }; break; }
  }
  return d;
}

// ---------------------------------------------------------------- síntese
function resumir(rep, o) {
  const r = {};
  const S = o.site || {};
  const vRest = /(\d+(?:\.\d+){1,2})/.exec(o.rest?.versao || '');
  const vGen = /DSpace\s*(\d+(?:\.\d+){1,2})/i.exec(S.generator || '');
  if (vRest) Object.assign(r, { software: 'DSpace', versao: vRest[1], fonte_versao: o.rest.tipo === 'dspace7+' ? 'REST /server/api' : 'REST /rest/status' });
  else if (vGen) Object.assign(r, { software: 'DSpace', versao: vGen[1], fonte_versao: 'meta generator' });
  else if (S.versao_rodape) Object.assign(r, { software: 'DSpace', versao: S.versao_rodape, fonte_versao: 'rodapé do site' });
  else if (o.rest?.tipo === 'dspace7+' || /angular/.test(S.interface || '')) Object.assign(r, { software: 'DSpace', versao: '7+ (não exposta)', fonte_versao: 'interface' });
  else if (/jspui|xmlui/.test(S.interface || '') || o.rest?.tipo === 'dspace-rest-legado' || /^DSpace/i.test(S.generator || '')) Object.assign(r, { software: 'DSpace', versao: '≤6 (não exposta)', fonte_versao: 'interface' });
  else if (S.outro_software) Object.assign(r, { software: S.outro_software, versao: '', fonte_versao: 'assinatura do site' });
  else if (/\/server\/oai\/request$/.test(o.oai?.endpoint || '')) Object.assign(r, { software: 'DSpace', versao: '7+ (não exposta)', fonte_versao: 'caminho do OAI (/server)' });
  else if (o.oai?.xoai) Object.assign(r, { software: 'DSpace', versao: '(não exposta)', fonte_versao: 'OAI (formato xoai)' });
  else Object.assign(r, { software: '', versao: '', fonte_versao: '' });
  if (r.software === 'DSpace' && S.tede) r.software = 'DSpace (TEDE)';

  // comparação com levantamento manual
  const man = rep.manual?.atualF || rep.manual?.versoes || rep.manual?.atualizada || {};
  r.versao_manual = man.versao_2025_26 || '';
  const vm = /(\d+(?:\.\d+){1,2})/.exec(r.versao_manual || '');
  if (!vm) r.comparacao_manual = r.versao_manual ? 'manual sem versão' : 'sem manual';
  else if (!/^\d/.test(r.versao || '')) r.comparacao_manual = 'não detectada';
  else r.comparacao_manual = (r.versao.startsWith(vm[1]) || vm[1].startsWith(r.versao)) ? 'confere' : 'diverge';

  // totais
  if (o.rest?.itens != null) { r.registros = o.rest.itens; r.fonte_registros = 'REST (itens públicos)'; }
  else if (o.oai?.completeListSize != null) { r.registros = o.oai.completeListSize; r.fonte_registros = 'OAI completeListSize'; }
  else { r.registros = ''; r.fonte_registros = o.oai?.endpoint ? 'OAI não informa' : ''; }

  // entidades
  if (o.rest?.tipos_entidade) { r.entidades = o.rest.tipos_entidade.length ? 'sim' : 'não'; r.tipos_entidade = o.rest.tipos_entidade.join(', '); r.fonte_entidades = 'REST entitytypes'; }
  else if (/^≤6/.test(r.versao) || /^[1-6]\./.test(r.versao)) { r.entidades = 'não (versão sem suporte)'; r.tipos_entidade = ''; r.fonte_entidades = 'inferido pela versão'; }
  else if (o.oai?.entidades_amostra) { r.entidades = (o.oai.entidades_amostra.length || o.oai.relacoes_amostra) ? 'sim' : 'não (amostra)'; r.tipos_entidade = o.oai.entidades_amostra.join(', '); r.fonte_entidades = 'OAI xoai (amostra)'; }
  else if (/^≤6/.test(r.versao) || /^[1-6]\./.test(r.versao)) { r.entidades = 'não (versão sem suporte)'; r.tipos_entidade = ''; r.fonte_entidades = 'inferido pela versão'; }
  else { r.entidades = 'indeterminado'; r.tipos_entidade = ''; r.fonte_entidades = ''; }

  // status geral
  const redeErro = { ENOTFOUND: 'domínio não existe (DNS)', EAI_AGAIN: 'falha de DNS', ECONNREFUSED: 'conexão recusada', ECONNRESET: 'conexão derrubada', TIMEOUT: 'sem resposta (timeout)', ETIMEDOUT: 'sem resposta (timeout)', EHOSTUNREACH: 'servidor inalcançável' };
  if (o.oai?.endpoint) r.status = (S.status && S.status >= 400) ? `ok (OAI), site com HTTP ${S.status}` : 'ok';
  else if (o.antibot) r.status = `bloqueado (${o.antibot})`;
  else if (o.oai?.antibot) r.status = `OAI bloqueado (${o.oai.antibot})`;
  else if (S.firewall) r.status = S.tls_problema ? `bloqueado por firewall (TLS: ${S.tls_problema})` : 'bloqueado por firewall';
  else if (S.erro) r.status = 'fora do ar: ' + (redeErro[S.erro] || S.erro);
  else if ([401, 403].includes(S.status)) r.status = `acesso negado (HTTP ${S.status})`;
  else if (S.status >= 400) r.status = `erro HTTP ${S.status}`;
  else if (S.pagina_padrao) r.status = 'servidor sem repositório (página padrão)';
  else if (r.software) r.status = 'site ok, OAI não encontrado';
  else r.status = 'site ok, sem sinal de repositório';
  const hostDe = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
  if (o.descoberta?.encontrado && o.status_original && hostDe(o.descoberta.encontrado.url) !== hostDe(o.url_planilha)) r.status = 'novo endereço → ' + r.status;
  return r;
}

// ---------------------------------------------------------------- CSV
const REGIAO = { AC: 'Norte', AP: 'Norte', AM: 'Norte', PA: 'Norte', RO: 'Norte', RR: 'Norte', TO: 'Norte', AL: 'Nordeste', BA: 'Nordeste', CE: 'Nordeste', MA: 'Nordeste', PB: 'Nordeste', PE: 'Nordeste', PI: 'Nordeste', RN: 'Nordeste', SE: 'Nordeste', DF: 'Centro-Oeste', GO: 'Centro-Oeste', MT: 'Centro-Oeste', MS: 'Centro-Oeste', ES: 'Sudeste', MG: 'Sudeste', RJ: 'Sudeste', SP: 'Sudeste', PR: 'Sul', RS: 'Sul', SC: 'Sul' };
const COLS = [
  ['id', o => o.id], ['nome', o => o.nome], ['uf', o => o._rep?.uf_sigla || o.uf], ['regiao', o => REGIAO[o._rep?.uf_sigla || o.uf] || ''], ['esfera', o => o._rep?.esfera], ['natureza', o => o._rep?.natureza], ['tipo_planilha', o => o.tipo],
  ['status', o => o.resumo.status],
  ['url_planilha', o => o.url_planilha], ['url_final', o => o.site.url_final], ['mudou_dominio', o => o.site.mudou_dominio ? 'sim' : ''], ['mesmo_destino_que', o => o._mesmo_destino || ''], ['caminho_planilha_com_erro', o => o.site_caminho_planilha ? `HTTP ${o.site_caminho_planilha.status} (usada a raiz)` : (o.variante_usada && o.site.erro_url_original ? `${o.site.erro_url_original} (usada ${o.variante_usada})` : '')],
  ['http_site', o => o.site.status ?? o.site.erro], ['tempo_ms_site', o => o.site.ms], ['tls_problema', o => o.site.tls_problema], ['antibot', o => o.antibot || o.oai.antibot],
  ['titulo_site', o => o.site.titulo],
  ['software', o => o.resumo.software], ['versao', o => o.resumo.versao], ['fonte_versao', o => o.resumo.fonte_versao],
  ['interface', o => o.site.interface], ['generator', o => o.site.generator],
  ['versao_manual_2025_26', o => o.resumo.versao_manual], ['comparacao_manual', o => o.resumo.comparacao_manual],
  ['registros', o => o.resumo.registros], ['fonte_registros', o => o.resumo.fonte_registros],
  ['comunidades_rest', o => o.rest.comunidades], ['colecoes_rest', o => o.rest.colecoes],
  ['entidades', o => o.resumo.entidades], ['tipos_entidade', o => o.resumo.tipos_entidade], ['fonte_entidades', o => o.resumo.fonte_entidades],
  ['oai_endpoint', o => o.oai.endpoint], ['oai_baseURL_declarada', o => o.oai.baseURL], ['baseURL_divergente', o => o.oai.endpoint && o.oai.baseURL ? (norm(o.oai.baseURL) === norm(o.oai.endpoint) ? 'não' : 'sim') : ''], ['oai_nome', o => o.oai.nome],
  ['oai_email_admin', o => (o.oai.emails_admin || []).join(' | ')], ['oai_earliest', o => o.oai.earliestDatestamp],
  ['oai_deleted', o => o.oai.deletedRecord], ['oai_granularity', o => o.oai.granularity], ['oai_xoai', o => o.oai.endpoint ? ((o.oai.xoai || (o.oai.formatos || []).includes('xoai')) ? 'sim' : 'não') : ''],
  ['oai_tempo_ms', o => o.oai.ms],
  ['formatos', o => (o.oai.formatos || []).join(' ')],
  ['tem_oai_capes', o => fmt(o, /capes/i)], ['tem_openaire', o => fmt(o, /openaire/i)], ['tem_mtd2br', o => fmt(o, /mtd/i)], ['tem_etdms', o => fmt(o, /etd/i)], ['tem_dim_xoai', o => fmt(o, /^(dim|xoai)$/i)],
  ['n_sets', o => o.oai.n_sets], ['n_colecoes_oai', o => o.oai.n_colecoes], ['n_comunidades_oai', o => o.oai.n_comunidades],
  ['sets_teses', o => (o.oai.sets_teses || []).length || (o.oai.endpoint ? 0 : '')],
  ['datestamp_ultimos_12m', o => o.oai.modificados_12m],
  ['status_original', o => o.status_original || ''], ['endereco_descoberto', o => o.descoberta?.encontrado?.url || ''], ['fonte_descoberta', o => o.descoberta?.encontrado ? `${o.descoberta.encontrado.fonte} (${o.descoberta.encontrado.evidencia})` : ''],
  ['wayback_ultima_captura', o => o.descoberta?.wayback?.data || ''], ['oai_endpoints_sophia', o => (o.oai.endpoints_sophia || []).join(' | ')],
  ['data_coleta', o => o.data_coleta],
];
const norm = u => String(u).replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, '').toLowerCase();
const fmt = (o, re) => o.oai.endpoint ? ((o.oai.formatos || []).some(f => re.test(f)) ? 'sim' : 'não') : '';
const esc = v => { v = v == null ? '' : String(v); return /[;"\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };

function consolidar(reps) {
  const todos = [];
  for (const rep of reps) {
    const f = path.join(RAW, rep.id + '.json');
    if (!fs.existsSync(f)) continue;
    const o = JSON.parse(fs.readFileSync(f, 'utf8'));
    o.resumo = resumir(rep, o);                 // recalcula com as regras atuais
    o._rep = rep;
    todos.push(o);
  }
  // repositórios da lista que terminam no mesmo lugar (redirecionamentos, duplicatas)
  const chave = o => o.rest?.base || o.oai?.endpoint || (o.site?.status === 200 && !o.site?.pagina_padrao ? (o.site.url_final || '').replace(/\/+$/, '') : '');
  const grupos = {};
  todos.forEach(o => { const k = chave(o); if (k) (grupos[k] = grupos[k] || []).push(o.id); });
  todos.forEach(o => { const g = grupos[chave(o)]; if (g && g.length > 1) o._mesmo_destino = g.filter(i => i !== o.id).join(','); });
  const linhas = [COLS.map(c => c[0]).join(';'), ...todos.map(o => COLS.map(([, f]) => { try { return esc(f(o)); } catch { return ''; } }).join(';'))];
  fs.writeFileSync(path.join(CFG.saida, 'coleta.csv'), '\ufeff' + linhas.join('\r\n'));
  todos.forEach(o => { delete o._rep; delete o._emails; });
  fs.writeFileSync(path.join(CFG.saida, 'coleta.json'), JSON.stringify(todos, null, 1));
  const cont = todos.reduce((a, o) => (a[o.resumo.status] = (a[o.resumo.status] || 0) + 1, a), {});
  console.log(`\n${todos.length} repositórios consolidados em ${CFG.saida}`);
  console.table(cont);
}

// ---------------------------------------------------------------- principal
async function main() {
  fs.mkdirSync(RAW, { recursive: true });
  let reps = carregarCadastro();
  if (CFG.ids) reps = reps.filter(r => CFG.ids.includes(r.id));
  if (CFG.limite) reps = reps.slice(0, CFG.limite);
  if (CFG.consolidar) return consolidar(reps);
  if (CFG.descobrir) {
    const alvo = reps.filter(r => { try { const o = JSON.parse(fs.readFileSync(path.join(RAW, r.id + '.json'), 'utf8')); return !o.oai?.endpoint && !(o.descoberta && !CFG.refazer); } catch { return false; } });
    console.log(`Descoberta de novo endereço/OAI para ${alvo.length} repositórios sem OAI.`);
    let n = 0;
    const w = async () => {
      while (alvo.length) {
        const rep = alvo.shift();
        const f = path.join(RAW, rep.id + '.json');
        const ant = JSON.parse(fs.readFileSync(f, 'utf8'));
        let res = ant;
        try {
          // 1º: recoleta no endereço atual (pega os novos caminhos de OAI por plataforma)
          let o = await coletar(rep);
          if (!o.oai?.endpoint) {
            const d = await descobrir(rep, o);
            if (d.encontrado) {
              const novo = await coletar({ ...rep, urls: [d.encontrado.url] });
              novo.status_original = resumir(rep, o).status;
              novo.url_planilha = rep.urls[0];
              novo.descoberta = d;
              o = novo;
            } else o.descoberta = d;
          }
          res = o;
        } catch (e) { res.descoberta = { erro: String(e) }; }
        fs.writeFileSync(f, JSON.stringify(res, null, 1));
        n++;
        const st = resumir(rep, res).status;
        console.log(`[${String(n).padStart(3)}] ${rep.id} ${st.padEnd(45)} ${res.descoberta?.encontrado?.url || ''}`);
      }
    };
    await Promise.all(Array.from({ length: CFG.concorrencia }, w));
    return consolidar(reps);
  }
  if (!CFG.contato) console.warn('Aviso: use --contato seu@email.br para identificar a coleta no User-Agent (boa prática).');

  const semOAI = r => { try { return !JSON.parse(fs.readFileSync(path.join(RAW, r.id + '.json'), 'utf8')).oai?.endpoint; } catch { return true; } };
  const fila = reps.filter(r => CFG.refazer || !fs.existsSync(path.join(RAW, r.id + '.json')) || (CFG.refazerFalhas && semOAI(r)));
  console.log(`${reps.length} repositórios; ${fila.length} a coletar (${reps.length - fila.length} já no cache). Concorrência ${CFG.concorrencia}.`);
  let feitos = 0;
  const total = fila.length;
  const worker = async () => {
    while (fila.length) {
      const rep = fila.shift();
      let o;
      try { o = await coletar(rep); }
      catch (e) { o = { id: rep.id, nome: rep.nomes[0], url_planilha: rep.urls[0], erro_fatal: String(e && e.stack || e), site: {}, rest: {}, oai: {}, erros: [] }; }
      fs.writeFileSync(path.join(RAW, rep.id + '.json'), JSON.stringify(o, null, 1));
      feitos++;
      const st = o.resumo ? o.resumo.status : 'erro';
      console.log(`[${String(feitos).padStart(3)}/${total}] ${rep.id} ${st.padEnd(28)} ${(o.resumo?.software || '')} ${(o.resumo?.versao || '')}  ${rep.urls[0]}`);
    }
  };
  await Promise.all(Array.from({ length: CFG.concorrencia }, worker));
  consolidar(reps);
}

if (require.main === module) main();
module.exports = { coletar, descobrir, resumir, carregarCadastro, lerCSV, get, getJSON, isOAI, REGIAO, CFG };
