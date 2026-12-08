'use strict';
(async function () {
  const $ = s => document.querySelector(s);
  const fmt = n => typeof n === 'number' ? n.toLocaleString('pt-BR') : (n || '—');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // repositório do GitHub (para os formulários de pedido)
  let repo = (window.CONFIG && CONFIG.repo) || '';
  if (!repo && /\.github\.io$/.test(location.hostname)) repo = location.hostname.split('.')[0] + '/' + location.pathname.split('/').filter(Boolean)[0];
  const issue = (tpl, campos = {}) => {
    if (!repo) return '#';
    const q = new URLSearchParams({ template: tpl, ...campos });
    return `https://github.com/${repo}/issues/new?${q}`;
  };
  $('#btnAdicionar').href = issue('adicionar.yml');
  if (repo) $('#lnkRepo').href = `https://github.com/${repo}`; else $('#lnkRepo').removeAttribute('href');
  if (!repo) $('#btnAdicionar').title = 'Configure o repositório em config.js';

  let atual, serie, sugestoes;
  try {
    [atual, serie, sugestoes] = await Promise.all(['dados/atual.json', 'dados/serie.json', 'dados/sugestoes.json'].map(u => fetch(u).then(r => { if (!r.ok) throw new Error(u); return r.json(); })));
  } catch (e) {
    document.querySelector('main, body').insertAdjacentHTML('afterbegin', `<p class="erro">Não foi possível carregar os dados (${esc(e.message)}). Abra pelo GitHub Pages ou rode <code>node scripts/servir.js</code>.</p>`);
    return;
  }
  const R = atual.repositorios;
  const ult = serie.at(-1);
  $('#rodada').textContent = `Última coleta: ${new Date(atual.ultima_rodada + 'T12:00').toLocaleDateString('pt-BR')}.`;

  // ------------------------------------------------ indicadores
  const g7 = Object.entries(ult.por_familia_versao).filter(([k]) => /^(7|8|9|1\d)\.|7\+/.test(k)).reduce((s, [, v]) => s + v, 0);
  const totalDS = Object.values(ult.por_familia_versao).reduce((s, v) => s + v, 0);
  $('#kpis').innerHTML = [
    ['Endereços no cadastro', R.filter(r => r.situacao !== 'fora_do_universo').length, `${R.filter(r => r.situacao === 'fora_do_universo').length} fora do universo`],
    ['Repositórios com OAI ativo', ult.oai_ativo_distintos, 'sem contar duplicatas'],
    ['Registros', ult.registros_total, 'soma dos que informam o total'],
    ['DSpace 7 ou mais recente', totalDS ? Math.round(100 * g7 / totalDS) + '%' : '—', `${g7} de ${totalDS} com OAI ativo`],
    ['Expõem oai_capes', ult.com_oai_capes, `OpenAIRE: ${ult.com_openaire} · entidades: ${ult.com_entidades}`],
  ].map(([t, v, s]) => `<div class="kpi"><span class="t">${t}</span><strong>${fmt(v)}</strong><span class="s">${s}</span></div>`).join('');

  // ------------------------------------------------ filtros
  const opcoes = (sel, vals) => vals.forEach(v => sel.insertAdjacentHTML('beforeend', `<option>${esc(v)}</option>`));
  const ORDEM_REG = ['Norte', 'Nordeste', 'Centro-Oeste', 'Sudeste', 'Sul'];
  opcoes($('#fRegiao'), ORDEM_REG);
  const ufs = () => [...new Set(R.filter(r => !$('#fRegiao').value || r.regiao === $('#fRegiao').value).map(r => r.uf).filter(Boolean))].sort();
  const refazerUF = () => { const v = $('#fUF').value; $('#fUF').innerHTML = '<option value="">Todas</option>'; opcoes($('#fUF'), ufs()); if (ufs().includes(v)) $('#fUF').value = v; };
  refazerUF();
  opcoes($('#fNatureza'), [...new Set(R.map(r => r.natureza).filter(Boolean))].sort());
  opcoes($('#fCategoria'), ['OAI ativo', 'DSpace com OAI em erro', 'DSpace sem OAI exposto', 'Bloqueado', 'Fora do ar / erro', 'Outro sistema / não é repositório', 'Não coletado'].filter(c => R.some(r => r.categoria === c)));

  let ordem = { k: 'id', dir: 1 };
  const CLS = { 'OAI ativo': 'ok', 'Bloqueado': 'alerta', 'DSpace com OAI em erro': 'alerta', 'DSpace sem OAI exposto': 'alerta', 'Fora do ar / erro': 'erro' };

  function render() {
    const f = { reg: $('#fRegiao').value, uf: $('#fUF').value, nat: $('#fNatureza').value, cat: $('#fCategoria').value, q: $('#fBusca').value.toLowerCase(), fora: $('#fFora').checked };
    const lst = R.filter(r =>
      (f.fora || r.situacao !== 'fora_do_universo') && (!f.reg || r.regiao === f.reg) && (!f.uf || r.uf === f.uf) &&
      (!f.nat || r.natureza === f.nat) && (!f.cat || r.categoria === f.cat) &&
      (!f.q || [r.id, r.nome, r.instituicao, r.url].join(' ').toLowerCase().includes(f.q)))
      .sort((a, b) => { const x = a[ordem.k] ?? '', y = b[ordem.k] ?? ''; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'pt-BR', { numeric: true })) * ordem.dir; });
    $('#contagem').textContent = `${lst.length} repositório${lst.length === 1 ? '' : 's'}`;
    $('#tabela tbody').innerHTML = lst.map(r => `
      <tr class="${r.situacao === 'fora_do_universo' ? 'fora' : ''}">
        <td class="mono">${esc(r.id)}</td>
        <td><a href="${esc(r.url_final || r.url)}" target="_blank" rel="noopener">${esc(r.nome)}</a><div class="inst">${esc(r.instituicao)}${r.duplicata_de ? ` · <em>mesmo OAI que ${esc(r.duplicata_de)}</em>` : ''}${r.situacao === 'fora_do_universo' ? ` · <em>fora do universo: ${esc(r.motivo_situacao)}</em>` : ''}</div></td>
        <td>${esc(r.uf)}</td>
        <td>${esc(r.natureza)}</td>
        <td><span class="tag ${CLS[r.categoria] || ''}" title="${esc(r.status)}">${esc(r.categoria)}</span></td>
        <td>${esc([r.software, r.versao].filter(Boolean).join(' ') || '—')}</td>
        <td class="num">${fmt(r.registros)}</td>
        <td class="acoes">
          <a href="${issue('editar.yml', { id: r.id, title: `[Editar] ${r.id} ${r.nome}` })}" target="_blank" rel="noopener">editar</a>
          ${r.situacao !== 'fora_do_universo' ? `<a href="${issue('remover.yml', { id: r.id, title: `[Remover] ${r.id} ${r.nome}` })}" target="_blank" rel="noopener">remover</a>` : ''}
        </td>
      </tr>`).join('');
  }
  ['#fUF', '#fNatureza', '#fCategoria', '#fFora'].forEach(s => $(s).addEventListener('change', render));
  $('#fRegiao').addEventListener('change', () => { refazerUF(); render(); });
  $('#fBusca').addEventListener('input', render);
  document.querySelectorAll('th[data-k]').forEach(th => th.addEventListener('click', () => { ordem = { k: th.dataset.k, dir: ordem.k === th.dataset.k ? -ordem.dir : 1 }; render(); }));
  render();

  // ------------------------------------------------ pendências
  const TXT = { novo_endereco: 'Novo endereço encontrado', duplicata: 'Possível duplicata', sem_uf: 'Sem UF' };
  $('#nPend').textContent = sugestoes.length;
  $('#pendencias').innerHTML = sugestoes.map(s => {
    let acao = '';
    if (s.tipo === 'novo_endereco') acao = `<a href="${issue('editar.yml', { id: s.id, url: s.para, title: `[Editar] ${s.id} novo endereço`, justificativa: `Novo endereço encontrado pela coleta (${s.detalhe}).` })}" target="_blank" rel="noopener">aceitar novo endereço</a>`;
    if (s.tipo === 'duplicata') acao = `<a href="${issue('remover.yml', { id: s.id, observacoes: `Duplicata de ${s.para}`, title: `[Remover] ${s.id} duplicata de ${s.para}` })}" target="_blank" rel="noopener">remover duplicata</a>`;
    if (s.tipo === 'sem_uf') acao = `<a href="${issue('editar.yml', { id: s.id, title: `[Editar] ${s.id} UF` })}" target="_blank" rel="noopener">informar UF</a>`;
    return `<li><span class="tag">${TXT[s.tipo]}</span> <span class="mono">${esc(s.id)}</span> ${esc(s.nome)}
      <div class="inst">${esc(s.de)}${s.para ? ` → ${esc(s.para)}` : ''}</div><div class="acoes">${acao}</div></li>`;
  }).join('');
})();
