'use strict';
(async function () {
  const $ = s => document.querySelector(s);
  const fmt = n => typeof n === 'number' ? n.toLocaleString('pt-BR') : (n === '' || n == null ? '—' : n);
  const pct = (a, b) => b ? Math.round(100 * a / b) : 0;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ------------------------------------------------ repositório do GitHub (formulários de pedido)
  let repo = (window.CONFIG && CONFIG.repo) || '';
  if (!repo && /\.github\.io$/.test(location.hostname)) repo = location.hostname.split('.')[0] + '/' + location.pathname.split('/').filter(Boolean)[0];
  const issue = (tpl, campos = {}) => repo ? `https://github.com/${repo}/issues/new?${new URLSearchParams({ template: tpl, ...campos })}` : '#';
  $('#btnAdicionar').href = issue('adicionar.yml');
  if (repo) $('#lnkRepo').href = `https://github.com/${repo}`;

  // ------------------------------------------------ dados
  let atual, serie, sugestoes;
  try {
    [atual, serie, sugestoes] = await Promise.all(['dados/atual.json', 'dados/serie.json', 'dados/sugestoes.json']
      .map(u => fetch(u).then(r => { if (!r.ok) throw new Error(u); return r.json(); })));
  } catch (e) {
    document.body.insertAdjacentHTML('afterbegin', `<p class="erro">Não foi possível carregar os dados (${esc(e.message)}). Abra pelo GitHub Pages ou rode <code>node scripts/servir.js</code>.</p>`);
    return;
  }
  const R = atual.repositorios.map(r => ({ ...r, software_n: r.software || 'não identificado' }));
  const dataUlt = new Date(atual.ultima_rodada + 'T12:00').toLocaleDateString('pt-BR');
  $('#rodada').textContent = `Última coleta: ${dataUlt}.`;
  $('#thData').textContent = `(em ${dataUlt})`;
  $('#dataSituacao').textContent = `coleta de ${dataUlt}`;

  // ------------------------------------------------ vocabulários fixos (a cor segue a categoria, nunca a posição)
  const REGIOES = ['Norte', 'Nordeste', 'Centro-Oeste', 'Sudeste', 'Sul'];
  const CATS = [
    ['OAI ativo', 'var(--s-ok)'], ['DSpace com OAI em erro', 'var(--s-warn)'], ['DSpace sem OAI exposto', 'var(--s-warn)'],
    ['Bloqueado', 'var(--s-serious)'], ['Fora do ar / erro', 'var(--s-crit)'], ['Outro sistema / não é repositório', 'var(--s-neutral)'], ['Não coletado', 'var(--s-neutral)'],
  ];
  const COR_CAT = Object.fromEntries(CATS);
  const FAMILIAS = ['10.x', '9.x', '8.x', '7.x', '7+ (não exposta)', '6.x', '5.x', '4.x', '3.x', '1.x', '≤6 (não exposta)', 'não identificada'];
  const recente = f => /^(7|8|9|1\d)\.x$|7\+/.test(f);
  const SOFT_COR = { 'DSpace': '#005ca9', 'DSpace (TEDE)': '#00aeef', 'Sophia': '#7a4fb5', 'Omeka': '#c98a1b', 'Dataverse': '#1a7f37' };
  const NATS = [...new Set(R.map(r => r.natureza).filter(Boolean))].sort();
  const UF_POS = { RR: [2, 0], AP: [3, 0], AM: [1, 1], PA: [2, 1], MA: [3, 1], CE: [4, 1], RN: [5, 1], AC: [0, 2], RO: [1, 2], TO: [2, 2], PI: [3, 2], PE: [4, 2], PB: [5, 2],
    MT: [1, 3], GO: [2, 3], BA: [3, 3], SE: [4, 3], AL: [5, 3], MS: [1, 4], DF: [2, 4], MG: [3, 4], ES: [4, 4], SP: [2, 5], RJ: [3, 5], PR: [2, 6], SC: [2, 7], RS: [1, 7] };
  const REG_UF = { AC: 'Norte', AP: 'Norte', AM: 'Norte', PA: 'Norte', RO: 'Norte', RR: 'Norte', TO: 'Norte', AL: 'Nordeste', BA: 'Nordeste', CE: 'Nordeste', MA: 'Nordeste', PB: 'Nordeste', PE: 'Nordeste', PI: 'Nordeste', RN: 'Nordeste', SE: 'Nordeste', DF: 'Centro-Oeste', GO: 'Centro-Oeste', MT: 'Centro-Oeste', MS: 'Centro-Oeste', ES: 'Sudeste', MG: 'Sudeste', RJ: 'Sudeste', SP: 'Sudeste', PR: 'Sul', RS: 'Sul', SC: 'Sul' };

  // ------------------------------------------------ estado dos filtros
  const F = { regiao: '', uf: '', natureza: '', categoria: '', familia: '', software: '', q: '', fora: false };
  const DIM = { regiao: r => r.regiao, uf: r => r.uf, natureza: r => r.natureza, categoria: r => r.categoria, familia: r => r.familia_versao, software: r => r.software_n };

  /** Lista filtrada por todos os filtros, menos `exceto` (para o gráfico daquela dimensão continuar mostrando as outras barras). */
  function filtrar(exceto, { comDuplicatas = false } = {}) {
    const q = F.q.toLowerCase();
    return R.filter(r =>
      (F.fora || r.situacao !== 'fora_do_universo') && (comDuplicatas || !r.duplicata_de) &&
      Object.keys(DIM).every(k => [].concat(exceto).includes(k) || !F[k] || DIM[k](r) === F[k]) &&
      (!q || [r.id, r.nome, r.instituicao, r.url, r.url_final].join(' ').toLowerCase().includes(q)));
  }
  const ativos = l => l.filter(r => r.categoria === 'OAI ativo');
  function alternar(k, v) { F[k] = F[k] === v ? '' : v; if (k === 'regiao' && F.uf && REG_UF[F.uf] !== F.regiao && F.regiao) F.uf = ''; sincronizarSelects(); render(); }

  // ------------------------------------------------ tooltip
  const tip = $('#tip');
  document.addEventListener('mousemove', e => {
    const el = e.target.closest('[data-tip]');
    if (!el) { tip.style.display = 'none'; return; }
    tip.innerHTML = el.dataset.tip; tip.style.display = 'block';
    const w = tip.offsetWidth; tip.style.left = Math.min(e.clientX + 14, innerWidth - w - 8) + 'px'; tip.style.top = (e.clientY + 14) + 'px';
  });

  // ------------------------------------------------ componentes de gráfico
  /** Barras horizontais. itens: [{chave, rotulo, partes:[{v, cor, nome}], cor?, extra?}] */
  function barras(alvo, itens, { dim, total, sufixo = '', estatico = false, escalaMax } = {}) {
    const el = $(alvo);
    const max = escalaMax || Math.max(1, ...itens.map(i => i.partes.reduce((s, p) => s + p.v, 0)));
    el.classList.toggle('has-selection', !!(dim && F[dim]));
    el.innerHTML = itens.map(i => {
      const soma = i.partes.reduce((s, p) => s + p.v, 0);
      const t = `<b>${esc(i.rotulo)}</b><br>` + i.partes.map(p => `${p.nome ? esc(p.nome) + ': ' : ''}${fmt(p.v)}${sufixo}`).join('<br>') + (total ? `<br>${pct(soma, total)}% do total` : '');
      return `<div class="bar-row ${estatico || !dim ? 'static' : ''} ${dim && F[dim] === i.chave ? 'selected' : ''}" data-k="${esc(i.chave)}" data-tip="${esc(t)}">
        <div class="bar-label">${i.cor ? `<span class="dot" style="background:${i.cor}"></span>` : ''}<span class="txt">${esc(i.rotulo)}</span></div>
        <div class="bar-track">${i.partes.filter(p => p.v > 0).map(p => `<div class="bar-fill" style="width:${100 * p.v / max}%;background:${p.cor}"></div>`).join('')}</div>
        <div class="bar-val">${i.extra ?? fmt(soma) + sufixo}</div></div>`;
    }).join('') || '<p class="chart-note">Nada no filtro atual.</p>';
    if (dim && !estatico) el.querySelectorAll('.bar-row').forEach(b => b.addEventListener('click', () => alternar(dim, b.dataset.k)));
  }
  const duas = (l, cmp) => { const a = l.filter(r => r.categoria === 'OAI ativo').length; return [{ v: a, cor: 'var(--c-with)', nome: 'com OAI ativo' }, { v: l.length - a, cor: 'var(--c-without)', nome: 'demais' }]; };

  function rosca(alvo, itens, dim) {
    const total = itens.reduce((s, i) => s + i.v, 0);
    const r = 62, C = 2 * Math.PI * r; let acc = 0;
    const segs = itens.map(i => { const len = total ? C * i.v / total : 0; const s = `<circle class="seg" data-k="${esc(i.chave)}" r="${r}" cx="80" cy="80" fill="none" stroke="${i.cor}" stroke-width="26" stroke-dasharray="${Math.max(0, len - 2)} ${C}" stroke-dashoffset="${-acc}" transform="rotate(-90 80 80)" opacity="${F[dim] && F[dim] !== i.chave ? .35 : 1}" data-tip="<b>${esc(i.chave)}</b><br>${fmt(i.v)} (${pct(i.v, total)}%)"></circle>`; acc += len; return s; }).join('');
    $(alvo).innerHTML = `<svg width="160" height="160" viewBox="0 0 160 160">${segs}<text x="80" y="78" text-anchor="middle" font-size="22" font-weight="800" fill="#005ca9">${fmt(total)}</text><text x="80" y="96" text-anchor="middle" font-size="11" fill="#3d6080">com OAI ativo</text></svg>
      <div class="donut-legend">${itens.map(i => `<div class="row ${F[dim] === i.chave ? 'selected' : ''}" data-k="${esc(i.chave)}"><i style="display:inline-block;width:11px;height:11px;border-radius:3px;background:${i.cor}"></i><span>${esc(i.chave)}</span><span class="pct">${fmt(i.v)} · ${pct(i.v, total)}%</span></div>`).join('')}</div>`;
    $(alvo).querySelectorAll('[data-k]').forEach(s => s.addEventListener('click', () => alternar(dim, s.dataset.k)));
  }

  function mapa() {
    const base = filtrar('uf');
    const met = $('#mapaMetrica').value;
    const por = {};
    base.forEach(r => { if (!r.uf) return; const p = por[r.uf] = por[r.uf] || { total: 0, ativos: 0 }; p.total++; if (r.categoria === 'OAI ativo') p.ativos++; });
    const val = uf => { const p = por[uf]; if (!p) return 0; return met === 'pct' ? pct(p.ativos, p.total) : p[met]; };
    const max = met === 'pct' ? 100 : Math.max(1, ...Object.keys(UF_POS).map(val));
    const cor = t => { const a = [230, 244, 252], b = [0, 92, 169]; return `rgb(${a.map((x, i) => Math.round(x + (b[i] - x) * t)).join(',')})`; };
    const grid = Array.from({ length: 8 * 7 }, () => '<div></div>');
    for (const [uf, [c, l]] of Object.entries(UF_POS)) {
      const p = por[uf]; const v = val(uf); const t = v / max;
      grid[l * 7 + c] = p
        ? `<div class="tile ${F.uf === uf ? 'selected' : ''}" data-k="${uf}" style="background:${cor(t)};color:${t > .5 ? '#fff' : '#0d2137'}" data-tip="<b>${uf}</b> · ${REG_UF[uf]}<br>${p.ativos} com OAI ativo de ${p.total} endereços (${pct(p.ativos, p.total)}%)">${uf}<small>${met === 'pct' ? v + '%' : v}</small></div>`
        : `<div class="tile vazio" data-tip="<b>${uf}</b><br>nenhum no filtro">${uf}</div>`;
    }
    $('#gMapa').innerHTML = grid.join('');
    $('#gMapa').classList.toggle('has-selection', !!F.uf);
    $('#gMapa').querySelectorAll('.tile[data-k]').forEach(t => t.addEventListener('click', () => { const uf = t.dataset.k; if (F.uf !== uf && F.regiao && REG_UF[uf] !== F.regiao) F.regiao = ''; alternar('uf', uf); }));
    $('#mapaEscala').innerHTML = `<span>0</span><span class="bar"></span><span>${met === 'pct' ? '100%' : max}</span>`;
  }

  function serieHist() {
    if (serie.length < 2) {
      const s = serie[0];
      $('#gSerie').innerHTML = `<p class="vazio-serie">Há uma coleta até agora (${new Date(s.data + 'T12:00').toLocaleDateString('pt-BR')}: ${s.oai_ativo_distintos} repositórios com OAI ativo, ${fmt(s.registros_total)} registros). A evolução aparece aqui a partir da segunda coleta mensal.</p>`;
      return;
    }
    const max = Math.max(...serie.map(s => s.repositorios_coletados));
    $('#gSerie').innerHTML = `<div class="legend"><span><i style="background:var(--c-with)"></i>com OAI ativo</span><span><i style="background:var(--c-without)"></i>demais endereços</span></div>
      <div class="timeline">${serie.map(s => { const a = s.oai_ativo_distintos, d = s.repositorios_coletados - a; const dt = new Date(s.data + 'T12:00').toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' });
        return `<div class="tl-col" data-tip="<b>${esc(dt)}</b><br>${a} com OAI ativo<br>${fmt(s.registros_total)} registros<br>${s.com_oai_capes} com oai_capes"><div class="tl-total">${a}</div><div class="tl-stack"><div style="height:${100 * d / max}%;background:var(--c-without)"></div><div style="height:${100 * a / max}%;background:var(--c-with)"></div></div><div class="tl-lbl">${esc(dt)}</div></div>`; }).join('')}</div>`;
  }

  // ------------------------------------------------ indicadores
  function kpis() {
    const l = filtrar(), a = ativos(l);
    const reg = a.reduce((s, r) => s + (typeof r.registros === 'number' ? r.registros : 0), 0);
    const ds = a.filter(r => /^DSpace/.test(r.software));
    const novos = ds.filter(r => recente(r.familia_versao)).length;
    const capes = a.filter(r => r.oai_capes).length;
    $('#kpis').innerHTML = [
      [l.length, 'repositórios no filtro', `${R.filter(r => r.situacao === 'fora_do_universo').length} fora do universo no cadastro`],
      [a.length, 'com OAI ativo', `${pct(a.length, l.length)}% dos repositórios no filtro`],
      [reg, 'registros', 'soma dos que informam o total'],
      [ds.length ? pct(novos, ds.length) + '%' : '—', 'em DSpace 7 ou mais recente', `${novos} de ${ds.length} com OAI ativo em DSpace`],
      [capes, 'expõem oai_capes', `${pct(capes, a.length)}% dos com OAI ativo`],
    ].map(([n, l1, l2]) => `<div class="stat"><div class="num">${fmt(n)}</div><div class="lbl">${l1}</div><div class="sub">${l2}</div></div>`).join('');
  }

  // ------------------------------------------------ tabela
  let ordem = { k: 'id', dir: 1 };
  let listaTabela = [];
  function tabela() {
    listaTabela = filtrar(null, { comDuplicatas: true }).sort((a, b) => { const x = a[ordem.k] ?? '', y = b[ordem.k] ?? ''; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'pt-BR', { numeric: true })) * ordem.dir; });
    $('#contagem').textContent = listaTabela.length;
    $('#contagemNota').textContent = listaTabela.some(r => r.duplicata_de) ? ' endereços (inclui duplicatas)' : ' no filtro';
    const FMT_CHAVE = [['oai_capes', 'oai_capes'], ['openaire', 'OpenAIRE'], ['mtd2br', 'mtd2-br']];
    $('#tabela tbody').innerHTML = listaTabela.map(r => `
      <tr class="${r.situacao === 'fora_do_universo' ? 'fora' : ''}">
        <td class="mono">${esc(r.id)}</td>
        <td class="titulo"><a href="${esc(r.url_final || r.url)}" target="_blank" rel="noopener">${esc(r.nome)}</a><div class="inst">${esc(r.instituicao)}${r.duplicata_de ? ` · <em>mesmo OAI que ${esc(r.duplicata_de)}</em>` : ''}${r.situacao === 'fora_do_universo' ? ` · <em>fora do universo: ${esc(r.motivo_situacao)}</em>` : ''}</div></td>
        <td>${esc(r.uf)}</td>
        <td>${esc(r.natureza)}</td>
        <td><span class="status" data-tip="${esc(r.status)}<br><small>coleta de ${r.rodada ? new Date(r.rodada + 'T12:00').toLocaleDateString('pt-BR') : '—'}${r.coleta_avulsa ? ' (verificação avulsa)' : ''}</small>"><i style="background:${COR_CAT[r.categoria] || 'var(--s-neutral)'}"></i>${esc(r.categoria)}</span>${r.rodada && r.rodada !== atual.ultima_rodada ? `<div class="inst">em ${new Date(r.rodada + 'T12:00').toLocaleDateString('pt-BR')}</div>` : ''}</td>
        <td>${esc([r.software, r.versao].filter(Boolean).join(' ') || '—')}</td>
        <td class="num">${fmt(r.registros)}</td>
        <td>${FMT_CHAVE.filter(([k]) => r[k]).map(([, n]) => `<span class="chip">${n}</span>`).join('')}${r.entidades === 'sim' ? '<span class="chip">entidades</span>' : ''}</td>
        <td class="acoes">${repo ? `<a href="https://github.com/${repo}/actions/workflows/verificar.yml" target="_blank" rel="noopener" data-tip="Abre a Action &quot;Verificar repositórios&quot;: clique em Run workflow e informe ${esc(r.id)}">verificar agora</a>` : ''}<a href="${issue('editar.yml', { id: r.id, title: `[Editar] ${r.id} ${r.nome}` })}" target="_blank" rel="noopener">editar</a>${r.situacao !== 'fora_do_universo' ? `<a href="${issue('remover.yml', { id: r.id, title: `[Remover] ${r.id} ${r.nome}` })}" target="_blank" rel="noopener">remover</a>` : ''}</td>
      </tr>`).join('') || '<tr><td colspan="9" class="inst" style="text-align:center;padding:30px">Nenhum repositório no filtro.</td></tr>';
  }
  document.querySelectorAll('th[data-k]').forEach(th => th.addEventListener('click', () => { ordem = { k: th.dataset.k, dir: ordem.k === th.dataset.k ? -ordem.dir : 1 }; tabela(); }));
  $('#btnExportar').addEventListener('click', () => {
    if (!window.XLSX) { alert('Biblioteca de exportação indisponível (sem internet?).'); return; }
    const linhas = listaTabela.map(r => ({
      ID: r.id, Repositório: r.nome, Instituição: r.instituicao, URL: r.url, 'URL atual': r.url_final, UF: r.uf, Região: r.regiao, Esfera: r.esfera, Natureza: r.natureza,
      Situação: r.categoria, Detalhe: r.status, Software: r.software, Versão: r.versao, Registros: r.registros, 'Endpoint OAI': r.oai_endpoint,
      oai_capes: r.oai_capes ? 'sim' : '', OpenAIRE: r.openaire ? 'sim' : '', 'mtd2-br': r.mtd2br ? 'sim' : '', Entidades: r.entidades, 'Duplicata de': r.duplicata_de || '', 'Coleta': r.rodada,
    }));
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(linhas), 'Repositórios');
    XLSX.writeFile(wb, `repositorios_${atual.ultima_rodada}.xlsx`);
  });

  // ------------------------------------------------ pendências
  const TXT = { novo_endereco: 'Novo endereço', duplicata: 'Possível duplicata', sem_uf: 'Sem UF' };
  $('#nPend').textContent = sugestoes.length;
  $('#pendencias').innerHTML = sugestoes.map(s => {
    let a = '';
    if (s.tipo === 'novo_endereco') a = `<a href="${issue('editar.yml', { id: s.id, url: s.para, title: `[Editar] ${s.id} novo endereço`, justificativa: `Novo endereço encontrado pela coleta (${s.detalhe}).` })}" target="_blank" rel="noopener">aceitar novo endereço</a>`;
    if (s.tipo === 'duplicata') a = `<a href="${issue('remover.yml', { id: s.id, observacoes: `Duplicata de ${s.para}`, title: `[Remover] ${s.id} duplicata de ${s.para}` })}" target="_blank" rel="noopener">remover duplicata</a>`;
    if (s.tipo === 'sem_uf') a = `<a href="${issue('editar.yml', { id: s.id, title: `[Editar] ${s.id} UF` })}" target="_blank" rel="noopener">informar UF</a>`;
    return `<li><span class="tag">${TXT[s.tipo]}</span><span class="mono">${esc(s.id)}</span> ${esc(s.nome)}<div class="inst">${esc(s.de)}${s.para ? ' → ' + esc(s.para) : ''}</div><div class="acoes">${a}</div></li>`;
  }).join('');

  // ------------------------------------------------ selects
  const opcoes = (sel, vals) => { const el = $(sel); vals.forEach(v => el.insertAdjacentHTML('beforeend', `<option>${esc(v)}</option>`)); };
  opcoes('#fRegiao', REGIOES);
  opcoes('#fNatureza', NATS);
  opcoes('#fCategoria', CATS.map(c => c[0]).filter(c => R.some(r => r.categoria === c)));
  opcoes('#fFamilia', FAMILIAS.filter(f => R.some(r => r.familia_versao === f && /^DSpace/.test(r.software))));
  function refazerUF() { const el = $('#fUF'); el.innerHTML = '<option value="">Todas</option>'; opcoes('#fUF', [...new Set(R.filter(r => !F.regiao || r.regiao === F.regiao).map(r => r.uf).filter(Boolean))].sort()); el.value = F.uf; }
  function sincronizarSelects() { refazerUF(); $('#fRegiao').value = F.regiao; $('#fNatureza').value = F.natureza; $('#fCategoria').value = F.categoria; $('#fFamilia').value = F.familia; }
  [['#fRegiao', 'regiao'], ['#fUF', 'uf'], ['#fNatureza', 'natureza'], ['#fCategoria', 'categoria'], ['#fFamilia', 'familia']].forEach(([s, k]) =>
    $(s).addEventListener('change', e => { F[k] = e.target.value; if (k === 'regiao' && F.uf && F.regiao && REG_UF[F.uf] !== F.regiao) F.uf = ''; sincronizarSelects(); render(); }));
  $('#fBusca').addEventListener('input', e => { F.q = e.target.value; render(); });
  $('#fFora').addEventListener('change', e => { F.fora = e.target.checked; render(); });
  $('#mapaMetrica').addEventListener('change', mapa);
  $('#btnLimpar').addEventListener('click', () => { Object.assign(F, { regiao: '', uf: '', natureza: '', categoria: '', familia: '', software: '', q: '' }); $('#fBusca').value = ''; sincronizarSelects(); render(); });

  // ------------------------------------------------ render
  function render() {
    kpis();
    // situação
    const lc = filtrar('categoria');
    barras('#gCategoria', CATS.map(([c, cor]) => ({ chave: c, rotulo: c, cor, partes: [{ v: lc.filter(r => r.categoria === c).length, cor }] })).filter(i => i.partes[0].v), { dim: 'categoria', total: lc.length });
    // região
    const lr = filtrar(['regiao', 'uf']);   // a UF fica dentro da região: o gráfico de região ignora as duas
    barras('#gRegiao', REGIOES.map(g => { const l = lr.filter(r => r.regiao === g); return { chave: g, rotulo: g, partes: duas(l), extra: `${duas(l)[0].v} <small>de ${l.length}</small>` }; }), { dim: 'regiao' });
    // natureza
    const ln = filtrar('natureza');
    barras('#gNatureza', NATS.map(n => { const l = ln.filter(r => r.natureza === n); return { chave: n, rotulo: n, partes: duas(l), extra: `${duas(l)[0].v} <small>de ${l.length}</small>` }; }).filter(i => i.partes[0].v + i.partes[1].v), { dim: 'natureza' });
    // versões
    const lf = ativos(filtrar('familia')).filter(r => /^DSpace/.test(r.software));
    barras('#gFamilia', FAMILIAS.map(f => { const v = lf.filter(r => r.familia_versao === f).length; const cor = recente(f) ? 'var(--c-with)' : 'var(--c-old)'; return { chave: f, rotulo: f, partes: [{ v, cor }] }; }).filter(i => i.partes[0].v), { dim: 'familia', total: lf.length });
    // software
    const ls = ativos(filtrar('software'));
    const cont = {}; ls.forEach(r => { cont[r.software_n] = (cont[r.software_n] || 0) + 1; });
    rosca('#gSoftware', Object.entries(cont).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ chave: k, v, cor: SOFT_COR[k] || '#8395a7' })), 'software');
    // interoperabilidade
    const la = ativos(filtrar());
    barras('#gInterop', [['oai_capes', r => r.oai_capes], ['mtd2-br (BDTD)', r => r.mtd2br], ['OpenAIRE', r => r.openaire], ['Entidades do DSpace', r => r.entidades === 'sim']]
      .map(([n, f]) => { const v = la.filter(f).length; return { chave: n, rotulo: n, partes: [{ v: pct(v, la.length), cor: 'var(--c-with)', nome: `${v} de ${la.length}` }], extra: `${pct(v, la.length)}% <small>(${v})</small>` }; }), { estatico: true, sufixo: '%', escalaMax: 100 });
    // manual
    const lm = filtrar();
    const MAN = [['confere', 'Confere', 'var(--s-ok)'], ['diverge', 'Diverge (atualizou ou divergente)', 'var(--s-warn)'], ['não detectada', 'Versão não detectada', 'var(--s-neutral)'], ['manual sem versão', 'Planilha sem versão', 'var(--c-without)'], ['sem manual', 'Fora da planilha', 'var(--c-without)']];
    barras('#gManual', MAN.map(([k, n, cor]) => ({ chave: k, rotulo: n, cor, partes: [{ v: lm.filter(r => r.comparacao_manual === k).length, cor }] })).filter(i => i.partes[0].v), { estatico: true, total: lm.length });
    mapa();
    tabela();
  }
  sincronizarSelects();
  render();
  serieHist();
})();
