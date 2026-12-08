#!/usr/bin/env node
/*
 * Agrega cadastro + coletas nos arquivos que o dash lê:
 *   dados/atual.json      um registro por repositório do cadastro, com a coleta mais recente
 *   dados/serie.json      indicadores de cada rodada de coleta (série histórica)
 *   dados/sugestoes.json  pendências para a equipe revisar (novo endereço, duplicatas, UF ausente)
 *
 * Uso: node scripts/agregar.js
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { lerCSV, REGIAO } = require('../coletor/coletar.js');

const RAIZ = path.join(__dirname, '..');
const DADOS = path.join(RAIZ, 'dados');
const COLETAS = path.join(DADOS, 'coletas');

const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const normEP = u => String(u || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
const familia = v => { const m = /^(\d+)\./.exec(v || ''); return m ? m[1] + '.x' : (/7\+/.test(v || '') ? '7+ (não exposta)' : (/≤6/.test(v || '') ? '≤6 (não exposta)' : 'não identificada')); };

/** Situação da coleta em seis categorias estáveis (as usadas nos filtros do dash). */
function categoria(o) {
  const st = (o.resumo?.status || '').replace(/^novo endereço → /, '');
  const sw = o.resumo?.software || '';
  if (st.startsWith('ok')) return 'OAI ativo';
  if (/^DSpace/.test(sw) && /OAI não encontrado/.test(st)) {
    const t = (o.tentativas || []).filter(x => x.tipo === 'oai');
    if (t.some(x => typeof x.res === 'number' && x.res >= 500)) return 'DSpace com OAI em erro';
    if (t.some(x => x.res === 401 || x.res === 403)) return 'Bloqueado';
    return 'DSpace sem OAI exposto';
  }
  if (/^bloqueado|^acesso negado|HTTP 468/.test(st)) return 'Bloqueado';
  if (/^fora do ar|^erro HTTP|página padrão/.test(st)) return 'Fora do ar / erro';
  return 'Outro sistema / não é repositório';
}

function main() {
  const cadastro = lerCSV(path.join(RAIZ, 'cadastro', 'repositorios.csv'));
  const rodadas = fs.existsSync(COLETAS) ? fs.readdirSync(COLETAS).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join(COLETAS, d, 'coleta.json'))).sort() : [];
  if (!rodadas.length) { console.error('Nenhuma coleta encontrada em dados/coletas/.'); process.exit(1); }

  // ------------------------------------------------ série histórica
  const serie = [];
  let ultimaPorId = {};
  for (const d of rodadas) {
    const coleta = JSON.parse(fs.readFileSync(path.join(COLETAS, d, 'coleta.json'), 'utf8'));
    const porId = Object.fromEntries(coleta.map(o => [o.id, o]));
    // a mais recente vence; repositório ausente numa rodada mantém o dado anterior
    Object.assign(ultimaPorId, Object.fromEntries(coleta.map(o => [o.id, { ...o, _rodada: d }])));
    const cad = cadastro.filter(c => porId[c.id]);
    const linhas = cad.map(c => ({ c, o: porId[c.id], cat: categoria(porId[c.id]) }));
    const vistos = new Set();
    const unicos = linhas.filter(({ o, cat }) => { if (cat !== 'OAI ativo') return false; const k = normEP(o.oai?.endpoint); if (vistos.has(k)) return false; vistos.add(k); return true; });
    const conta = (arr, f) => arr.reduce((a, x) => { const k = f(x) || '—'; a[k] = (a[k] || 0) + 1; return a; }, {});
    serie.push({
      data: d,
      repositorios_coletados: linhas.length,
      oai_ativo_distintos: unicos.length,
      registros_total: unicos.reduce((s, { o }) => s + (typeof o.resumo?.registros === 'number' ? o.resumo.registros : 0), 0),
      por_categoria: conta(linhas, x => x.cat),
      por_regiao: conta(unicos, x => REGIAO[x.c.uf]),
      por_regiao_total: conta(linhas, x => REGIAO[x.c.uf]),
      por_natureza: conta(unicos, x => x.c.natureza),
      por_familia_versao: conta(unicos.filter(x => /^DSpace/.test(x.o.resumo?.software || '')), x => familia(x.o.resumo?.versao)),
      com_oai_capes: unicos.filter(x => (x.o.oai?.formatos || []).some(f => /capes/i.test(f))).length,
      com_openaire: unicos.filter(x => (x.o.oai?.formatos || []).some(f => /openaire/i.test(f))).length,
      com_entidades: unicos.filter(x => x.o.resumo?.entidades === 'sim').length,
    });
  }

  // coletas avulsas (repositório recém-adicionado ou com URL alterada): atualizam o retrato, não a série
  const AVULSAS = path.join(DADOS, 'avulsas');
  if (fs.existsSync(AVULSAS)) for (const d of fs.readdirSync(AVULSAS).sort()) {
    const f = path.join(AVULSAS, d, 'coleta.json');
    if (!fs.existsSync(f)) continue;
    // pastas avulsas: AAAA-MM-DD_HHMM (uma por verificação); vence a mais recente
    for (const o of JSON.parse(fs.readFileSync(f, 'utf8'))) {
      const ant = ultimaPorId[o.id];
      if (!ant || (ant._ordem || ant._rodada) < d) ultimaPorId[o.id] = { ...o, _rodada: d.slice(0, 10), _ordem: d, _avulsa: true };
    }
  }

  // ------------------------------------------------ retrato atual por repositório
  const grupos = {};
  const atual = cadastro.map(c => {
    const o = ultimaPorId[c.id];
    const cat = o ? categoria(o) : 'Não coletado';
    const r = {
      id: c.id, nome: c.nome, instituicao: c.instituicao, url: c.url, uf: c.uf, regiao: REGIAO[c.uf] || '', esfera: c.esfera, natureza: c.natureza,
      situacao: c.situacao || 'ativo', motivo_situacao: c.motivo_situacao, observacoes: c.observacoes,
      rodada: o?._rodada || '', coleta_avulsa: !!o?._avulsa, categoria: cat, status: o?.resumo?.status || '',
    };
    if (o) Object.assign(r, {
      url_final: o.site?.url_final || '', software: o.resumo?.software || '', versao: o.resumo?.versao || '', familia_versao: familia(o.resumo?.versao), fonte_versao: o.resumo?.fonte_versao || '',
      registros: o.resumo?.registros ?? '', entidades: o.resumo?.entidades || '', tipos_entidade: o.resumo?.tipos_entidade || '',
      oai_endpoint: o.oai?.endpoint || '', oai_nome: o.oai?.nome || '', oai_earliest: o.oai?.earliestDatestamp || '', formatos: o.oai?.formatos || [],
      oai_capes: (o.oai?.formatos || []).some(f => /capes/i.test(f)), openaire: (o.oai?.formatos || []).some(f => /openaire/i.test(f)), mtd2br: (o.oai?.formatos || []).some(f => /mtd/i.test(f)),
      n_colecoes: o.rest?.colecoes ?? o.oai?.n_colecoes ?? '', antibot: o.antibot || o.oai?.antibot || '', tls_problema: o.site?.tls_problema || '',
      endereco_descoberto: o.descoberta?.encontrado && host(o.descoberta.encontrado.url) !== host(c.url) ? o.descoberta.encontrado.url : '',
      wayback_ultima_captura: o.descoberta?.wayback?.data || '',
      versao_manual: o.resumo?.versao_manual || '', comparacao_manual: o.resumo?.comparacao_manual || '',
    });
    if (r.oai_endpoint && r.situacao !== 'fora_do_universo') (grupos[normEP(r.oai_endpoint)] = grupos[normEP(r.oai_endpoint)] || []).push(r.id);
    return r;
  });
  Object.values(grupos).filter(g => g.length > 1).forEach(g => {
    const [principal, ...resto] = [...g].sort();
    resto.forEach(id => { atual.find(r => r.id === id).duplicata_de = principal; });
  });

  // ------------------------------------------------ sugestões para revisão
  const sugestoes = [];
  atual.filter(r => r.situacao !== 'fora_do_universo').forEach(r => {
    if (r.endereco_descoberto) sugestoes.push({ tipo: 'novo_endereco', id: r.id, nome: r.nome, de: r.url, para: r.endereco_descoberto, detalhe: r.status });
    if (r.duplicata_de) sugestoes.push({ tipo: 'duplicata', id: r.id, nome: r.nome, de: r.url, para: r.duplicata_de, detalhe: `mesmo OAI que ${r.duplicata_de}` });
    if (!r.uf) sugestoes.push({ tipo: 'sem_uf', id: r.id, nome: r.nome, de: r.url, detalhe: 'UF não informada' });
  });

  fs.writeFileSync(path.join(DADOS, 'atual.json'), JSON.stringify({ gerado_em: new Date().toISOString(), ultima_rodada: rodadas.at(-1), repositorios: atual }, null, 1));
  fs.writeFileSync(path.join(DADOS, 'serie.json'), JSON.stringify(serie, null, 1));
  fs.writeFileSync(path.join(DADOS, 'sugestoes.json'), JSON.stringify(sugestoes, null, 1));
  const u = serie.at(-1);
  console.log(`Rodadas: ${rodadas.join(', ')} | última: ${u.oai_ativo_distintos} com OAI ativo, ${u.registros_total.toLocaleString('pt-BR')} registros | ${sugestoes.length} sugestões`);
}

if (require.main === module) main();
module.exports = { categoria, familia };
