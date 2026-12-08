#!/usr/bin/env node
/*
 * Processa pedidos de alteração do cadastro feitos por formulário de issue do GitHub.
 *
 *   node scripts/pedido.js validar   → testa o pedido (URL, OAI, duplicatas) e escreve comentario.md
 *   node scripts/pedido.js aplicar   → aplica o pedido em cadastro/repositorios.csv, registra em cadastro/historico.csv
 *                                      e escreve comentario.md e alterado.txt (id do repositório alterado)
 *
 * Lê do ambiente: ISSUE_BODY, ISSUE_TITLE, ISSUE_LABELS (separadas por vírgula), ISSUE_NUMBER, ISSUE_AUTHOR, APROVADOR.
 * O conteúdo da issue é tratado só como dado (nunca é executado).
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { lerCSV, coletar, resumir, REGIAO } = require('../coletor/coletar.js');

const RAIZ = path.join(__dirname, '..');
const CAD = path.join(RAIZ, 'cadastro', 'repositorios.csv');
const HIST = path.join(RAIZ, 'cadastro', 'historico.csv');
const HOJE = new Date().toISOString().slice(0, 10);

const COLUNAS = ['id', 'nome', 'outros_nomes', 'instituicao', 'url', 'urls_alternativas', 'uf', 'esfera', 'natureza', 'situacao', 'motivo_situacao', 'fonte_uf', 'observacoes', 'atualizado_em'];
const NATUREZAS = ['Universidade ou instituto federal', 'Universidade estadual ou municipal', 'Instituição privada', 'Instituto de pesquisa', 'Órgão de governo, legislativo ou judiciário', 'Associação, conselho ou temático'];

// ---------------------------------------------------------------- leitura do formulário
// Rótulos dos campos nos formulários (.github/ISSUE_TEMPLATE) → nome interno
const ROTULOS = {
  'id do repositório': 'id', 'nome do repositório': 'nome', 'outros nomes': 'outros_nomes', 'instituição': 'instituicao',
  'url do repositório': 'url', 'nova url': 'url', 'urls alternativas': 'urls_alternativas', 'uf': 'uf', 'esfera': 'esfera',
  'natureza': 'natureza', 'situação': 'situacao', 'motivo': 'motivo_situacao', 'observações': 'observacoes', 'justificativa': 'justificativa',
};
function lerFormulario(corpo) {
  const campos = {};
  const partes = String(corpo || '').split(/^###\s+/m).slice(1);
  for (const p of partes) {
    const [rotulo, ...resto] = p.split('\n');
    const chave = ROTULOS[rotulo.trim().toLowerCase().replace(/\s*\(.*\)$/, '')];
    let v = resto.join('\n').trim();
    if (!chave) continue;
    if (/^_no response_$/i.test(v) || /^\(manter\)$/i.test(v) || v === 'None') v = '';
    campos[chave] = v;
  }
  if (campos.uf) campos.uf = (/\b([A-Z]{2})\b/.exec(campos.uf) || [])[1] || (/internacional/i.test(campos.uf) ? '' : campos.uf);
  if (campos.situacao) campos.situacao = /fora/i.test(campos.situacao) ? 'fora_do_universo' : 'ativo';
  if (campos.id) campos.id = campos.id.toUpperCase().replace(/\s/g, '');
  return campos;
}
function tipoPedido() {
  const l = (process.env.ISSUE_LABELS || '').toLowerCase();
  const t = (process.env.ISSUE_TITLE || '').toLowerCase();
  for (const k of ['adicionar', 'editar', 'remover']) if (l.includes(k) || t.startsWith(`[${k}]`)) return k;
  return null;
}

// ---------------------------------------------------------------- CSV
const esc = v => { v = v == null ? '' : String(v).replace(/\r?\n/g, ' '); return /[;"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
function gravarCadastro(linhas) {
  fs.writeFileSync(CAD, [COLUNAS.join(';'), ...linhas.map(r => COLUNAS.map(c => esc(r[c])).join(';'))].join('\n') + '\n');
}
function registrarHistorico(reg) {
  const cab = ['data', 'issue', 'tipo', 'id', 'autor', 'aprovador', 'alteracoes', 'justificativa'];
  const novo = !fs.existsSync(HIST);
  fs.appendFileSync(HIST, (novo ? cab.join(';') + '\n' : '') + cab.map(c => esc(reg[c])).join(';') + '\n');
}

// ---------------------------------------------------------------- validação
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
function problemas(tipo, f, cad) {
  const p = [];
  const existente = f.id && cad.find(r => r.id === f.id);
  if (tipo !== 'adicionar' && !existente) p.push(`O ID **${f.id || '(vazio)'}** não existe no cadastro.`);
  if (tipo === 'adicionar') {
    if (!f.nome) p.push('Falta o nome do repositório.');
    if (!f.url) p.push('Falta a URL.');
  }
  if (f.url && !/^https?:\/\/[^\s/]+\.[^\s]+/i.test(f.url)) p.push(`A URL \`${f.url}\` não parece válida (precisa começar com http:// ou https://).`);
  if (f.natureza && !NATUREZAS.includes(f.natureza)) p.push(`Natureza desconhecida: ${f.natureza}.`);
  if (f.uf && !REGIAO[f.uf]) p.push(`UF desconhecida: ${f.uf}.`);
  if (f.url) {
    const dup = cad.filter(r => r.id !== f.id && (host(r.url) === host(f.url) || (r.urls_alternativas || '').split('|').some(u => host(u.trim()) === host(f.url))));
    if (dup.length) p.push(`⚠️ Já existe no cadastro com o mesmo endereço: ${dup.map(d => `**${d.id}** (${d.nome}${d.situacao === 'fora_do_universo' ? ', fora do universo' : ''})`).join(', ')}. Confira se não é duplicata.`);
  }
  return { p, existente };
}

async function testarURL(f, existente) {
  const rep = { id: f.id || 'NOVO', nomes: [f.nome || existente?.nome || ''], urls: [f.url], uf: f.uf || existente?.uf || '', tipo: '', emails: [], manual: {} };
  const o = await coletar(rep);
  const r = resumir(rep, o);
  const linhas = [
    `| Situação | ${r.status} |`, '|---|---|',
    `| Software / versão | ${[r.software, r.versao].filter(Boolean).join(' ') || '—'} |`,
    `| Endpoint OAI | ${o.oai?.endpoint ? '`' + o.oai.endpoint + '`' : '—'} |`,
    `| Nome declarado no OAI | ${o.oai?.nome || '—'} |`,
    `| Registros | ${r.registros !== '' ? Number(r.registros).toLocaleString('pt-BR') + ` (${r.fonte_registros})` : '—'} |`,
    `| Formatos | ${(o.oai?.formatos || []).join(', ') || '—'} |`,
  ];
  if (o.site?.url_final && host(o.site.url_final) !== host(f.url)) linhas.push(`| Redireciona para | ${o.site.url_final} |`);
  return { ok: !!o.oai?.endpoint, tabela: linhas.join('\n'), status: r.status };
}

// ---------------------------------------------------------------- principal
async function main() {
  const acao = process.argv[2];
  const tipo = tipoPedido();
  const f = lerFormulario(process.env.ISSUE_BODY);
  const cad = lerCSV(CAD);
  const out = [];
  if (!tipo) { fs.writeFileSync('comentario.md', 'Não consegui identificar o tipo do pedido (adicionar, editar ou remover).'); process.exit(1); }
  const { p, existente } = problemas(tipo, f, cad);

  if (acao === 'validar') {
    out.push(`### Verificação automática do pedido (${tipo})`);
    if (existente) out.push(`Repositório atual: **${existente.id}** · ${existente.nome} · ${existente.url}`);
    if (p.length) out.push('', '**Pontos a conferir:**', ...p.map(x => `- ${x}`));
    if (f.url && !p.some(x => x.includes('não parece válida'))) {
      out.push('', `**Teste do endereço** \`${f.url}\`:`, '');
      try { const t = await testarURL(f, existente); out.push(t.tabela); if (!t.ok) out.push('', 'Nenhum endpoint OAI foi encontrado. O pedido pode ser aprovado mesmo assim, por exemplo para registrar um repositório fora do ar, mas confira o endereço.'); }
      catch (e) { out.push(`Falha ao testar: ${e.message}`); }
    }
    if (tipo === 'remover') out.push('', 'A remoção não apaga o repositório: ele passa a **fora do universo**, com o motivo e a data registrados, e deixa de ser coletado. O histórico de coletas é preservado.');
    out.push('', p.some(x => !x.startsWith('⚠️')) ? '❌ Corrija os pontos acima editando a issue; a verificação roda de novo.' : '✅ Pronto para revisão. Para aplicar, alguém da equipe adiciona o rótulo **aprovado**.');
    fs.writeFileSync('comentario.md', out.join('\n'));
    return;
  }

  if (acao === 'aplicar') {
    if (p.some(x => !x.startsWith('⚠️'))) { fs.writeFileSync('comentario.md', ['❌ O pedido não foi aplicado:', ...p.map(x => `- ${x}`)].join('\n')); process.exit(1); }
    const mudancas = [];
    let id = f.id;
    if (tipo === 'adicionar') {
      const max = Math.max(0, ...cad.map(r => +(/^RDS(\d+)$/.exec(r.id) || [0, 0])[1]));
      id = 'RDS' + String(max + 1).padStart(3, '0');
      const novo = Object.fromEntries(COLUNAS.map(c => [c, '']));
      Object.assign(novo, { id, situacao: 'ativo', fonte_uf: f.uf ? 'formulário' : '', atualizado_em: HOJE });
      for (const c of COLUNAS) if (f[c] && !['id', 'situacao', 'atualizado_em'].includes(c)) { novo[c] = f[c]; mudancas.push(`${c}: ${f[c]}`); }
      cad.push(novo);
    } else {
      const r = cad.find(x => x.id === id);
      if (tipo === 'remover') {
        r.situacao = 'fora_do_universo';
        r.motivo_situacao = [f.motivo_situacao, f.observacoes].filter(Boolean).join(' — ');
        mudancas.push(`situacao: fora_do_universo`, `motivo: ${r.motivo_situacao}`);
      } else {
        for (const c of COLUNAS) {
          if (['id', 'atualizado_em'].includes(c) || !f[c] || f[c] === r[c]) continue;
          if (c === 'url' && r.url && !(r.urls_alternativas || '').includes(r.url)) r.urls_alternativas = [r.url, ...(r.urls_alternativas ? [r.urls_alternativas] : [])].join(' | ');
          mudancas.push(`${c}: ${r[c] || '(vazio)'} → ${f[c]}`);
          r[c] = f[c];
          if (c === 'uf') r.fonte_uf = 'formulário';
          if (c === 'situacao' && f[c] === 'ativo') r.motivo_situacao = '';
        }
      }
      r.atualizado_em = HOJE;
    }
    if (!mudancas.length) { fs.writeFileSync('comentario.md', 'Nada a alterar: os valores do pedido já são os do cadastro.'); fs.writeFileSync('alterado.txt', ''); return; }
    gravarCadastro(cad);
    registrarHistorico({ data: HOJE, issue: process.env.ISSUE_NUMBER || '', tipo, id, autor: process.env.ISSUE_AUTHOR || '', aprovador: process.env.APROVADOR || '', alteracoes: mudancas.join(' | '), justificativa: f.justificativa || '' });
    fs.writeFileSync('alterado.txt', (tipo !== 'remover' && (tipo === 'adicionar' || f.url)) ? id : '');
    fs.writeFileSync('comentario.md', [`✅ Pedido aplicado ao cadastro: **${id}** (${tipo}).`, '', ...mudancas.map(m => `- ${m}`)].join('\n'));
    return;
  }
  console.error('Uso: node scripts/pedido.js validar|aplicar');
  process.exit(2);
}

if (require.main === module) main().catch(e => { fs.writeFileSync('comentario.md', `Erro ao processar o pedido: ${e.message}`); console.error(e); process.exit(1); });
module.exports = { lerFormulario };
