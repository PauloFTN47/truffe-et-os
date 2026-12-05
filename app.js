(() => {
  'use strict';

  // ---------- Constantes ----------
  const CATS = [
    { id: 'Fruits & légumes', e: '🥕' },
    { id: 'Frais', e: '🧀' },
    { id: 'Épicerie', e: '🥫' },
    { id: 'Surgelés', e: '🧊' },
    { id: 'Boissons', e: '🥤' },
    { id: 'Entretien', e: '🧽' },
    { id: 'Hygiène', e: '🧴' },
    { id: 'Divers', e: '📦' }
  ];
  const CAT_IDS = CATS.map(c => c.id);
  const ETATS = { stock: 'En stock', bientot: 'Bientôt fini', fini: 'Fini' };
  const SEG = { stock: 'Stock', bientot: 'Bientôt', fini: 'Fini' };
  const LS = { k: 'to_k', snap: 'to_snap', queue: 'to_queue', me: 'to_me', view: 'to_view' };
  const POLL_MS = 20000;

  const $ = s => document.querySelector(s);
  const norm = s => (s || '').toString().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/œ/g, 'oe').toLowerCase().trim().replace(/\s+/g, ' ');
  const esc = s => (s ?? '').toString().replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cap = s => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const byName = (a, b) => a.nom.localeCompare(b.nom, 'fr', { sensitivity: 'base' });
  const catOf = p => CAT_IDS.includes(p.categorie) ? p.categorie : 'Divers';
  const emojiOf = id => (CATS.find(c => c.id === id) || CATS[CATS.length - 1]).e;

  function lsGet(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* stockage plein ou bloqué */ } }

  // Catalogue aplati : [{nom, cat, n}]
  const CATALOGUE = [];
  Object.entries(window.CATALOGUE || {}).forEach(([cat, list]) =>
    list.forEach(nom => CATALOGUE.push({ nom, cat, n: norm(nom) })));

  // ---------- État ----------
  const params = new URLSearchParams(location.search);
  const urlKey = params.get('k');
  if (urlKey) lsSet(LS.k, urlKey);
  const token = urlKey || lsGet(LS.k, null);

  let server = lsGet(LS.snap, { products: [], user: null });
  let queue = lsGet(LS.queue, []);
  let me = lsGet(LS.me, null) || server.user || '';
  let products = [];
  let view = lsGet(LS.view, 'courses');
  let stockFilter = 'all';
  let syncing = false, online = true, everSynced = false, syncTimer = null;

  // ---------- Modèle ----------
  function applyOp(list, op) {
    const i = list.findIndex(p => p.id === op.id);
    if (op.op === 'delete') { if (i >= 0) list.splice(i, 1); return; }
    if (op.op !== 'upsert') return;
    if (i >= 0) Object.assign(list[i], op.f, { majPar: me });
    else list.push(Object.assign({
      id: op.id, nom: '', categorie: 'Divers', etat: 'fini', enListe: false, panier: false,
      note: '', ajoutePar: me, listePar: '', majPar: me
    }, op.f));
  }

  function derive() {
    products = (server.products || []).map(p => ({ ...p }));
    queue.forEach(op => applyOp(products, op));
  }

  function commit(ops) {
    ops.forEach(o => { o.qid = uid(); o.ts = Date.now(); });
    queue.push(...ops);
    lsSet(LS.queue, queue);
    ops.forEach(op => applyOp(products, op));
    render();
    scheduleSync(400);
  }

  const findByName = name => products.find(p => norm(p.nom) === norm(name));

  // ---------- Synchronisation ----------
  function scheduleSync(ms) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, ms);
  }

  async function sync() {
    if (syncing || !token || !window.API_URL) return;
    syncing = true; setStatus();
    const sending = queue.slice();
    let retry = 0;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 25000);
      const r = await fetch(window.API_URL, {
        method: 'POST',
        body: JSON.stringify({ k: token, ops: sending.map(({ qid, ...o }) => o) }),
        signal: ctrl.signal
      });
      clearTimeout(t);
      const data = await r.json();
      if (!data.ok) {
        if (data.error === 'unauthorized') { showLogin('Ce lien n\'est pas reconnu. Ouvre l\'appli avec ton lien personnel.'); return; }
        throw new Error(data.error || 'erreur serveur');
      }
      const sent = new Set(sending.map(o => o.qid));
      queue = queue.filter(o => !sent.has(o.qid));
      lsSet(LS.queue, queue);
      server = { products: data.products || [], user: data.user };
      lsSet(LS.snap, server);
      if (data.user && data.user !== me) { me = data.user; lsSet(LS.me, me); }
      online = true; everSynced = true;
      derive();
      render();
      if (queue.length) retry = 300;
    } catch (e) {
      online = false;
      if (queue.length) retry = 10000;
    } finally {
      syncing = false;
      setStatus();
      if (retry) scheduleSync(retry);
    }
  }

  function setStatus() {
    const dot = $('#sync'), label = $('#sync-label');
    let cls, txt, short = '';
    if (syncing && !everSynced) { cls = 'busy'; txt = 'Chargement…'; }
    else if (syncing) { cls = 'busy'; txt = 'Synchronisation…'; }
    else if (!online) { cls = 'off'; txt = queue.length ? `Hors ligne · ${queue.length} modif. en attente` : 'Hors ligne'; short = 'Hors ligne'; }
    else if (queue.length) { cls = 'wait'; txt = `${queue.length} modif. en attente`; }
    else { cls = 'ok'; txt = 'À jour'; }
    dot.className = 'sync ' + cls;
    $('#who').title = txt;
    $('#who').dataset.status = txt;
    label.textContent = short;
    $('#me').textContent = me || '';
  }

  // ---------- Rendu ----------
  function render() {
    renderCourses();
    renderStock();
    setStatus();
  }

  function groupByCat(items) {
    const out = [];
    CATS.forEach((c, i) => {
      const g = items.filter(p => catOf(p) === c.id).sort(byName);
      if (g.length) out.push([Object.assign({ i }, c), g]);
    });
    return out;
  }
  const catHead = (c, n) => `<h4 class="cat c${c.i}"><span>${c.e} ${esc(c.id)}</span><small>${n}</small></h4>`;
  const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
  let pop = { id: null, t: 0 };

  const CHECK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';

  function rowCourse(p) {
    const meta = [
      p.note,
      p.etat === 'bientot' ? 'bientôt fini' : '',
      p.listePar && p.listePar !== me ? 'ajouté par ' + p.listePar : ''
    ].filter(Boolean).join(' · ');
    const isPop = pop.id === p.id && Date.now() - pop.t < 700;
    return `<div class="item c${p.panier ? ' checked' : ''}${isPop ? ' pop' : ''}" data-id="${esc(p.id)}">
      <button type="button" class="check" data-act="toggle" aria-label="${p.panier ? 'Décocher' : 'Cocher'} ${esc(p.nom)}">${CHECK_SVG}</button>
      <button type="button" class="txt" data-act="toggle"><span class="nm">${esc(p.nom)}</span>${meta ? `<span class="meta">${esc(meta)}</span>` : ''}</button>
      <button type="button" class="more" data-act="edit" aria-label="Modifier ${esc(p.nom)}">⋯</button>
    </div>`;
  }

  function renderCourses() {
    const items = products.filter(p => p.enListe);
    const todo = items.filter(p => !p.panier);
    const done = items.filter(p => p.panier).sort(byName);
    let h = '';
    if (!items.length) {
      h = `<div class="empty"><div class="empty-ico">🛒</div><p><b>Liste vide.</b></p>
        <p>Ajoute un article ci-dessus, ou passe un produit en <i>Bientôt</i> ou <i>Fini</i> dans l'onglet Stock : il arrive ici tout seul.</p></div>`;
    } else {
      groupByCat(todo).forEach(([c, g]) => {
        h += `${catHead(c, g.length)}<div class="group">${g.map(rowCourse).join('')}</div>`;
      });
      if (done.length) {
        h += `<h4 class="cat done"><span>🧺 Dans le panier</span><small>${done.length}</small></h4><div class="group">${done.map(rowCourse).join('')}</div>`;
      }
    }
    $('#list-courses').innerHTML = h;
    $('#sub-courses').textContent = !items.length ? 'Rien à acheter 🍣'
      : !todo.length ? 'Tout est dans le panier 🎉'
      : plural(todo.length, 'article') + ' à acheter' + (done.length ? ` · ${done.length} dans le panier` : '');
    const fb = $('#finish-bar');
    fb.hidden = !done.length;
    if (!done.length) disarmFinish();
    else if (!finishArmed) $('#btn-finish').innerHTML = `Courses terminées · <span>${done.length} article${done.length > 1 ? 's' : ''} en stock</span>`;
    const b = $('#badge-courses');
    b.hidden = !todo.length; b.textContent = todo.length;
  }

  function rowStock(p) {
    const seg = ['stock', 'bientot', 'fini'].map(e =>
      `<button type="button" data-act="etat" data-e="${e}" class="${p.etat === e ? 'on ' + e : ''}" aria-pressed="${p.etat === e}">${SEG[e]}</button>`).join('');
    const meta = p.enListe ? (p.panier ? '🛒 dans le panier' : '🛒 sur la liste') : '';
    return `<div class="item s" data-id="${esc(p.id)}">
      <button type="button" class="txt" data-act="edit"><span class="nm">${esc(p.nom)}</span>${meta ? `<span class="meta">${meta}</span>` : ''}</button>
      <div class="seg" role="group" aria-label="État de ${esc(p.nom)}">${seg}</div>
    </div>`;
  }

  function renderStock() {
    const q = norm($('#add-stock').value);
    const counts = { all: products.length, stock: 0, bientot: 0, fini: 0 };
    products.forEach(p => { if (counts[p.etat] != null) counts[p.etat]++; });
    document.querySelectorAll('#filters button').forEach(b => {
      b.classList.toggle('on', b.dataset.f === stockFilter);
      b.querySelector('span').textContent = counts[b.dataset.f] || '';
    });
    let items = products.filter(p => stockFilter === 'all' || p.etat === stockFilter);
    if (q) items = items.filter(p => norm(p.nom).includes(q));
    let h = '';
    if (!products.length) {
      h = `<div class="empty"><div class="empty-ico">🏠</div><p><b>Aucun produit pour l'instant.</b></p>
        <p>Ajoute ce que vous avez à la maison avec le champ ci-dessus. Ensuite, un appui sur <i>Bientôt</i> ou <i>Fini</i> l'envoie sur la liste de courses.</p></div>`;
    } else if (!items.length) {
      h = `<div class="empty small"><p>${q ? `Aucun produit ne correspond à « ${esc($('#add-stock').value.trim())} ». Appuie sur + pour l'ajouter.` : 'Aucun produit dans cet état.'}</p></div>`;
    } else {
      groupByCat(items).forEach(([c, g]) => {
        h += `${catHead(c, g.length)}<div class="group">${g.map(rowStock).join('')}</div>`;
      });
    }
    $('#list-stock').innerHTML = h;
    $('#sub-stock').textContent = !products.length ? 'Ajoute ce que vous avez à la maison'
      : [plural(counts.all, 'produit'), counts.bientot ? `${counts.bientot} bientôt fini${counts.bientot > 1 ? 's' : ''}` : '',
         counts.fini ? `${counts.fini} fini${counts.fini > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ');
    const low = counts.bientot + counts.fini;
    const b = $('#badge-stock');
    b.hidden = true; b.textContent = low; // réservé (pas affiché pour l'instant)
  }

  function showView(v) {
    view = v; lsSet(LS.view, v);
    $('#view-courses').hidden = v !== 'courses';
    $('#view-stock').hidden = v !== 'stock';
    document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
    window.scrollTo(0, 0);
  }

  // ---------- Toast ----------
  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
  }

  // ---------- Ajout + suggestions ----------
  function catOptions(sel) {
    return CATS.map(c => `<option value="${esc(c.id)}"${c.id === sel ? ' selected' : ''}>${c.e} ${esc(c.id)}</option>`).join('');
  }

  function guessCat(name) {
    const n = norm(name);
    if (!n) return 'Divers';
    const ex = findByName(name);
    if (ex) return catOf(ex);
    const exact = CATALOGUE.find(c => c.n === n);
    if (exact) return exact.cat;
    const prefix = CATALOGUE.find(c => c.n.startsWith(n));
    if (prefix) return prefix.cat;
    // « lait demi-écrémé » → Lait ; « yaourts skyr » → Yaourts…
    let best = null;
    CATALOGUE.forEach(c => {
      const re = new RegExp('(^| )' + c.n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '( |$)');
      if (re.test(n) && (!best || c.n.length > best.n.length)) best = c;
    });
    if (best) return best.cat;
    const first = n.split(' ')[0];
    const byFirst = CATALOGUE.find(c => c.n.split(' ')[0] === first && first.length > 3);
    return byFirst ? byFirst.cat : 'Divers';
  }

  function updateCat(which) {
    const input = $('#add-' + which), sel = $('#cat-' + which);
    const v = input.value.trim();
    const known = v && (findByName(v));
    sel.hidden = !v || !!known;
    if (!v) { delete sel.dataset.manual; return; }
    if (!sel.dataset.manual) sel.value = guessCat(v);
  }

  function suggest(which) {
    const input = $('#add-' + which), box = $('#sug-' + which);
    updateCat(which);
    const q = norm(input.value);
    if (!q) { box.hidden = true; box.innerHTML = ''; return; }
    const rank = n => (n.startsWith(q) ? 0 : 1);
    let html = '';
    let count = 0;
    if (which === 'courses') {
      const ex = products.filter(p => norm(p.nom).includes(q))
        .sort((a, b) => rank(norm(a.nom)) - rank(norm(b.nom)) || byName(a, b)).slice(0, 5);
      ex.forEach(p => {
        const st = p.enListe ? (p.panier ? 'dans le panier' : 'déjà sur la liste') : ETATS[p.etat] || '';
        html += `<button type="button" data-sug="p" data-id="${esc(p.id)}"><span>${esc(p.nom)}</span><small>${esc(st)}</small></button>`;
        count++;
      });
    }
    const known = new Set(products.map(p => norm(p.nom)));
    CATALOGUE.filter(c => !known.has(c.n) && c.n.includes(q))
      .sort((a, b) => rank(a.n) - rank(b.n) || a.nom.localeCompare(b.nom, 'fr'))
      .slice(0, Math.max(0, 6 - count))
      .forEach(c => {
        html += `<button type="button" data-sug="c" data-n="${esc(c.nom)}" data-c="${esc(c.cat)}"><span>${esc(c.nom)}</span><small>${emojiOf(c.cat)} ${esc(c.cat)}</small></button>`;
      });
    box.innerHTML = html;
    box.hidden = !html;
  }

  function hideSuggest(which) {
    const box = $('#sug-' + which);
    box.hidden = true; box.innerHTML = '';
  }

  function resetAdd(which) {
    const input = $('#add-' + which), sel = $('#cat-' + which);
    input.value = '';
    delete sel.dataset.manual;
    sel.hidden = true;
    hideSuggest(which);
  }

  function addToList(p) {
    if (p.enListe && !p.panier) { toast(`${p.nom} est déjà sur la liste`); return; }
    commit([{ op: 'upsert', id: p.id, f: { enListe: true, panier: false, listePar: me }, l: `${p.nom} → liste` }]);
    toast(`${p.nom} ajouté à la liste`);
  }

  function addFrom(which, forcedName, forcedCat) {
    const input = $('#add-' + which);
    const name = (forcedName || input.value).trim().replace(/\s+/g, ' ');
    if (!name) { input.focus(); return; }
    const cat = forcedCat || $('#cat-' + which).value || guessCat(name);
    const ex = findByName(name);
    if (which === 'courses') {
      if (ex) addToList(ex);
      else {
        const nom = cap(name);
        commit([{ op: 'upsert', id: uid(), f: { nom, categorie: cat, etat: 'fini', enListe: true, panier: false, listePar: me, note: '' }, l: `${nom} (nouveau) → liste` }]);
        toast(`${nom} ajouté à la liste`);
      }
      resetAdd(which);
      input.focus();
    } else {
      if (ex) {
        resetAdd(which);
        stockFilter = 'all';
        render();
        flash(ex.id);
        toast(`${ex.nom} existe déjà : ${ETATS[ex.etat].toLowerCase()}`);
      } else {
        const nom = cap(name);
        commit([{ op: 'upsert', id: uid(), f: { nom, categorie: cat, etat: 'stock', enListe: false, panier: false, note: '' }, l: `${nom} (nouveau) → stock` }]);
        resetAdd(which);
        render();
        toast(`${nom} ajouté au stock`);
      }
    }
  }

  function flash(id) {
    requestAnimationFrame(() => {
      const el = document.querySelector(`#list-${view} [data-id="${CSS.escape(id)}"]`);
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1400);
    });
  }

  // ---------- Actions sur les lignes ----------
  function setEtat(p, e) {
    if (p.etat === e) return;
    const f = { etat: e };
    let msg = '';
    if (e === 'stock') {
      if (p.enListe) { f.enListe = false; f.panier = false; msg = `${p.nom} retiré de la liste`; }
    } else if (!p.enListe) {
      f.enListe = true; f.panier = false; f.listePar = me;
      msg = `${p.nom} ajouté à la liste`;
    }
    commit([{ op: 'upsert', id: p.id, f, l: `${p.nom} : ${ETATS[e]}` }]);
    if (msg) toast(msg);
  }

  function togglePanier(p) {
    if (!p.panier) pop = { id: p.id, t: Date.now() };
    commit([{ op: 'upsert', id: p.id, f: { panier: !p.panier } }]);
  }

  // ---------- Fin des courses ----------
  let finishArmed = false, finishTimer = null;
  function disarmFinish() {
    finishArmed = false;
    clearTimeout(finishTimer);
    $('#btn-finish').classList.remove('armed');
  }
  function onFinish() {
    const done = products.filter(p => p.enListe && p.panier);
    if (!done.length) return;
    if (!finishArmed) {
      finishArmed = true;
      const btn = $('#btn-finish');
      btn.classList.add('armed');
      btn.textContent = `Confirmer : ranger ${done.length} article${done.length > 1 ? 's' : ''} en stock`;
      clearTimeout(finishTimer);
      finishTimer = setTimeout(() => { disarmFinish(); renderCourses(); }, 4000);
      return;
    }
    disarmFinish();
    const ops = done.map((p, i) => ({
      op: 'upsert', id: p.id, f: { etat: 'stock', enListe: false, panier: false, note: '' },
      l: i === 0 ? `Courses terminées : ${done.length} article${done.length > 1 ? 's' : ''} rangé${done.length > 1 ? 's' : ''}` : ''
    }));
    commit(ops);
    confetti();
    toast(`${done.length} article${done.length > 1 ? 's' : ''} passé${done.length > 1 ? 's' : ''} en stock`);
  }

  function confetti() {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const box = $('#confetti');
    const em = ['🎉', '🍣', '🥕', '🧀', '✨', '🥑', '🍤', '🎊'];
    let h = '';
    for (let i = 0; i < 28; i++) {
      const x = Math.random() * 100, d = 0.9 + Math.random() * 0.9, del = Math.random() * 0.35;
      const r = Math.round(Math.random() * 360 - 180), s = 18 + Math.random() * 16;
      h += `<span style="left:${x}%;font-size:${s}px;animation-duration:${d}s;animation-delay:${del}s;--r:${r}deg">${em[i % em.length]}</span>`;
    }
    box.innerHTML = h;
    clearTimeout(confetti.t);
    confetti.t = setTimeout(() => { box.innerHTML = ''; }, 2400);
  }

  // ---------- Fiche produit ----------
  let sheetId = null, delArmed = false;
  function openSheet(p) {
    sheetId = p.id; delArmed = false;
    $('#sh-title').textContent = p.nom;
    $('#sh-nom').value = p.nom;
    $('#sh-cat').innerHTML = catOptions(catOf(p));
    $('#sh-note').value = p.note || '';
    $('#sh-list').textContent = p.enListe ? 'Retirer de la liste' : 'Ajouter à la liste';
    $('#sh-del').textContent = 'Supprimer le produit';
    $('#sh-del').classList.remove('armed');
    $('#sheet').hidden = false;
    document.body.classList.add('noscroll');
  }
  function closeSheet() {
    $('#sheet').hidden = true; sheetId = null;
    document.body.classList.remove('noscroll');
  }
  function sheetFields(p) {
    const nom = cap($('#sh-nom').value.trim().replace(/\s+/g, ' '));
    if (!nom) { toast('Le nom ne peut pas être vide'); return null; }
    const other = products.find(x => x.id !== p.id && norm(x.nom) === norm(nom));
    if (other) { toast(`« ${other.nom} » existe déjà`); return null; }
    return { nom, categorie: $('#sh-cat').value, note: $('#sh-note').value.trim() };
  }
  function changed(p, f) { return Object.keys(f).some(k => (p[k] || '') !== f[k]); }

  // ---------- Thème clair / sombre ----------
  const THEMES = ['auto', 'light', 'dark'];
  const THEME_LABEL = { auto: 'Thème : automatique (comme le téléphone)', light: 'Thème : clair', dark: 'Thème : sombre' };
  const THEME_ICON = {
    auto: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path class="fill" d="M12 3.5a8.5 8.5 0 0 1 0 17z"/></svg>',
    light: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/></svg>',
    dark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/></svg>'
  };
  let theme = lsGet('to_theme', 'auto');
  if (!THEMES.includes(theme)) theme = 'auto';
  function applyTheme(show) {
    const root = document.documentElement;
    if (theme === 'auto') delete root.dataset.theme; else root.dataset.theme = theme;
    const btn = $('#theme-btn');
    btn.innerHTML = THEME_ICON[theme];
    btn.setAttribute('aria-label', THEME_LABEL[theme]);
    btn.title = THEME_LABEL[theme];
    const dark = theme === 'dark' || (theme === 'auto' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
    document.querySelectorAll('meta[name="theme-color"]').forEach(m => {
      if (theme === 'auto') { m.content = m.media.includes('dark') ? '#141b2d' : '#fff6ec'; }
      else m.content = dark ? '#141b2d' : '#fff6ec';
    });
    if (show) toast(THEME_LABEL[theme]);
  }

  // ---------- Écrans ----------
  function showLogin(msg) {
    $('#app').hidden = true;
    $('#login').hidden = false;
    if (msg) $('#login-msg').textContent = msg;
  }

  // ---------- Événements ----------
  function bind() {
    document.querySelectorAll('.tabs button').forEach(b =>
      b.addEventListener('click', () => showView(b.dataset.view)));

    ['courses', 'stock'].forEach(which => {
      const input = $('#add-' + which), sel = $('#cat-' + which), box = $('#sug-' + which);
      sel.innerHTML = catOptions('Divers');
      input.addEventListener('input', () => { suggest(which); if (which === 'stock') renderStock(); });
      input.addEventListener('focus', () => suggest(which));
      input.addEventListener('blur', () => setTimeout(() => hideSuggest(which), 180));
      input.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); addFrom(which); if (which === 'stock') renderStock(); }
        if (e.key === 'Escape') { resetAdd(which); if (which === 'stock') renderStock(); }
      });
      sel.addEventListener('change', () => { sel.dataset.manual = '1'; });
      $('#btn-add-' + which).addEventListener('click', () => { addFrom(which); if (which === 'stock') renderStock(); });
      // pointerdown pour passer avant le blur du champ
      box.addEventListener('pointerdown', e => {
        const b = e.target.closest('[data-sug]');
        if (!b) return;
        e.preventDefault();
        if (b.dataset.sug === 'p') {
          const p = products.find(x => x.id === b.dataset.id);
          if (p) addToList(p);
          resetAdd(which);
        } else {
          addFrom(which, b.dataset.n, b.dataset.c);
        }
        if (which === 'stock') renderStock();
      });
    });

    document.addEventListener('click', e => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const row = b.closest('[data-id]');
      const p = row && products.find(x => x.id === row.dataset.id);
      if (!p) return;
      const act = b.dataset.act;
      if (act === 'toggle') togglePanier(p);
      else if (act === 'etat') setEtat(p, b.dataset.e);
      else if (act === 'edit') openSheet(p);
    });

    $('#filters').addEventListener('click', e => {
      const b = e.target.closest('[data-f]');
      if (!b) return;
      stockFilter = b.dataset.f;
      renderStock();
    });

    $('#btn-finish').addEventListener('click', onFinish);

    $('#theme-btn').addEventListener('click', () => {
      theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
      lsSet('to_theme', theme);
      applyTheme(true);
    });
    $('#who').addEventListener('click', () => { toast($('#who').dataset.status || ''); sync(); });

    document.querySelectorAll('#sheet [data-close]').forEach(el => el.addEventListener('click', closeSheet));
    $('#sh-save').addEventListener('click', () => {
      const p = products.find(x => x.id === sheetId); if (!p) return closeSheet();
      const f = sheetFields(p); if (!f) return;
      if (changed(p, f)) commit([{ op: 'upsert', id: p.id, f, l: `${f.nom} modifié` }]);
      closeSheet();
    });
    $('#sh-list').addEventListener('click', () => {
      const p = products.find(x => x.id === sheetId); if (!p) return closeSheet();
      const f = sheetFields(p); if (!f) return;
      if (p.enListe) Object.assign(f, { enListe: false, panier: false });
      else Object.assign(f, { enListe: true, panier: false, listePar: me });
      commit([{ op: 'upsert', id: p.id, f, l: `${f.nom} ${p.enListe ? 'retiré de la' : '→'} liste` }]);
      toast(p.enListe ? `${f.nom} retiré de la liste` : `${f.nom} ajouté à la liste`);
      closeSheet();
    });
    $('#sh-del').addEventListener('click', () => {
      const p = products.find(x => x.id === sheetId); if (!p) return closeSheet();
      if (!delArmed) {
        delArmed = true;
        $('#sh-del').textContent = 'Confirmer la suppression';
        $('#sh-del').classList.add('armed');
        return;
      }
      commit([{ op: 'delete', id: p.id, l: `${p.nom} supprimé` }]);
      toast(`${p.nom} supprimé`);
      closeSheet();
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });

    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
    window.addEventListener('online', () => sync());
    window.addEventListener('offline', () => { online = false; setStatus(); });
    setInterval(() => { if (document.visibilityState === 'visible') sync(); }, POLL_MS);
  }

  // ---------- Démarrage ----------
  function start() {
    if (!token) { showLogin(); return; }
    $('#app').hidden = false;
    bind();
    applyTheme(false);
    derive();
    showView(view === 'stock' ? 'stock' : 'courses');
    render();
    if (!window.API_URL) { online = false; setStatus(); toast('API non configurée'); return; }
    sync();
  }

  // Mises à jour : vérifier à chaque retour sur l'appli, recharger quand la nouvelle version prend la main
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker.register('sw.js').then(reg => {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    }).catch(() => {});
  }
  start();
})();
