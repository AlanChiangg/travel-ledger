/* 出國記帳・共用帳本後台（Google Apps Script）

   用法：在 Google 雲端硬碟新增一份試算表 → 擴充功能 → Apps Script → 把這整個檔案貼進去取代原本內容 → 儲存
         → 部署 → 新增部署作業 → 類型選「網頁應用程式」，執行身分「我」，存取權「所有人」→ 部署，複製網址。
   安全：第一次從記帳網頁「和旅伴共用」時，網頁會設定一組旅伴代碼存在這裡；之後沒有代碼就讀不到、也寫不進任何資料。
         代碼放在「專案設定 → 指令碼屬性」的 CODE，刪掉它就能重新設定。
   試算表：「帳目」每列一筆（最後一欄是網頁用的原始資料，請在網頁上修改，手改那欄以外的欄位不會被讀回去）；
           「紀錄」記下每次是誰、什麼時間、改了什麼；「設定」是帳本名稱、成員和匯率。 */

var E_SHEET = '帳目', M_SHEET = '設定', LOG_SHEET = '紀錄';
var E_HEAD = ['id', '日期', '項目', '金額', '幣別', '分類', '付款方式', '誰先付', '分給誰', '備註', '建立者', '建立時間', '最後修改者', '最後修改時間', '已刪除', '原始資料（請勿手改）', '已給的人'];
var LOG_HEAD = ['時間', '誰', '動作', '項目', '內容'];
var CATS = { food: '餐飲', move: '交通', stay: '住宿', shop: '購物', fun: '門票娛樂', gift: '伴手禮', other: '其他' };
var PAYS = { cash: '現金', card: '信用卡', ic: '交通卡', mobile: '行動支付', other: '其他' };
var LOG_RETURN = 80;

function doGet() { return out_({ ok: true, app: 'travel-ledger' }); }

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (x) { return out_({ ok: false, err: 'bad' }); }
  var props = PropertiesService.getScriptProperties();
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var code = props.getProperty('CODE');
    var k = String(req.k || '');
    if (!code) {
      if (req.op !== 'create' || k.length < 6) return out_({ ok: false, err: 'notset' });
      props.setProperty('CODE', k);
      code = k;
      setup_();
      props.setProperty('OWNER', clip_(req.who, 20));
    }
    if (k !== code) return out_({ ok: false, err: 'code' });
    var who = clip_(req.who, 20) || '？', owner = owner_(props);
    if (req.op === 'rename') {
      var bad = rename_(req, who, owner, props);
      if (bad) return out_({ ok: false, err: bad });
      if (who === clip_(req.from, 20)) who = clip_(req.to, 20);
      owner = owner_(props);
    }
    if (req.meta) saveMeta_(req.meta, who, props, owner);
    if (Array.isArray(req.ops) && req.ops.length) applyOps_(req.ops.slice(0, 500), who);
    var st = state_(props);
    st.owner = owner;
    st.rn = parse_(props.getProperty('RENAMES')) || {};
    st.taken = taken_(props, who, clip_(req.dev, 40), st.meta);
    st.ok = true;
    return out_(st);
  } finally {
    lock.releaseLock();
  }
}

/* ---------- 讀取 ---------- */
function state_(props) {
  var meta = readMeta_(props);
  var entries = [];
  rows_(E_SHEET).forEach(function (r) {
    var x = parse_(r[15]);
    if (x && !x.del) entries.push(x);
  });
  var log = [], lr = rows_(LOG_SHEET);
  for (var i = lr.length - 1; i >= 0 && log.length < LOG_RETURN; i--) {
    log.push({ t: lr[i][0] instanceof Date ? lr[i][0].getTime() : +new Date(lr[i][0]) || 0, who: String(lr[i][1]), act: String(lr[i][2]), name: String(lr[i][3]), d: String(lr[i][4]) });
  }
  return { meta: meta, entries: entries, log: log, now: Date.now() };
}

/* 建立帳本的人：只有他能刪除名字。舊帳本沒記錄的話，用紀錄分頁第一筆的人 */
function owner_(props) {
  var o = props.getProperty('OWNER');
  if (o) return o;
  var lr = rows_(LOG_SHEET);
  o = lr.length ? String(lr[0][1]) : '';
  if (o) props.setProperty('OWNER', o);
  return o;
}

/* 哪些名字已經有人選了：記下每個名字用過的裝置（每支手機、每個 App 各一個代號）。
   回傳「被別的裝置選走」的名字，加入時就不會重複選到 */
function taken_(props, who, dev, meta) {
  var raw = props.getProperty('SEEN'), seen = parse_(raw) || {}, ch = !raw;
  if (!raw) rows_(LOG_SHEET).forEach(function (r) { var n = String(r[1]); if (n && n !== '？' && !seen[n]) seen[n] = ['?']; });
  var names = (meta.members || []).map(function (p) { return p.n; });
  Object.keys(seen).forEach(function (n) { if (names.indexOf(n) < 0) { delete seen[n]; ch = true; } });
  if (dev && who !== '？' && names.indexOf(who) >= 0) {
    var a = (seen[who] || []).filter(function (d) { return d !== '?'; });
    if (a.indexOf(dev) < 0) { a.push(dev); if (a.length > 8) a = a.slice(-8); seen[who] = a; ch = true; }
    else if ((seen[who] || []).indexOf('?') >= 0) { seen[who] = a; ch = true; }
  }
  if (ch) props.setProperty('SEEN', JSON.stringify(seen));
  return Object.keys(seen).filter(function (n) { return !dev || seen[n].indexOf(dev) < 0; });
}

/* 改名字：自己可以改自己的，建立帳本的人可以改任何人的。帳目裡的誰付、分給誰、已給、新增者都跟著改 */
function rename_(req, who, owner, props) {
  var from = clip_(req.from, 20), to = clip_(req.to, 20);
  if (!from || !to || from === to) return 'bad';
  if (who !== from && who !== owner) return 'perm';
  var m = readMeta_(props), names = (m.members || []).map(function (p) { return p.n; });
  if (names.indexOf(from) < 0) return 'none';
  if (names.indexOf(to) >= 0) return 'dup';
  m.members.forEach(function (p) { if (p.n === from) p.n = to; });
  m.u = Date.now();
  props.setProperty('META', JSON.stringify(m));
  writeMetaSheet_(m, who === from ? to : who);
  var sh = sheet_(E_SHEET), data = rows_(E_SHEET);
  var rk = function (o) { if (o && o[from] != null) { o[to] = o[from]; delete o[from]; } };
  data.forEach(function (r, i) {
    var x = parse_(r[15]); if (!x) return;
    var before = JSON.stringify(x);
    ['by', 'cb', 'ub'].forEach(function (k) { if (x[k] === from) x[k] = to; });
    if (x.sp) { if (Array.isArray(x.sp.w)) x.sp.w = x.sp.w.map(function (n) { return n === from ? to : n; }); rk(x.sp.a); }
    rk(x.pd);
    if (JSON.stringify(x) !== before) { var row = toRow_(x); sh.getRange(i + 2, 1, 1, row.length).setValues([row]); }
  });
  var seen = parse_(props.getProperty('SEEN'));
  if (seen && seen[from]) { seen[to] = seen[from]; delete seen[from]; props.setProperty('SEEN', JSON.stringify(seen)); }
  if (owner === from) props.setProperty('OWNER', to);
  /* 記下改名，同一個人的其他手機下次同步時跟著換成新名字 */
  var rn = parse_(props.getProperty('RENAMES')) || {};
  Object.keys(rn).forEach(function (k) { if (rn[k] === from) rn[k] = to; });
  rn[from] = to; delete rn[to];
  props.setProperty('RENAMES', JSON.stringify(rn));
  log_(who === from ? to : who, '改名字', from + ' → ' + to, '');
  return '';
}

function readMeta_(props) {
  return parse_(props.getProperty('META')) || { name: '', main: 'VND', start: '', end: '', members: [], rates: {}, u: 0 };
}

/* ---------- 帳本設定 ---------- */
function saveMeta_(m, who, props, owner) {
  var cur = readMeta_(props), before = JSON.stringify(cur), ch = [];
  if (+m.u > (+cur.u || 0)) {
    var nm = clip_(m.name, 30) || cur.name;
    if (nm !== cur.name) ch.push('名稱「' + nm + '」');
    cur.name = nm;
    if (/^[A-Z]{3}$/.test(m.main)) cur.main = m.main;
    cur.start = /^\d{4}-\d{2}-\d{2}$/.test(m.start) ? m.start : '';
    cur.end = /^\d{4}-\d{2}-\d{2}$/.test(m.end) ? m.end : '';
    if (Array.isArray(m.members)) {
      var seen = {}, ms = [];
      m.members.forEach(function (p) {
        var n = clip_(p && p.n, 20);
        if (n && !seen[n] && ms.length < 30) { seen[n] = 1; ms.push({ n: n, a: clip_(p.a, 8) }); }
      });
      var oldN = (cur.members || []).map(function (p) { return p.n; });
      var add = ms.filter(function (p) { return oldN.indexOf(p.n) < 0; }).map(function (p) { return p.n; });
      var gone = oldN.filter(function (n) { return !seen[n]; });
      /* 只有建立帳本的人能刪除名字；其他人的手機名單比較舊時也不會把名字弄丟 */
      if (gone.length && who !== owner) {
        (cur.members || []).forEach(function (p) { if (gone.indexOf(p.n) >= 0) ms.push(p); });
        gone = [];
      }
      if (add.length) ch.push('加入成員 ' + add.join('、'));
      if (gone.length) ch.push('移除成員 ' + gone.join('、'));
      cur.members = ms;
    }
    cur.u = +m.u;
  }
  /* 匯率：每個幣別各自保留最新設定的 */
  cur.rates = cur.rates || {};
  Object.keys(m.rates || {}).forEach(function (c) {
    var r = m.rates[c];
    if (!/^[A-Z]{3}$/.test(c) || !r || !(+r.r > 0)) return;
    var o = cur.rates[c], man = r.src === 'manual', oman = o && o.src === 'manual';
    /* 手動填的匯率優先：自動匯率蓋不掉手動的；同一種來源就留比較新的 */
    if (!o || (man && !oman) || (man === oman && +r.t > (+o.t || 0))) {
      cur.rates[c] = { r: +r.r, src: r.src === 'manual' ? 'manual' : 'auto', t: +r.t || 0 };
      if (r.src === 'manual') ch.push(c + ' 匯率改成 ' + (+r.r));
    }
  });
  if (JSON.stringify(cur) === before) return;
  props.setProperty('META', JSON.stringify(cur));
  writeMetaSheet_(cur, who);
  if (ch.length) log_(who, '帳本設定', cur.name, ch.join('；'));
}

function writeMetaSheet_(m, who) {
  var sh = sheet_(M_SHEET);
  var vals = [
    ['項目', '內容'],
    ['帳本名稱', m.name],
    ['主要幣別', m.main],
    ['開始日期', m.start],
    ['結束日期', m.end],
    ['成員', (m.members || []).map(function (p) { return (p.a ? p.a + ' ' : '') + p.n; }).join('、')],
    ['匯率（1 單位 = 幾台幣）', Object.keys(m.rates || {}).map(function (c) { return c + ' ' + m.rates[c].r; }).join('、')],
    ['最後修改', who + '・' + stamp_(new Date())],
    ['說明', '這裡只是顯示用，請在記帳網頁上修改。']
  ];
  sh.clearContents();
  sh.getRange(1, 1, vals.length, 2).setNumberFormat('@').setValues(vals);
}

/* ---------- 帳目 ---------- */
function applyOps_(ops, who) {
  var sh = sheet_(E_SHEET), data = rows_(E_SHEET), idx = {}, now = Date.now();
  if (sh.getLastRow() > 0 && sh.getLastColumn() < E_HEAD.length) sh.getRange(1, 1, 1, E_HEAD.length).setValues([E_HEAD]);
  data.forEach(function (r, i) { idx[String(r[0])] = i; });
  ops.forEach(function (raw) {
    var x = clean_(raw);
    if (!x) return;
    var i = idx[x.id], old = i == null ? null : parse_(data[i][15]);
    /* 「誰已經給了」只有新增這筆的人能改（舊資料沒記錄就看先付的人）。
       別人修改這筆時保留試算表裡的已給；新增的人標記已給時，就算別人剛改過其他欄位，也只把已給併進去，不會互相蓋掉 */
    var cb = old ? (old.cb || old.by) : who;
    if (old && !(x.u > (+old.u || 0))) {
      if (who !== cb || old.del || JSON.stringify(old.pd || {}) === JSON.stringify(x.pd || {})) return; /* 別人改得比較新，保留別人的 */
      var y = JSON.parse(JSON.stringify(old)); y.pd = x.pd; y.ub = who; y.ut = now; x = y;
    } else if (old && who !== cb) x.pd = old.pd || {};
    if (!old && x.del) return;
    x.cb = old ? old.cb : who;
    x.ct = old ? old.ct : now;
    x.ub = who;
    x.ut = now;
    var row = toRow_(x);
    if (i == null) {
      sh.appendRow(row);
      idx[x.id] = data.length;
      data.push(row);
      log_(who, '新增', label_(x), summary_(x));
    } else {
      sh.getRange(i + 2, 1, 1, row.length).setValues([row]);
      data[i] = row;
      if (x.del && !old.del) log_(who, '刪除', label_(old), summary_(old));
      else if (!x.del && old.del) log_(who, '復原', label_(x), summary_(x));
      else if (!x.del) { var d = diff_(old, x); if (d) log_(who, '修改', label_(x), d); }
    }
  });
}

function clean_(x) {
  if (!x || typeof x.id !== 'string' || !/^[\w-]{4,40}$/.test(x.id)) return null;
  var y = {
    id: x.id, amt: +x.amt, cur: String(x.cur || ''), name: clip_(x.name, 40), cat: CATS[x.cat] ? x.cat : 'other', pay: PAYS[x.pay] ? x.pay : 'other',
    date: String(x.date || ''), note: clip_(x.note, 200), by: clip_(x.by, 20), sp: cleanSplit_(x.sp), pd: cleanPd_(x.pd), t: +x.t || Date.now(), u: +x.u || 0, del: !!x.del
  };
  if (!y.del && (!(y.amt > 0) || !/^[A-Z]{3}$/.test(y.cur) || !/^\d{4}-\d{2}-\d{2}$/.test(y.date))) return null;
  return y;
}
function cleanSplit_(s) {
  if (s && s.m === 'amt' && s.a && typeof s.a === 'object') {
    var a = {};
    Object.keys(s.a).slice(0, 30).forEach(function (n) { var v = +s.a[n]; if (clip_(n, 20) && v >= 0) a[clip_(n, 20)] = v; });
    return { m: 'amt', a: a };
  }
  var w = Array.isArray(s && s.w) ? s.w.map(function (n) { return clip_(n, 20); }).filter(Boolean).slice(0, 30) : [];
  return { m: 'eq', w: w };
}

/* pd：分給誰裡面，哪些人已經把錢給先付的人了 */
function cleanPd_(p) {
  var o = {};
  if (p && typeof p === 'object') Object.keys(p).slice(0, 30).forEach(function (n) { if (p[n] && clip_(n, 20)) o[clip_(n, 20)] = 1; });
  return o;
}
function paidText_(x) { var n = Object.keys(x.pd || {}); return n.length ? n.join('、') : ''; }
function toRow_(x) {
  return [x.id, x.date, x.name, x.amt, x.cur, CATS[x.cat] || '', PAYS[x.pay] || '', x.by, splitText_(x), x.note,
    x.cb, stamp_(new Date(x.ct)), x.ub, stamp_(new Date(x.ut)), x.del ? '是' : '', JSON.stringify(x), paidText_(x)];
}
function splitText_(x) {
  var s = x.sp || {};
  if (s.m === 'amt') return Object.keys(s.a).map(function (n) { return n + ' ' + s.a[n]; }).join('、');
  return (s.w || []).length ? s.w.join('、') + '（平分）' : '';
}
function label_(x) { return (x.name || CATS[x.cat] || '') + '（' + x.date + '）'; }
function money_(x) { var p = String(x.amt).split('.'); return x.cur + ' ' + p[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (p[1] ? '.' + p[1] : ''); }
function summary_(x) { return money_(x) + '・' + (x.by || '？') + ' 付・分給 ' + splitText_(x); }
function diff_(a, b) {
  var d = [];
  if (a.amt !== b.amt || a.cur !== b.cur) d.push('金額 ' + money_(a) + ' → ' + money_(b));
  if (a.name !== b.name) d.push('項目「' + a.name + '」→「' + b.name + '」');
  if (a.date !== b.date) d.push('日期 ' + a.date + ' → ' + b.date);
  if (a.by !== b.by) d.push('誰先付 ' + a.by + ' → ' + b.by);
  if (splitText_(a) !== splitText_(b)) d.push('分給誰 ' + splitText_(a) + ' → ' + splitText_(b));
  if (a.cat !== b.cat) d.push('分類 ' + CATS[a.cat] + ' → ' + CATS[b.cat]);
  if (a.pay !== b.pay) d.push('付款方式 ' + PAYS[a.pay] + ' → ' + PAYS[b.pay]);
  if (a.note !== b.note) d.push('備註「' + a.note + '」→「' + b.note + '」');
  var pa = a.pd || {}, pb = b.pd || {};
  Object.keys(pb).forEach(function (n) { if (!pa[n]) d.push(n + ' 已給 ' + b.by); });
  Object.keys(pa).forEach(function (n) { if (!pb[n]) d.push(n + ' 改回還沒給 ' + b.by); });
  return d.join('；');
}

/* ---------- 試算表工具 ---------- */
function setup_() {
  var e = sheet_(E_SHEET);
  if (e.getLastRow() === 0) {
    e.getRange(1, 1, 1, E_HEAD.length).setValues([E_HEAD]).setFontWeight('bold');
    e.setFrozenRows(1);
    e.getRange('A:C').setNumberFormat('@');
    e.getRange('E:P').setNumberFormat('@');
  }
  var l = sheet_(LOG_SHEET);
  if (l.getLastRow() === 0) {
    l.getRange(1, 1, 1, LOG_HEAD.length).setValues([LOG_HEAD]).setFontWeight('bold');
    l.setFrozenRows(1);
  }
  sheet_(M_SHEET);
}
function sheet_(name) {
  var ss = SpreadsheetApp.getActive();
  return ss.getSheetByName(name) || ss.insertSheet(name);
}
function rows_(name) {
  var sh = sheet_(name), n = sh.getLastRow();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, sh.getLastColumn()).getValues();
}
function log_(who, act, name, d) {
  var sh = sheet_(LOG_SHEET);
  if (sh.getLastRow() === 0) setup_();
  sh.appendRow([new Date(), who, act, name, d]);
}
function stamp_(d) { return Utilities.formatDate(d, 'Asia/Taipei', 'yyyy-MM-dd HH:mm:ss'); }
function clip_(s, n) { return String(s == null ? '' : s).trim().slice(0, n); }
function parse_(s) { try { return s ? JSON.parse(s) : null; } catch (x) { return null; } }
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
