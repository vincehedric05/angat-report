'use strict';

const AGENCIES = ['MDRRMO', 'Fire', 'Police', 'Health'];
const TYPES = {
  fire: '🔥 Fire', accident: '🚗 Accident', flood: '🌊 Flood', landslide: '⛰️ Landslide',
  medical: '🚑 Medical', crime: '🚨 Crime', other: '⚠️ Other',
};
const TABS = [
  { key: 'new', label: 'New', statuses: ['pending'] },
  { key: 'active', label: 'In progress', statuses: ['verified', 'responding'] },
  { key: 'closed', label: 'Closed', statuses: ['resolved', 'rejected'] },
];
// the same steps as the responder panel in the app
const NEXT = {
  pending: [['verified', 'Verify'], ['rejected', 'Reject']],
  verified: [['responding', 'Mark as responding'], ['resolved', 'Resolve']],
  responding: [['resolved', 'Resolve']],
  resolved: [['pending', 'Reopen']],
  rejected: [['pending', 'Reopen']],
};
const ROLE_LABEL = { admin: 'Overall admin', department_admin: 'Department admin', responder: 'Responder' };
const COLUMNS =
  'id,type,description,lat,lng,status,created_at,photo_path,location_source,accuracy_m,channel,' +
  'assigned_agency,reporter_name,reporter_phone,reporter_barangay';
const LIST_LIMIT = 100;
const REFRESH_MS = 30000;

const root = document.getElementById('app');
const config = window.DASHBOARD_CONFIG;
let db;
let me = null; // { id, name, role, agency, overall }
let timer;
let view = 0; // goes up on every screen change, so late answers for an old screen are dropped

// ---------- helpers ----------

// Builds an element. Text is always added as text, never as HTML, because
// report descriptions come from anonymous people.
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  fill(el, ...children);
  return el;
}

// Replaces what is inside an element. Empty and false entries are skipped.
function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false && c !== ''));
}

const dateTime = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});
const when = iso => (iso ? dateTime.format(new Date(iso)) : '');
const chip = (text, state) => h('span', { class: 'chip', 'data-s': state }, text);
const message = (text, bad) => h('p', { class: bad ? 'msg err' : 'msg', role: bad ? 'alert' : 'status' }, text);
const option = (value, label) => h('option', { value }, label);
const select = (value, options, props) => {
  const el = h('select', props, options);
  el.value = value;
  return el;
};

function configProblem() {
  const url = config?.SUPABASE_URL ?? '';
  const key = String(config?.SUPABASE_ANON_KEY ?? '').trim();
  if (!config) return 'config.js is missing or has a typing mistake. Copy config.example.js to config.js and fill it in.';
  if (!/^https?:\/\//.test(url) || url.includes('YOUR-PROJECT') || !key || key === 'YOUR-ANON-KEY') {
    return 'Open config.js and fill in the Supabase URL and the anon key.';
  }
  let role = '';
  try {
    role = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).role;
  } catch { /* the newer publishable keys are not tokens */ }
  if (role === 'service_role' || key.startsWith('sb_secret_')) {
    return 'config.js holds the secret server key. Remove it now and use the anon (or publishable) key instead.';
  }
  return '';
}

// ---------- start and login ----------

async function start() {
  const problem = configProblem();
  if (problem) {
    root.replaceChildren(h('div', { class: 'login' }, h('h1', null, 'Angat Watch dashboard'), message(problem, true)));
    return;
  }
  db = window.supabase.createClient(config.SUPABASE_URL.trim(), config.SUPABASE_ANON_KEY.trim(), {
    // closing the tab logs the person out, for shared office computers
    auth: { storage: window.sessionStorage, detectSessionInUrl: false },
  });
  db.auth.onAuthStateChange(event => {
    if (event === 'SIGNED_OUT' && me) setTimeout(() => showLogin('You have been logged out.'), 0);
  });
  const { data } = await db.auth.getSession();
  if (data.session) await enter(data.session.user);
  else showLogin();
}

function showLogin(note = '') {
  me = null;
  view++;
  clearInterval(timer);
  document.title = 'Angat Watch dashboard';
  const email = h('input', { type: 'email', autocomplete: 'username', required: true });
  const password = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const button = h('button', { class: 'main' }, 'Log in');
  const out = h('div', null, note && message(note, true));
  root.replaceChildren(h('form', {
    class: 'login',
    onsubmit: async e => {
      e.preventDefault();
      button.disabled = true;
      out.replaceChildren();
      const { data, error } = await db.auth.signInWithPassword({ email: email.value.trim(), password: password.value });
      if (error) {
        const wrong = error.code === 'invalid_credentials';
        const off = error.code === 'user_banned';
        out.replaceChildren(message(
          wrong ? 'Wrong email or password.' : off ? 'This account is disabled.' : 'Could not log in: ' + error.message, true));
        button.disabled = false;
        return;
      }
      await enter(data.user);
    },
  },
  h('h1', null, 'Angat Watch dashboard'), h('p', { class: 'muted' }, 'For staff only'), out,
  h('label', null, 'Email', email), h('label', null, 'Password', password), button));
}

async function enter(user) {
  // the database decides who is the overall admin; the page only follows it
  const [profile, admin] = await Promise.all([
    db.from('profiles').select('role, agency, display_name').eq('id', user.id).maybeSingle(),
    db.rpc('is_admin'),
  ]);
  const failed = profile.error || admin.error;
  const p = profile.data;
  if (failed || !p || !['admin', 'responder'].includes(p.role)) {
    await db.auth.signOut({ scope: 'local' });
    showLogin(failed ? 'Could not check your account: ' + failed.message : 'This account is not set up as staff.');
    return;
  }
  me = { id: user.id, name: p.display_name || user.email, role: p.role, agency: p.agency, overall: admin.data === true };
  showReports();
}

function shell(current, ...content) {
  view++;
  clearInterval(timer);
  const role = me.overall ? 'Overall admin' : `${me.agency || 'No department'} ${me.role === 'admin' ? 'admin' : 'responder'}`;
  const tab = (key, label, open) =>
    h('button', { 'aria-current': current === key ? 'page' : null, onclick: open }, label);
  root.replaceChildren(
    h('header', null,
      h('h1', null, 'Angat Watch'),
      h('nav', null, tab('reports', 'Reports', showReports), me.role === 'admin' && tab('staff', 'Staff', showStaff)),
      h('div', { class: 'who' }, h('div', null, me.name), h('div', null, role)),
      h('button', { class: 'out', onclick: async () => { me = null; await db.auth.signOut({ scope: 'local' }); showLogin(); } }, 'Log out')),
    h('main', null, content));
  return view;
}

// ---------- reports ----------

function showReports() {
  let tab = TABS[0];
  let rows = [];
  let open = null; // the report on the right
  let request = 0;
  let busy = false;

  const tabs = h('div', { class: 'tabs' });
  const counts = {};
  const tabButtons = TABS.map(t => {
    counts[t.key] = h('b', null, '–');
    return h('button', { onclick: () => { tab = t; close(); load(); } }, counts[t.key], t.label);
  });
  tabs.append(...tabButtons);
  const type = select('', [option('', 'All types'), Object.entries(TYPES).map(([k, v]) => option(k, v))],
    { 'aria-label': 'Type', onchange: () => { close(); load(); } });
  const agency = select('', [option('', 'All departments'), AGENCIES.map(a => option(a, a))],
    { 'aria-label': 'Department', onchange: () => { close(); load(); } });
  const updated = h('span', { class: 'muted' });
  const notice = h('div');
  const list = h('div', { class: 'list' }, h('div', { class: 'empty' }, 'Loading…'));
  const panel = h('section', { class: 'panel', 'aria-label': 'Report details', hidden: true });
  const split = h('div', { class: 'split' }, list, panel);
  const screen = shell('reports', tabs,
    h('div', { class: 'bar' }, type, me.overall && agency, h('button', { onclick: () => load() }, 'Refresh'), updated),
    notice, split);

  const filtered = query => {
    if (type.value) query = query.eq('type', type.value);
    if (agency.value) query = query.eq('assigned_agency', agency.value);
    return query;
  };

  async function load() {
    const mine = ++request;
    tabButtons.forEach((b, i) => b.setAttribute('aria-pressed', TABS[i] === tab));
    const [result, ...totals] = await Promise.all([
      filtered(db.from('reports').select(COLUMNS).in('status', tab.statuses))
        .order('created_at', { ascending: false }).limit(LIST_LIMIT),
      ...TABS.map(t => filtered(db.from('reports').select('id', { count: 'exact', head: true }).in('status', t.statuses))),
    ]);
    if (screen !== view || mine !== request) return;
    if (result.error) {
      // keep the old list on screen, but say clearly that it is old
      notice.replaceChildren(message('Could not load the reports, so this list may be out of date: ' + result.error.message, true));
      if (!rows.length) list.replaceChildren(h('div', { class: 'empty' }, 'Not loaded.'));
      return;
    }
    if (notice.querySelector('.err')) notice.replaceChildren();
    rows = result.data;
    TABS.forEach((t, i) => { counts[t.key].textContent = totals[i].error ? '–' : totals[i].count; });
    document.title = (totals[0].count ? `(${totals[0].count}) ` : '') + 'Angat Watch dashboard';
    const total = totals[TABS.indexOf(tab)].count;
    updated.textContent = (total > rows.length ? `Showing the newest ${rows.length} of ${total}. ` : '') +
      'Updated ' + new Date().toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila' });
    drawList();
    if (open && !busy) await recheck();
  }

  function drawList() {
    const focused = list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    list.replaceChildren(...(rows.length ? rows.map(r => h('button', {
      class: 'item', 'data-id': r.id, 'aria-pressed': String(open?.id === r.id), onclick: () => show(r),
    },
    h('span', { class: 'top' }, h('b', null, TYPES[r.type] ?? r.type), chip(r.status, r.status)),
    h('span', { class: 'text' }, r.description || 'No description'),
    h('span', { class: 'muted' }, [when(r.created_at), r.assigned_agency ?? 'No department', r.photo_path && 'Photo'].filter(Boolean).join(' · ')),
    )) : [h('div', { class: 'empty' }, 'No reports here.')]));
    if (focused) list.querySelector(`[data-id="${focused}"]`)?.focus();
  }

  function close() {
    open = null;
    panel.hidden = true;
    split.classList.remove('open');
    notice.replaceChildren();
  }

  // someone else may have changed the open report
  async function recheck() {
    const id = open.id;
    const { data, error } = await db.from('reports').select(COLUMNS).eq('id', id).maybeSingle();
    if (error || screen !== view || open?.id !== id || busy) return;
    if (!data) {
      close();
      drawList();
      notice.replaceChildren(message('The report you had open now belongs to another department.'));
    } else if (['status', 'assigned_agency', 'photo_path'].some(k => data[k] !== open[k])) {
      show(data, panel.querySelector('textarea')?.value);
    }
  }

  async function show(r, note = '') {
    open = r;
    notice.replaceChildren();
    split.classList.add('open');
    list.querySelectorAll('.item').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.id === r.id)));

    const out = h('div');
    const photo = h('div');
    const history = h('div', { class: 'muted' }, 'Loading…');
    const noteBox = h('textarea', { rows: 2, maxlength: 300, value: note });
    const target = select('', [option('', 'Forward to…'), AGENCIES.filter(a => a !== r.assigned_agency).map(a => option(a, a))],
      { 'aria-label': 'Forward to department' });
    const closed = r.status === 'resolved' || r.status === 'rejected';
    const phone = (r.reporter_phone ?? '').replace(/[^+0-9]/g, '');

    // one action at a time; the answer is written into the record
    const act = async work => {
      if (busy) return;
      busy = true;
      panel.querySelectorAll('button').forEach(b => { b.disabled = true; });
      out.replaceChildren();
      let problem;
      try { problem = await work(); } catch (e) { problem = e.message; }
      busy = false;
      if (screen !== view) return;
      panel.querySelectorAll('button').forEach(b => { b.disabled = false; });
      if (problem) out.replaceChildren(message(problem, true));
    };

    const setStatus = status => act(async () => {
      const now = new Date().toISOString();
      const patch = { status };
      if (status === 'verified') Object.assign(patch, { verified_by: me.id, verified_at: now });
      if (status === 'resolved') patch.resolved_at = now;
      if (status === 'pending') Object.assign(patch, { verified_at: null, resolved_at: null });
      // only if the status is still the one on screen
      const { data, error } = await db.from('reports').update(patch).eq('id', r.id).eq('status', r.status).select(COLUMNS);
      if (error) return 'Could not update the report: ' + error.message;
      if (!data.length) {
        load();
        return 'Nothing was changed, because someone else updated this report first.';
      }
      const { error: logError } = await db.from('responses').insert({
        report_id: r.id, user_id: me.id, action: status === 'pending' ? 'reopened' : status,
        agency: me.agency || null, note: noteBox.value.trim() || null,
      });
      if (screen !== view) return;
      await show(data[0]);
      notice.replaceChildren(logError
        ? message('The status was saved, but the history entry was not: ' + logError.message, true)
        : message(`Report marked as ${status}.`));
      if (!logError) load();
    });

    const forward = () => act(async () => {
      if (!target.value) return 'Choose a department to forward to.';
      if (!noteBox.value.trim()) return 'Add a note that says why you are forwarding this report.';
      const to = target.value;
      const { error } = await db.rpc('forward_report', { p_report_id: r.id, p_agency: to, p_note: noteBox.value.trim() });
      if (error) return 'Could not forward the report: ' + error.message;
      if (screen !== view) return;
      close();
      notice.replaceChildren(message(`Report forwarded to ${to}.`));
      load();
    });

    fill(panel,
      h('button', { class: 'back', onclick: close }, '← Back to the list'),
      h('div', { class: 'top' }, h('h2', null, TYPES[r.type] ?? r.type), chip(r.status, r.status)),
      h('p', { class: 'desc' }, r.description || 'No description'),
      photo,
      h('dl', null,
        h('dt', null, 'Received'), h('dd', null, when(r.created_at)),
        h('dt', null, 'Department'), h('dd', null, r.assigned_agency ?? 'None'),
        h('dt', null, 'Location'), h('dd', null,
          h('a', { href: `https://www.google.com/maps?q=${Number(r.lat)},${Number(r.lng)}`, target: '_blank', rel: 'noopener noreferrer' }, 'Open in Google Maps'),
          h('div', { class: 'muted' }, r.location_source === 'gps' ? (r.accuracy_m === null ? 'GPS' : `GPS, within ${r.accuracy_m} m`) : 'Set by hand on the map')),
        h('dt', null, 'Reporter'), h('dd', null,
          [r.reporter_name, r.reporter_barangay].filter(Boolean).join(', ') || (phone ? 'No name' : 'Anonymous'),
          phone && h('div', null, h('a', { href: 'tel:' + phone }, r.reporter_phone)))),
      h('h3', null, 'Update'),
      out,
      h('label', null, 'Note for the record (required to forward)', noteBox),
      h('div', { class: 'row' }, (NEXT[r.status] ?? []).map(([status, label], i) =>
        h('button', { class: status === 'rejected' ? 'danger' : i === 0 ? 'main' : '', onclick: () => setStatus(status) }, label))),
      !closed && h('div', { class: 'row' }, target, h('button', { onclick: forward }, 'Forward')),
      h('h3', null, 'History'), history);
    panel.hidden = false;
    if (panel.getBoundingClientRect().top < 0) panel.scrollIntoView();

    const [record, link] = await Promise.all([
      db.from('responses').select('action, agency, note, created_at, profiles(display_name)')
        .eq('report_id', r.id).order('created_at'),
      r.photo_path ? db.storage.from('report-photos').createSignedUrl(r.photo_path, 300) : null,
    ]);
    if (record.error) history.textContent = 'Could not load the history.';
    else if (!record.data.length) history.textContent = 'Nothing yet.';
    else {
      history.replaceChildren(h('ul', { class: 'hist' }, record.data.map(x => h('li', null,
        h('b', null, x.action === 'assigned' ? `forwarded to ${x.agency}` : x.action),
        ` by ${x.profiles?.display_name || 'staff'}, ${when(x.created_at)}`,
        x.note && h('div', null, x.note)))));
    }
    if (link?.error) photo.append(h('p', { class: 'muted' }, 'Could not open the photo.'));
    else if (link) photo.append(h('img', { src: link.data.signedUrl, alt: 'Photo sent with the report' }));
  }

  load();
  timer = setInterval(() => { if (!document.hidden && !busy) load(); }, REFRESH_MS);
}

// ---------- staff accounts (admins only; the admin-users function checks again) ----------

async function callStaff(body) {
  const { data, error } = await db.functions.invoke('admin-users', { body });
  if (!error) return data;
  let text = error.message;
  try { text = (await error.context.json()).error || text; } catch { /* no readable answer */ }
  if (text === 'Choose a role' && body.role === 'department_admin') {
    text = 'The live admin-users function does not know department admins yet. Deploy the new version first.';
  }
  throw new Error(text);
}

function showStaff() {
  const notice = h('div');
  const list = h('div', { class: 'list' }, h('div', { class: 'empty' }, 'Loading…'));
  const panel = h('section', { class: 'panel', 'aria-label': 'Staff account', hidden: true });
  const split = h('div', { class: 'split' }, list, panel);
  const screen = shell('staff',
    h('div', { class: 'bar' }, h('button', { class: 'main', onclick: () => edit(null) }, 'Add staff account')), notice, split);

  // an admin with a department is a department admin, whichever function version answers
  const roleOf = u => (u.role === 'admin' && u.agency ? 'department_admin' : u.role);
  const isOff = u => !!u.banned_until && new Date(u.banned_until) > new Date();

  function close() {
    panel.hidden = true;
    split.classList.remove('open');
  }

  async function load() {
    try {
      const { users } = await callStaff({ action: 'list' });
      if (screen !== view) return;
      users.sort((a, b) => (a.display_name || a.email || '').localeCompare(b.display_name || b.email || ''));
      list.replaceChildren(...users.map(u => h('button', { class: 'item', onclick: () => edit(u) },
        h('span', { class: 'top' }, h('b', null, u.display_name || u.email), isOff(u) && chip('disabled', 'disabled')),
        h('span', { class: 'text' }, [ROLE_LABEL[roleOf(u)] ?? 'No staff role', u.agency, u.position].filter(Boolean).join(' · ')),
        h('span', { class: 'muted' }, `${u.email ?? ''} · ${u.last_sign_in_at ? 'last login ' + when(u.last_sign_in_at) : 'never logged in'}`))));
      if (!users.length) list.append(h('div', { class: 'empty' }, 'No accounts yet.'));
    } catch (e) {
      if (screen === view) list.replaceChildren(message('Could not load the accounts: ' + e.message, true));
    }
  }

  function edit(u) {
    notice.replaceChildren();
    split.classList.add('open');
    const self = u?.id === me.id;
    const was = u ? roleOf(u) : 'responder';
    // a department admin may change only the responders of their own department
    const locked = !!u && !me.overall && was !== 'responder';

    const roles = ['responder'];
    if (me.overall) {
      if (config.DEPARTMENT_ADMINS === true || was === 'department_admin') roles.push('department_admin');
      roles.push('admin');
    }
    const out = h('div');
    const email = h('input', { type: 'email', required: true, autocomplete: 'off' });
    const password = h('input', { type: 'password', minlength: 8, required: true, autocomplete: 'new-password' });
    const name = h('input', { maxlength: 80, required: true, value: u?.display_name ?? '' });
    const position = h('input', { maxlength: 60, value: u?.position ?? '' });
    const phone = h('input', { type: 'tel', maxlength: 20, value: u?.phone ?? '' });
    const role = select(roles.includes(was) ? was : '',
      [option('', 'Choose a role'), roles.map(r => option(r, ROLE_LABEL[r]))], { required: true });
    const agency = select(me.overall ? (u?.agency ?? '') : me.agency,
      [option('', 'Choose a department'), (me.overall ? AGENCIES : [me.agency]).map(a => option(a, a))], { required: true });
    const agencyLabel = h('label', null, 'Department', agency);
    const syncAgency = () => {
      agencyLabel.hidden = role.value === 'admin';
      agency.required = role.value !== 'admin';
    };
    role.addEventListener('change', syncAgency);
    syncAgency();

    const send = async (body, done) => {
      const buttons = panel.querySelectorAll('button');
      buttons.forEach(b => { b.disabled = true; });
      out.replaceChildren();
      try {
        await callStaff(body);
        if (screen !== view) return;
        close();
        notice.replaceChildren(message(done));
        load();
      } catch (e) {
        out.replaceChildren(message(e.message, true));
        buttons.forEach(b => { b.disabled = false; });
      }
    };

    const save = e => {
      e.preventDefault();
      if (role.value === 'admin' && was !== 'admin' &&
          !confirm('An overall admin sees every report and manages every account. Give this person that access?')) return;
      const body = {
        action: u ? 'update' : 'create', role: role.value, agency: role.value === 'admin' ? '' : agency.value,
        display_name: name.value.trim(), position: position.value.trim(), phone: phone.value.trim(),
      };
      if (u) body.id = u.id;
      else Object.assign(body, { email: email.value.trim(), password: password.value });
      send(body, u ? 'Changes saved.' : 'Account created. Give the person their email and password yourself.');
    };

    fill(panel,
      h('button', { class: 'back', onclick: close }, '← Back to the list'),
      h('h2', null, u ? u.display_name || u.email : 'Add staff account'),
      u && h('p', { class: 'muted' }, u.email),
      out,
      locked && h('p', { class: 'msg' }, 'Only the overall admin can change this account.'),
      !locked && h('form', { onsubmit: save },
        !u && h('label', null, 'Email', email),
        !u && h('label', null, 'Password (at least 8 characters)', password),
        h('label', null, 'Full name', name),
        h('label', null, 'Role', role),
        agencyLabel,
        h('label', null, 'Position (optional)', position),
        h('label', null, 'Phone (optional)', phone),
        h('div', { class: 'row' }, h('button', { class: 'main' }, u ? 'Save changes' : 'Create account'))),
      u && (!locked || self) && h('form', {
        onsubmit: e => { e.preventDefault(); send({ action: 'set_password', id: u.id, password: password.value }, 'Password changed.'); },
      }, h('h3', null, 'New password'), h('label', null, 'At least 8 characters', password),
      h('div', { class: 'row' }, h('button', null, 'Change password'))),
      u && !locked && !self && h('div', null, h('h3', null, 'Access'), h('div', { class: 'row' },
        h('button', {
          class: isOff(u) ? '' : 'danger',
          onclick: () => send({ action: 'set_active', id: u.id, active: isOff(u) }, isOff(u) ? 'Account enabled.' : 'Account disabled.'),
        }, isOff(u) ? 'Enable account' : 'Disable account'))));
    panel.hidden = false;
    if (panel.getBoundingClientRect().top < 0) panel.scrollIntoView();
  }

  load();
}

start();
