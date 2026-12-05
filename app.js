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

  let server = lsGet(LS.snap, { products: [], recettes: [], repas: [], user: null });
  let queue = lsGet(LS.queue, []);
  let me = lsGet(LS.me, null) || server.user || '';
  let products = [], recettes = [], repas = [];
  const VIEWS = ['courses', 'stock', 'repas', 'recettes'];
  let view = lsGet(LS.view, 'courses');
  let stockFilter = 'all';
  let syncing = false, online = true, everSynced = false, syncTimer = null;

  // ---------- Modèle ----------
  const TKEY = { p: 'products', r: 'recettes', m: 'repas' };
  const DEFAULTS = {
    p: () => ({ nom: '', categorie: 'Divers', etat: 'fini', enListe: false, panier: false, note: '', ajoutePar: me, listePar: '' }),
    r: () => ({ nom: '', portions: '', ingredients: [], etapes: '', lien: '', ajoutePar: me }),
    m: () => ({ date: '', moment: 'soir', titre: '', recette: '', ingredients: [], note: '', ajoutePar: me })
  };
  const clone = v => JSON.parse(JSON.stringify(v));

  function applyOp(st, op) {
    const t = TKEY[op.t || 'p'] ? (op.t || 'p') : 'p';
    const list = st[TKEY[t]];
    const i = list.findIndex(p => p.id === op.id);
    if (op.op === 'delete') { if (i >= 0) list.splice(i, 1); return; }
    if (op.op !== 'upsert') return;
    if (i >= 0) Object.assign(list[i], clone(op.f), { majPar: me });
    else list.push(Object.assign({ id: op.id }, DEFAULTS[t](), clone(op.f), { majPar: me }));
  }

  function derive() {
    const st = { products: clone(server.products || []), recettes: clone(server.recettes || []), repas: clone(server.repas || []) };
    queue.forEach(op => applyOp(st, op));
    products = st.products; recettes = st.recettes; repas = st.repas;
  }

  function commit(ops) {
    ops = clone(ops);
    ops.forEach(o => { o.qid = uid(); o.ts = Date.now(); });
    queue.push(...ops);
    lsSet(LS.queue, queue);
    const st = { products, recettes, repas };
    ops.forEach(op => applyOp(st, op));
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
      server = { products: data.products || [], recettes: data.recettes || [], repas: data.repas || [], user: data.user };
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
    renderRepas();
    renderRecettes();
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
    VIEWS.forEach(x => { $('#view-' + x).hidden = v !== x; });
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

  // =====================================================================
  // ---------- Repas (J'ai faim) et recettes ----------
  // =====================================================================
  const MOMENTS = ['midi', 'soir'];
  const MOMENT_LABEL = { midi: 'Midi', soir: 'Soir' };
  const HORIZON = 14;
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const parseYmd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const todayYmd = () => ymd(new Date());
  function dayName(s) {
    const t = parseYmd(s).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'short' });
    return cap(t);
  }
  function dayTag(s) {
    if (s === todayYmd()) return "Aujourd'hui";
    if (s === ymd(addDays(new Date(), 1))) return 'Demain';
    return '';
  }
  const shortDay = s => parseYmd(s).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
  const byWhen = (a, b) => a.date.localeCompare(b.date) || MOMENTS.indexOf(a.moment) - MOMENTS.indexOf(b.moment) || a.titre.localeCompare(b.titre, 'fr');

  // Statut d'un ingrédient par rapport au stock
  //  ok = en stock · bientot = bientôt fini · liste = déjà sur la liste · manque = à acheter
  function ingStatus(n) {
    const p = findByName(n);
    if (!p) return { s: 'manque', p: null };
    if (p.enListe && p.etat !== 'stock') return { s: 'liste', p };
    if (p.etat === 'stock') return { s: 'ok', p };
    if (p.etat === 'bientot') return { s: 'bientot', p };
    return { s: 'manque', p };
  }
  const ST_TEXT = { ok: 'en stock', bientot: 'bientôt fini', liste: 'sur la liste', manque: 'à acheter' };
  const toBuy = st => st.s === 'manque' || st.s === 'bientot';

  function ingSummary(ings) {
    const list = (ings || []).filter(x => x && x.n);
    if (!list.length) return { txt: '', cls: '' };
    let ok = 0, buy = 0, onList = 0;
    list.forEach(x => { const st = ingStatus(x.n); if (st.s === 'ok') ok++; else if (toBuy(st)) buy++; else onList++; });
    if (buy) return { txt: `${buy} à acheter`, cls: 'manque', ok, n: list.length };
    if (onList) return { txt: `${onList} sur la liste`, cls: 'liste', ok, n: list.length };
    return { txt: 'tout en stock', cls: 'ok', ok, n: list.length };
  }

  // Ajoute à la liste de courses les ingrédients manquants
  function addMissing(entries) {
    const agg = new Map();
    entries.forEach(e => {
      if (!e || !e.n) return;
      const st = ingStatus(e.n);
      if (!toBuy(st)) return;
      const k = norm(e.n);
      const a = agg.get(k) || { n: e.n, p: st.p, qs: [], ts: [] };
      if (e.q) a.qs.push(e.q);
      if (e.titre && !a.ts.includes(e.titre)) a.ts.push(e.titre);
      agg.set(k, a);
    });
    if (!agg.size) { toast('Tout est déjà en stock ou sur la liste 👌'); return 0; }
    const ops = [];
    agg.forEach(a => {
      const note = [a.qs.join(' + '), a.ts.join(', ')].filter(Boolean).join(' · ').slice(0, 100);
      if (a.p) {
        const f = { enListe: true, panier: false, listePar: me };
        if (!a.p.note) f.note = note;
        ops.push({ op: 'upsert', id: a.p.id, f });
      } else {
        ops.push({ op: 'upsert', id: uid(), f: { nom: cap(a.n), categorie: guessCat(a.n), etat: 'fini', enListe: true, panier: false, listePar: me, note } });
      }
    });
    ops[0].l = `Repas : ${plural(ops.length, 'ingrédient')} → liste`;
    commit(ops);
    toast(`${plural(ops.length, 'ingrédient')} ajouté${ops.length > 1 ? 's' : ''} à la liste 🛒`);
    return ops.length;
  }

  function nextFreeSlot() {
    const now = new Date();
    for (let i = 0; i < 60; i++) {
      const d = ymd(addDays(now, i));
      for (const mo of MOMENTS) {
        if (i === 0 && ((mo === 'midi' && now.getHours() >= 14) || (mo === 'soir' && now.getHours() >= 21))) continue;
        if (!repas.some(m => m.date === d && m.moment === mo)) return { date: d, moment: mo };
      }
    }
    return { date: ymd(addDays(now, 1)), moment: 'soir' };
  }

  // ---------- Rendu : J'ai faim ----------
  function mealBtn(m) {
    const s = ingSummary(m.ingredients);
    const meta = [m.note ? '👥 ' + m.note : '', s.txt].filter(Boolean).join(' · ');
    return `<button type="button" class="meal" data-act="meal-open" data-mid="${esc(m.id)}">
      <span class="nm">${s.cls ? `<i class="dot ${s.cls}"></i>` : ''}${esc(m.titre)}</span>${meta ? `<span class="meta">${esc(meta)}</span>` : ''}</button>`;
  }

  function dayCard(d, meals, compact) {
    const today = d === todayYmd();
    const slots = MOMENTS.map(mo => {
      const ms = meals.filter(m => m.moment === mo);
      if (!ms.length && compact) return '';
      return `<div class="slot"><span class="mom">${MOMENT_LABEL[mo]}</span><div class="slot-body">${ms.length ? ms.map(mealBtn).join('')
        : `<button type="button" class="slot-add" data-act="slot-add" data-date="${d}" data-moment="${mo}">+ Ajouter</button>`}</div></div>`;
    }).join('');
    const tag = dayTag(d);
    return `<div class="day${today ? ' today' : ''}"><h4 class="day-h"><span>${esc(dayName(d))}</span>${tag ? `<small>${tag}</small>` : ''}</h4><div class="group">${slots}</div></div>`;
  }

  function renderRepas() {
    const now = new Date();
    const today = todayYmd();
    const days = Array.from({ length: HORIZON }, (_, i) => ymd(addDays(now, i)));
    const last = days[days.length - 1];
    const upcoming = repas.filter(m => m.date >= today).sort(byWhen);
    let h = days.map(d => dayCard(d, upcoming.filter(m => m.date === d), false)).join('');
    const later = upcoming.filter(m => m.date > last);
    if (later.length) {
      h += `<h4 class="cat later"><span>Plus tard</span><small>${later.length}</small></h4>`;
      [...new Set(later.map(m => m.date))].forEach(d => { h += dayCard(d, later.filter(m => m.date === d), true); });
    }
    $('#list-repas').innerHTML = h;
    const soon = upcoming.filter(m => m.date <= last);
    const entries = [];
    soon.forEach(m => (m.ingredients || []).forEach(x => entries.push({ n: x.n, q: x.q, titre: m.titre })));
    const missing = new Set(entries.filter(e => e.n && toBuy(ingStatus(e.n))).map(e => norm(e.n)));
    const btn = $('#btn-missing-all');
    btn.hidden = !missing.size;
    btn.innerHTML = `🛒 Ajouter les ${plural(missing.size, 'ingrédient')} manquant${missing.size > 1 ? 's' : ''} à la liste <small>(14 prochains jours)</small>`;
    if (missing.size === 1) btn.innerHTML = `🛒 Ajouter l'ingrédient manquant à la liste <small>(14 prochains jours)</small>`;
    $('#sub-repas').textContent = upcoming.length
      ? plural(upcoming.length, 'repas prévu') + (missing.size ? ` · ${plural(missing.size, 'ingrédient')} à acheter`
        : entries.some(e => e.n && ingStatus(e.n).s === 'liste') ? ' · le reste est sur la liste 🛒' : entries.length ? ' · tout est en stock 👌' : '')
      : 'Aucun repas prévu pour l\'instant';
  }

  // ---------- Rendu : Recettes ----------
  function renderRecettes() {
    const q = norm($('#search-rec').value);
    const list = recettes.filter(r => !q || norm(r.nom).includes(q)).sort(byName);
    let h = '';
    if (!recettes.length) {
      h = `<div class="empty"><div class="empty-ico">📖</div><p><b>Aucune recette pour l'instant.</b></p>
        <p>Ajoute vos plats préférés avec « + Recette ». Vous pourrez ensuite les planifier en un geste dans « J'ai faim ».</p></div>`;
    } else if (!list.length) {
      h = `<div class="empty small"><p>Aucune recette ne correspond.</p></div>`;
    } else {
      h = `<div class="group">${list.map(r => {
        const s = ingSummary(r.ingredients);
        const n = (r.ingredients || []).length;
        const meta = [n ? plural(n, 'ingrédient') : 'pas d\'ingrédients', s.n ? `${s.ok}/${s.n} en stock` : '', r.lien ? '🔗' : ''].filter(Boolean).join(' · ');
        return `<div class="item r"><button type="button" class="txt" data-act="rec-open" data-rid="${esc(r.id)}"><span class="nm">${s.cls ? `<i class="dot ${s.cls}"></i>` : ''}${esc(r.nom)}</span><span class="meta">${esc(meta)}</span></button>
          <button type="button" class="plan-btn" data-act="rec-plan" data-rid="${esc(r.id)}">Planifier</button></div>`;
      }).join('')}</div>`;
    }
    $('#list-recettes').innerHTML = h;
    $('#sub-recettes').textContent = recettes.length ? plural(recettes.length, 'recette') : 'Votre carnet de recettes';
  }

  // ---------- Éditeur d'ingrédients (partagé repas / recette) ----------
  function makeIngEditor(root) {
    root.innerHTML = `<div class="ing-list"></div>
      <div class="ing-add"><div class="field"><input class="ing-new" type="text" placeholder="Ajouter un ingrédient…" autocomplete="off" autocapitalize="sentences" enterkeyhint="next"><div class="suggest" hidden></div></div>
      <input class="ing-q" type="text" placeholder="Qté" autocomplete="off" enterkeyhint="done" aria-label="Quantité"><button type="button" class="btn-add sm" aria-label="Ajouter l'ingrédient">+</button></div>`;
    const list = root.querySelector('.ing-list'), inN = root.querySelector('.ing-new'), inQ = root.querySelector('.ing-q');
    const box = root.querySelector('.suggest'), btn = root.querySelector('.btn-add');
    const ed = { items: [] };
    ed.set = items => { ed.items = (items || []).filter(x => x && x.n).map(x => ({ n: x.n, q: x.q || '' })); ed.render(); };
    ed.flush = () => { if (inN.value.trim()) add(); };
    ed.get = () => ed.items.filter(x => x.n && x.n.trim()).map(x => ({ n: x.n.trim(), q: (x.q || '').trim() }));
    ed.render = () => {
      list.innerHTML = ed.items.length ? ed.items.map((x, i) => {
        const st = ingStatus(x.n);
        return `<div class="ing-row"><i class="dot ${st.s}"></i><span class="ing-n">${esc(x.n)}<small>${ST_TEXT[st.s]}</small></span>
          <input class="ing-qty" data-i="${i}" value="${esc(x.q)}" placeholder="Qté" aria-label="Quantité de ${esc(x.n)}" autocomplete="off">
          <button type="button" class="ing-x" data-i="${i}" aria-label="Retirer ${esc(x.n)}">×</button></div>`;
      }).join('') : '<p class="ing-empty">Aucun ingrédient pour l\'instant.</p>';
      if (ed.onChange) ed.onChange();
    };
    function add() {
      const name = cap(inN.value.trim().replace(/\s+/g, ' '));
      if (!name) { inN.focus(); return; }
      const ex = ed.items.find(x => norm(x.n) === norm(name));
      if (ex) { if (inQ.value.trim()) ex.q = inQ.value.trim(); }
      else { const p = findByName(name); ed.items.push({ n: p ? p.nom : name, q: inQ.value.trim() }); }
      inN.value = ''; inQ.value = ''; box.hidden = true;
      ed.render();
    }
    function suggestIng() {
      const q = norm(inN.value);
      if (!q) { box.hidden = true; box.innerHTML = ''; return; }
      const have = new Set(ed.items.map(x => norm(x.n)));
      const rank = n => (n.startsWith(q) ? 0 : 1);
      const names = [];
      products.filter(p => norm(p.nom).includes(q) && !have.has(norm(p.nom)))
        .sort((a, b) => rank(norm(a.nom)) - rank(norm(b.nom)) || byName(a, b)).slice(0, 4)
        .forEach(p => names.push({ n: p.nom, s: ST_TEXT[ingStatus(p.nom).s] }));
      const known = new Set(products.map(p => norm(p.nom)));
      CATALOGUE.filter(c => c.n.includes(q) && !known.has(c.n) && !have.has(c.n))
        .sort((a, b) => rank(a.n) - rank(b.n) || a.nom.localeCompare(b.nom, 'fr')).slice(0, 6 - names.length)
        .forEach(c => names.push({ n: c.nom, s: 'à acheter' }));
      box.innerHTML = names.map(x => `<button type="button" data-n="${esc(x.n)}"><span>${esc(x.n)}</span><small>${esc(x.s)}</small></button>`).join('');
      box.hidden = !names.length;
    }
    inN.addEventListener('input', suggestIng);
    inN.addEventListener('blur', () => setTimeout(() => { box.hidden = true; }, 180));
    inN.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (inN.value.trim()) inQ.focus(); } });
    inQ.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); inN.focus(); } });
    btn.addEventListener('click', () => { add(); inN.focus(); });
    box.addEventListener('pointerdown', e => {
      const b = e.target.closest('[data-n]'); if (!b) return;
      e.preventDefault();
      inN.value = b.dataset.n; box.hidden = true; inQ.focus();
    });
    list.addEventListener('input', e => {
      if (e.target.classList.contains('ing-qty')) ed.items[+e.target.dataset.i].q = e.target.value;
    });
    list.addEventListener('click', e => {
      const b = e.target.closest('.ing-x'); if (!b) return;
      ed.items.splice(+b.dataset.i, 1); ed.render();
    });
    return ed;
  }

  let mealIng = null, recIng = null;
  let mealEdit = null, recEdit = null, mealMoment = 'soir';
  let mealDelArmed = false, recDelArmed = false;

  function openSheetEl(id) { $(id).hidden = false; document.body.classList.add('noscroll'); }
  function closeSheetEl(id) {
    $(id).hidden = true;
    if ($('#sheet').hidden && $('#sheet-meal').hidden && $('#sheet-rec').hidden) document.body.classList.remove('noscroll');
  }

  // ---------- Fiche repas ----------
  function setMoment(mo) {
    mealMoment = MOMENTS.includes(mo) ? mo : 'soir';
    document.querySelectorAll('#ml-moment button').forEach(b => b.classList.toggle('on', b.dataset.m === mealMoment));
  }
  function updateMealSum() {
    const s = ingSummary(mealIng.get());
    $('#ml-ing-sum').textContent = s.n ? `${s.ok}/${s.n} en stock` : '';
    const buy = mealIng.get().filter(x => toBuy(ingStatus(x.n))).length;
    $('#ml-missing').hidden = !buy;
    $('#ml-missing').textContent = buy > 1 ? `🛒 Ajouter les ${buy} manquants à la liste` : '🛒 Ajouter le manquant à la liste';
  }
  function openMeal(m, preset) {
    const d = m ? m : Object.assign({ date: nextFreeSlot().date, moment: 'soir', titre: '', note: '', ingredients: [], recette: '' }, preset || {});
    mealEdit = { id: m ? m.id : uid(), isNew: !m, recette: d.recette || '' };
    mealDelArmed = false;
    $('#ml-title').textContent = m ? 'Modifier le repas' : 'Nouveau repas';
    $('#ml-nom').value = d.titre || '';
    $('#ml-date').value = d.date || '';
    $('#ml-note').value = d.note || '';
    setMoment(d.moment);
    mealIng.set(d.ingredients || []);
    $('#ml-del').hidden = !m;
    $('#ml-del').textContent = 'Supprimer ce repas';
    $('#ml-del').classList.remove('armed');
    $('#ml-to-rec').hidden = !!(mealEdit.recette && recettes.some(r => r.id === mealEdit.recette));
    $('#ml-sug').hidden = true;
    openSheetEl('#sheet-meal');
    if (!m && !d.titre) setTimeout(() => $('#ml-nom').focus(), 250);
  }
  function closeMeal() { closeSheetEl('#sheet-meal'); mealEdit = null; }
  function mealFields() {
    mealIng.flush();
    const titre = cap($('#ml-nom').value.trim().replace(/\s+/g, ' '));
    if (!titre) { toast('Donne un nom au repas'); $('#ml-nom').focus(); return null; }
    const date = $('#ml-date').value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { toast('Choisis une date'); return null; }
    return { titre, date, moment: mealMoment, note: $('#ml-note').value.trim(), ingredients: mealIng.get(), recette: mealEdit.recette || '' };
  }
  function saveMeal(f) {
    commit([{ op: 'upsert', t: 'm', id: mealEdit.id, f, l: `Repas ${mealEdit.isNew ? 'ajouté' : 'modifié'} : ${f.titre} (${shortDay(f.date)}, ${MOMENT_LABEL[f.moment].toLowerCase()})` }]);
    mealEdit.isNew = false;
  }
  function suggestRecipes() {
    const q = norm($('#ml-nom').value), box = $('#ml-sug');
    const list = q ? recettes.filter(r => norm(r.nom).includes(q)).sort(byName).slice(0, 6) : [];
    box.innerHTML = list.map(r => `<button type="button" data-rid="${esc(r.id)}"><span>📖 ${esc(r.nom)}</span><small>${plural((r.ingredients || []).length, 'ingrédient')}</small></button>`).join('');
    box.hidden = !list.length;
  }

  // ---------- Fiche recette ----------
  function updateRecSum() {
    const s = ingSummary(recIng.get());
    $('#rc-ing-sum').textContent = s.n ? `${s.ok}/${s.n} en stock` : '';
    const buy = recIng.get().filter(x => toBuy(ingStatus(x.n))).length;
    $('#rc-missing').hidden = !buy;
    $('#rc-missing').textContent = buy > 1 ? `🛒 Ajouter les ${buy} manquants à la liste` : '🛒 Ajouter le manquant à la liste';
  }
  function updateRecLink() {
    const v = $('#rc-lien').value.trim();
    const a = $('#rc-open');
    a.hidden = !/^https?:\/\//i.test(v);
    a.href = a.hidden ? '#' : v;
  }
  function openRec(r) {
    recEdit = { id: r ? r.id : uid(), isNew: !r };
    recDelArmed = false;
    $('#rc-title').textContent = r ? r.nom : 'Nouvelle recette';
    $('#rc-nom').value = r ? r.nom : '';
    $('#rc-portions').value = r ? (r.portions || '') : '';
    $('#rc-etapes').value = r ? (r.etapes || '') : '';
    $('#rc-lien').value = r ? (r.lien || '') : '';
    updateRecLink();
    recIng.set(r ? r.ingredients : []);
    $('#rc-del').hidden = !r;
    $('#rc-del').textContent = 'Supprimer la recette';
    $('#rc-del').classList.remove('armed');
    openSheetEl('#sheet-rec');
    if (!r) setTimeout(() => $('#rc-nom').focus(), 250);
  }
  function closeRec() { closeSheetEl('#sheet-rec'); recEdit = null; }
  function recFields() {
    recIng.flush();
    const nom = cap($('#rc-nom').value.trim().replace(/\s+/g, ' '));
    if (!nom) { toast('Donne un nom à la recette'); $('#rc-nom').focus(); return null; }
    return { nom, portions: $('#rc-portions').value.trim(), etapes: $('#rc-etapes').value.trim(), lien: $('#rc-lien').value.trim(), ingredients: recIng.get() };
  }
  function saveRec(f) {
    commit([{ op: 'upsert', t: 'r', id: recEdit.id, f, l: `Recette ${recEdit.isNew ? 'ajoutée' : 'modifiée'} : ${f.nom}` }]);
    recEdit.isNew = false;
  }
  function planRecipe(r) {
    const s = nextFreeSlot();
    openMeal(null, { titre: r.nom, recette: r.id, ingredients: r.ingredients || [], date: s.date, moment: s.moment });
  }

  // Actions de liste (renvoie true si l'action a été traitée)
  function handleMealAct(b) {
    const act = b.dataset.act;
    if (act === 'slot-add') { openMeal(null, { date: b.dataset.date, moment: b.dataset.moment }); return true; }
    if (act === 'meal-open') { const m = repas.find(x => x.id === b.dataset.mid); if (m) openMeal(m); return true; }
    if (act === 'rec-open') { const r = recettes.find(x => x.id === b.dataset.rid); if (r) openRec(r); return true; }
    if (act === 'rec-plan') { const r = recettes.find(x => x.id === b.dataset.rid); if (r) planRecipe(r); return true; }
    return false;
  }

  function bindMeals() {
    mealIng = makeIngEditor($('#ml-ing'));
    mealIng.onChange = updateMealSum;
    recIng = makeIngEditor($('#rc-ing'));
    recIng.onChange = updateRecSum;

    $('#btn-new-meal').addEventListener('click', () => openMeal(null));
    $('#btn-new-rec').addEventListener('click', () => openRec(null));
    $('#search-rec').addEventListener('input', renderRecettes);
    $('#btn-missing-all').addEventListener('click', () => {
      const today = todayYmd(), last = ymd(addDays(new Date(), HORIZON - 1));
      const entries = [];
      repas.filter(m => m.date >= today && m.date <= last)
        .forEach(m => (m.ingredients || []).forEach(x => entries.push({ n: x.n, q: x.q, titre: m.titre })));
      addMissing(entries);
    });

    // Fiche repas
    document.querySelectorAll('#sheet-meal [data-close]').forEach(el => el.addEventListener('click', closeMeal));
    $('#ml-moment').addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (b) setMoment(b.dataset.m); });
    $('#ml-nom').addEventListener('input', suggestRecipes);
    $('#ml-nom').addEventListener('blur', () => setTimeout(() => { $('#ml-sug').hidden = true; }, 180));
    $('#ml-sug').addEventListener('pointerdown', e => {
      const b = e.target.closest('[data-rid]'); if (!b) return;
      e.preventDefault();
      const r = recettes.find(x => x.id === b.dataset.rid); if (!r) return;
      $('#ml-nom').value = r.nom;
      mealEdit.recette = r.id;
      if (!mealIng.get().length) mealIng.set(r.ingredients || []);
      $('#ml-to-rec').hidden = true;
      $('#ml-sug').hidden = true;
    });
    $('#ml-save').addEventListener('click', () => {
      const f = mealFields(); if (!f) return;
      saveMeal(f); toast(`${f.titre} : ${shortDay(f.date)}, ${MOMENT_LABEL[f.moment].toLowerCase()}`); closeMeal();
    });
    $('#ml-missing').addEventListener('click', () => {
      const f = mealFields(); if (!f) return;
      saveMeal(f);
      addMissing(f.ingredients.map(x => ({ n: x.n, q: x.q, titre: f.titre })));
      mealIng.render();
      $('#ml-title').textContent = 'Modifier le repas';
      $('#ml-del').hidden = false;
    });
    $('#ml-to-rec').addEventListener('click', () => {
      const f = mealFields(); if (!f) return;
      const rid = uid();
      mealEdit.recette = rid; f.recette = rid;
      commit([
        { op: 'upsert', t: 'r', id: rid, f: { nom: f.titre, ingredients: f.ingredients, portions: '', etapes: '', lien: '' }, l: `Recette ajoutée : ${f.titre}` },
        { op: 'upsert', t: 'm', id: mealEdit.id, f, l: `Repas ${mealEdit.isNew ? 'ajouté' : 'modifié'} : ${f.titre} (${shortDay(f.date)}, ${MOMENT_LABEL[f.moment].toLowerCase()})` }
      ]);
      mealEdit.isNew = false;
      $('#ml-to-rec').hidden = true;
      $('#ml-del').hidden = false;
      toast('Recette enregistrée dans « Recettes » 📖');
    });
    $('#ml-del').addEventListener('click', () => {
      if (!mealEdit) return;
      if (!mealDelArmed) { mealDelArmed = true; $('#ml-del').textContent = 'Confirmer la suppression'; $('#ml-del').classList.add('armed'); return; }
      const m = repas.find(x => x.id === mealEdit.id);
      commit([{ op: 'delete', t: 'm', id: mealEdit.id, l: `Repas supprimé : ${m ? m.titre : ''}` }]);
      toast('Repas supprimé'); closeMeal();
    });

    // Fiche recette
    document.querySelectorAll('#sheet-rec [data-close]').forEach(el => el.addEventListener('click', closeRec));
    $('#rc-lien').addEventListener('input', updateRecLink);
    $('#rc-save').addEventListener('click', () => {
      const f = recFields(); if (!f) return;
      saveRec(f); toast(`Recette « ${f.nom} » enregistrée`); closeRec();
    });
    $('#rc-plan').addEventListener('click', () => {
      const f = recFields(); if (!f) return;
      saveRec(f);
      const id = recEdit.id;
      closeRec();
      planRecipe(Object.assign({ id }, f));
    });
    $('#rc-missing').addEventListener('click', () => {
      const f = recFields(); if (!f) return;
      saveRec(f);
      addMissing(f.ingredients.map(x => ({ n: x.n, q: x.q, titre: f.nom })));
      recIng.render();
      $('#rc-del').hidden = false;
    });
    $('#rc-del').addEventListener('click', () => {
      if (!recEdit) return;
      if (!recDelArmed) { recDelArmed = true; $('#rc-del').textContent = 'Confirmer la suppression'; $('#rc-del').classList.add('armed'); return; }
      const r = recettes.find(x => x.id === recEdit.id);
      commit([{ op: 'delete', t: 'r', id: recEdit.id, l: `Recette supprimée : ${r ? r.nom : ''}` }]);
      toast('Recette supprimée'); closeRec();
    });
  }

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
      if (handleMealAct(b)) return;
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
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (!$('#sheet').hidden) closeSheet();
      if (!$('#sheet-meal').hidden) closeMeal();
      if (!$('#sheet-rec').hidden) closeRec();
    });
    bindMeals();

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
    showView(VIEWS.includes(view) ? view : 'courses');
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
