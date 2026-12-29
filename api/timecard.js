// Lotus タイムカード API
// 環境変数 NOTION_TOKEN に Notionコネクトのシークレット（ntn_...）を設定してください。

const NOTION_VERSION = '2025-09-03';
const TZ = 'Asia/Tokyo';

// 「Lotus シフト管理・計上入力」
const DATA_SOURCE_ID = '391f21c0-bd91-8099-93ac-000bd1ace536';
// 「デジタル注文履歴」
const ORDERS_DATA_SOURCE_ID = '1a51ee95-e778-4ed2-9bdc-adb0db5aa59e';
// 「Lotus シフト管理・計上入力」内のマニュアル一覧
const MANUALS_DATA_SOURCE_ID = '39af21c0-bd91-80ce-8c58-000be913ca50';
// 「タスク」データソース（ToDoカレンダー）
const TASKS_DATA_SOURCE_ID = '39af21c0-bd91-80af-9d8b-000b438c9c4e';

// 打刻アプリのマニュアルボタンに出さないもの（Notion側には残す）
const MANUALS_HIDDEN = ['Notion入力マニュアル'];

// マニュアル一覧でいちばん下に固定するもの（ここに書いた順で最後に並びます）
const MANUALS_LAST = ['レンタルスペース利用前の準備について'];

// 営業日の切り替え時刻（JST）〡29 のように書かず、21 なら営業日 9/4 は「9/4 21:00 〜 9/5 20:59」。
// 打刻の営業日判定と、日締めで集計する伝票の時間帯の両方がこの値で決まる。
// ※ この時刻より前の打刻は前日の営業日として扱われます。
// 両店とも開店は21時以降・閉店は3〜4時なので、18時なら出勤が早い日でも当日扱いになる。
const BUSINESS_DAY_OFFSET_HOURS = 18;

const STAFF = ['ひろと', 'よしき', 'あやか', 'いちご', 'はると', 'こうだい', 'みはや'];
const STORES = ['藤井寺店', '恵我之荘店'];

// シフト管理DBの列名
const P = {
  title: '稼働/欠勤',
  store: '店舗',
  staff: 'スタッフ',
  date: '日付',
  in: '出勤時刻',
  out: '退勤時刻',
  hours: '稼働時間(1h→1)',
  normal: '通常売上',
  after: '開店時間以降売上',
  champagne: 'シャンパン金額',
  discount: 'スタッフ割引額',
  medal: 'メダル枚数',
  startCash: 'スタート/レジ金',
};

// デジタル注文履歴の列名
const O = {
  store: '店舗',
  date: '日付',
  status: '状態',
  people: '人数',
  newRepeat: '新規/リピート',
  normal: '通常売上',
  after: '開店時間以降売上',
  champagne: 'シャンパン金額',
  discount: 'スタッフ割引額',
  medal: 'メダル枚数',
};

/* ---------------- 日時 ---------------- */

// 'sv-SE' ロケールは "YYYY-MM-DD HH:mm:ss" を返すので加工しやすい
function jstStamp(ms) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: TZ,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(new Date(ms));
}

function businessDateFor(ms) {
  return jstStamp(ms - BUSINESS_DAY_OFFSET_HOURS * 3600 * 1000).slice(0, 10);
}
function businessDate()     { return businessDateFor(Date.now()); }
function prevBusinessDate() { return businessDateFor(Date.now() - 24 * 3600 * 1000); }

// 営業日 D の実時間の範囲。デジタル伝票は「カレンダー上の日付」で記録されるため、
// 日付列ではなく伝票が作られた時刻で切らないと、日付をまたいだ深夜の売上を取りこぼす。
function businessWindow(day) {
  const h = String(BUSINESS_DAY_OFFSET_HOURS).padStart(2, '0');
  const next = new Date(day + 'T00:00:00+09:00');
  next.setDate(next.getDate() + 1);
  const nextDay = jstStamp(next.getTime()).slice(0, 10);
  return { start: day + 'T' + h + ':00:00+09:00', end: nextDay + 'T' + h + ':00:00+09:00' };
}

// 日本には夏時間がないため +09:00 固定で問題ない
function nowIso() {
  return jstStamp(Date.now()).replace(' ', 'T') + '+09:00';
}
function hhmm() {
  return jstStamp(Date.now()).slice(11, 16);
}
function fmtTime(iso) {
  return jstStamp(new Date(iso).getTime()).slice(11, 16);
}
function hoursBetween(startIso, endIso) {
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  return Math.round((ms / 3600000) * 100) / 100;
}

/* ---------------- Notion ---------------- */

async function notion(path, method, payload) {
  const token = process.env.NOTION_TOKEN;
  if (!token) throw new Error('サーバーに NOTION_TOKEN が設定されていません');

  const res = await fetch('https://api.notion.com/v1' + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      'Notion-Version': NOTION_VERSION,
      'Content-Type': 'application/json',
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('Notionエラー: ' + (body.message || res.status));
  return body;
}

async function queryRows(store, staff, day) {
  const and = [{ property: P.date, date: { equals: day } }];
  if (store) and.push({ property: P.store, select: { equals: store } });
  if (staff) and.push({ property: P.staff, select: { equals: staff } });

  const body = await notion("/data_sources/" + DATA_SOURCE_ID + "/query", 'POST', {
    filter: { and },
    page_size: 100,
  });
  return body.results || [];
}

async function createPage(store, staff, day, inIso) {
  return notion('/pages', 'POST', {
    parent: { type: 'data_source_id', data_source_id: DATA_SOURCE_ID },
    properties: {
      [P.title]: { title: [{ text: { content: '通常' } }] },
      [P.store]: { select: { name: store } },
      [P.staff]: { select: { name: staff } },
      [P.date]:  { date: { start: day } },
      [P.in]:    { date: { start: inIso } },
    },
  });
}

function updatePage(pageId, properties) {
  return notion('/pages/' + pageId, 'PATCH', { properties });
}

function numOf(props, key) {
  const p = props[key];
  return p && typeof p.number === 'number' ? p.number : null;
}

function toRecord(page) {
  const p = page.properties || {};
  const inIso = p[P.in]?.date?.start ?? null;
  const outIso = p[P.out]?.date?.start ?? null;
  return {
    id: page.id,
    staff: p[P.staff]?.select?.name ?? '',
    store: p[P.store]?.select?.name ?? '',
    inIso,
    outIso,
    in: inIso ? fmtTime(inIso) : null,
    out: outIso ? fmtTime(outIso) : null,
    hours: numOf(p, P.hours),
    normal: numOf(p, P.normal),
    startCash: numOf(p, P.startCash),
  };
}

/* ---------------- 注文履歴の集計 ---------------- */

async function queryOrders(store, day) {
  const results = [];
  let cursor = null;
  const win = businessWindow(day);

  do {
    const payload = {
      filter: {
        and: [
          { timestamp: 'created_time', created_time: { on_or_after: win.start } },
          { timestamp: 'created_time', created_time: { before: win.end } },
          { property: O.store,  select: { equals: store } },
          { property: O.status, select: { equals: '会計済み' } },
        ],
      },
      page_size: 100,
    };
    if (cursor) payload.start_cursor = cursor;

    const body = await notion("/data_sources/" + ORDERS_DATA_SOURCE_ID + "/query", 'POST', payload);
    results.push(...(body.results || []));
    cursor = body.has_more ? body.next_cursor : null;
  } while (cursor);

  return results;
}

function summarize(orders) {
  const s = {
    組数: orders.length, 人数: 0, 新規: 0,
    通常売上: 0, 開店時間以降売上: 0, シャンパン金額: 0, スタッフ割引額: 0, メダル枚数: 0,
  };

  for (const o of orders) {
    const p = o.properties || {};
    s.人数 += numOf(p, O.people) || 0;
    if (p[O.newRepeat]?.select?.name === '新規') s.新規 += 1;
    s.通常売上         += numOf(p, O.normal)    || 0;
    s.開店時間以降売上 += numOf(p, O.after)     || 0;
    s.シャンパン金額   += numOf(p, O.champagne) || 0;
    s.スタッフ割引額   += numOf(p, O.discount)  || 0;
    s.メダル枚数       += numOf(p, O.medal)     || 0;
  }

  return s;
}

/* ---------------- 日締め ---------------- */

async function collectDay(store, day) {
  const [pages, orders] = await Promise.all([queryRows(store, null, day), queryOrders(store, day)]);
  const records = pages.map(toRecord);

  const sorted = records.filter(r => r.inIso).sort((a, b) => (a.inIso < b.inIso ? -1 : 1));
  const repRow = sorted[0] || records[0] || null;
  const closedRow = records.find(r => r.normal !== null) || null;
  const cashRow = records.find(r => r.startCash !== null) || null;
  const rep = closedRow || repRow;

  return {
    records,
    summary: summarize(orders),
    repRow,
    closedRow,
    repDefault: rep ? rep.staff : null,
    closedBy: closedRow ? closedRow.staff : null,
    startCash: cashRow ? cashRow.startCash : null,
  };
}

function clearedSalesProps() {
  const props = {};
  for (const k of [P.normal, P.after, P.champagne, P.discount, P.medal]) {
    props[k] = { number: null };
  }
  return props;
}

async function closeDay(store, day, repStaff, startCash, force, hours) {
  const info = await collectDay(store, day);

  if (!info.records.length) throw new Error(day + " の出勤記録がありません");
  if (info.closedRow && !force) {
    throw new Error(day + " はすでに日締め済みです（" + info.closedRow.staff + " の行）");
  }

  const wanted = repStaff || info.repDefault;
  const target = info.records.find(r => r.staff === wanted);
  if (!target) throw new Error(wanted + " さんは " + day + " に出勤していません");

  // 代表行を変える場合は、前の行の売上をクリアする
  if (info.closedRow && info.closedRow.id !== target.id) {
    await updatePage(info.closedRow.id, clearedSalesProps());
  }

  const s = info.summary;
  const props = {
    [P.normal]:    { number: s.通常売上 },
    [P.after]:     { number: s.開店時間以降売上 },
    [P.champagne]: { number: s.シャンパン金額 },
    [P.discount]:  { number: s.スタッフ割引額 },
    [P.medal]:     { number: s.メダル枚数 },
  };

  const cash = startCash === null || startCash === undefined || startCash === ''
    ? info.startCash
    : Number(startCash);
  if (cash !== null && Number.isFinite(cash)) props[P.startCash] = { number: cash };

  await updatePage(target.id, props);

  // 手入力された稼働時間を各スタッフの行に書き込む（1時間単位）
  let hoursWritten = 0;
  if (hours && typeof hours === 'object') {
    for (const r of info.records) {
      const v = hours[r.staff];
      if (v === undefined || v === null || v === '') continue;
      const n = Math.round(Number(v));
      if (!Number.isFinite(n) || n < 0) continue;
      await updatePage(r.id, { [P.hours]: { number: n } });
      hoursWritten += 1;
    }
  }

  return {
    message: day + " 日締め完了（" + target.staff + " の行に反映"
      + (hoursWritten ? "／稼働時間 " + hoursWritten + "名分" : "") + "）",
    hoursWritten: hoursWritten,
    businessDate: day,
    staff: target.staff,
    summary: s,
  };
}

/* ---------------- ToDoカレンダー ---------------- */

// タスクDBの列名
const T = {
  title: 'Name',
  staff: '選択',
  status: 'ステータス',
  due: '期日',
  store: '店舗',
};

// 担当者プロパティを名前の配列にする（multi_select / 旧select のどちらでも読める）
function readPeople(prop) {
  if (!prop) return [];
  if (Array.isArray(prop.multi_select)) return prop.multi_select.map(function (o) { return o.name; });
  if (prop.select && prop.select.name) return [prop.select.name];
  return [];
}

// 指定月（YYYY-MM）のタスクを取得する。店舗未設定のタスクは両店に出す。
async function actTasks(store, month) {
  const m = /^\d{4}-\d{2}$/.test(String(month || '')) ? month : businessDate().slice(0, 7);
  const first = m + '-01';
  const next = new Date(first + 'T00:00:00+09:00');
  next.setMonth(next.getMonth() + 1);
  const nextFirst = jstStamp(next.getTime()).slice(0, 10);

  const results = [];
  let cursor = null;
  do {
    const payload = {
      filter: {
        and: [
          { property: T.due, date: { on_or_after: first } },
          { property: T.due, date: { before: nextFirst } },
        ],
      },
      page_size: 100,
    };
    if (cursor) payload.start_cursor = cursor;
    const body = await notion("/data_sources/" + TASKS_DATA_SOURCE_ID + "/query", 'POST', payload);
    (body.results || []).forEach(function (r) { results.push(r); });
    cursor = body.has_more ? body.next_cursor : null;
  } while (cursor);

  const tasks = results.map(function (p) {
    const pr = p.properties || {};
    const titleProp = pr[T.title];
    return {
      id: p.id,
      title: titleProp && titleProp.title ? titleProp.title.map(function (t) { return t.plain_text; }).join('') : '',
      staff: readPeople(pr[T.staff]),
      status: pr[T.status] && pr[T.status].status ? pr[T.status].status.name : '未着手',
      due: pr[T.due] && pr[T.due].date ? String(pr[T.due].date.start).slice(0, 10) : null,
      store: pr[T.store] && pr[T.store].select ? pr[T.store].select.name : null,
    };
  }).filter(function (t) {
    return !!t.due;   // ToDoはどちらの店舗からでも見られるよう、店舗で絞らない
  });

  tasks.sort(function (a, b) { return a.due < b.due ? -1 : a.due > b.due ? 1 : 0; });
  return { month: m, tasks: tasks };
}

async function actTaskAdd(store, title, staff, due, shared, taskStore) {
  const name = String(title || '').trim();
  if (!name) throw new Error('ToDo名を入力してください');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(due || ''))) throw new Error('期日が正しくありません');

  // 担当者は複数選択。配列でも文字列1件でも受け取れるようにする
  const people = (Array.isArray(staff) ? staff : (staff ? [staff] : []))
    .map(function (n) { return String(n || '').trim(); })
    .filter(function (n) { return STAFF.indexOf(n) >= 0; });
  const uniq = people.filter(function (n, i) { return people.indexOf(n) === i; });

  const props = {};
  props[T.title]  = { title: [{ text: { content: name } }] };
  props[T.due]    = { date: { start: due } };
  props[T.status] = { status: { name: '未着手' } };
  // 店舗を入れなければ「共通」。端末の店舗に関係なく、どちらの店舗あてにも作れる
  const target = STORES.indexOf(taskStore) >= 0 ? taskStore : store;
  if (!shared) props[T.store] = { select: { name: target } };
  props[T.staff]  = { multi_select: uniq.map(function (n) { return { name: n }; }) };

  await notion('/pages', 'POST', {
    parent: { type: 'data_source_id', data_source_id: TASKS_DATA_SOURCE_ID },
    properties: props,
  });

  return { message: '「' + name + '」を追加しました（' + (shared ? '両店共通' : target) + '）' };
}

// ToDoを削除する。完全削除ではなくNotionのゴミ箱へ移すので、Notion側で戻せる。
async function actTaskDelete(pageId) {
  if (!pageId) throw new Error('ToDoが指定されていません');
  await notion('/pages/' + pageId, 'PATCH', { in_trash: true });
  return { message: 'ToDoを削除しました（Notionのゴミ箱にあります）' };
}

async function actTaskStatus(pageId, status) {
  if (!pageId) throw new Error('ToDoが指定されていません');
  const allowed = ['未着手', '進行中', '完了'];
  if (allowed.indexOf(status) < 0) throw new Error('ステータスが正しくありません');
  const props = {};
  props[T.status] = { status: { name: status } };
  await updatePage(pageId, props);
  return { message: status + ' にしました', status: status };
}

/* ---------------- 各アクション ---------------- */

// 打刻の押し間違いを元に戻す。
// mode='out' … 退勤だけ取り消して勤務中に戻す
// mode='in'  … 打刻ごと取り消して未出勤に戻す（行はNotionのゴミ箱へ）
async function actUndo(staff, store, mode) {
  const day = businessDate();
  const existing = (await queryRows(store, staff, day))[0];
  if (!existing) throw new Error(staff + ' さんの本日の打刻記録がありません');
  const rec = toRecord(existing);

  if (mode === 'out') {
    if (!rec.outIso) throw new Error(staff + ' さんはまだ退勤していません');
    await updatePage(existing.id, {
      [P.out]:   { date: null },
      [P.hours]: { number: null },
    });
    return { message: staff + ' さんの退勤を取り消しました（勤務中に戻しました）' };
  }

  if (!rec.inIso) throw new Error(staff + ' さんはまだ出勤していません');
  // 売上・レジ金が入っている行は日締め済みの可能性があるので消さない
  const props = existing.properties || {};
  const keys = [P.normal, P.after, P.champagne, P.discount, P.medal, P.startCash];
  const hasData = keys.some(function (k) { return numOf(props, k) !== null; });
  if (hasData) {
    throw new Error('この行には売上やレジ金が入っているため取り消せません。Notionから修正してください');
  }
  await notion('/pages/' + existing.id, 'PATCH', { in_trash: true });
  return { message: staff + ' さんの打刻を取り消しました（未出勤に戻しました）' };
}

async function actStatus(store) {
  const day = businessDate();
  const rows = await queryRows(store, null, day);
  return { businessDate: day, records: rows.map(toRecord) };
}

async function actPunchIn(staff, store) {
  const day = businessDate();
  const existing = (await queryRows(store, staff, day))[0];

  if (existing) {
    const rec = toRecord(existing);
    if (rec.in && !rec.out) throw new Error(staff + " さんは既に出勤中です（" + rec.in + "〜）");
    if (rec.in && rec.out)  throw new Error(staff + " さんは本日すでに退勤済みです");
    await updatePage(existing.id, { [P.in]: { date: { start: nowIso() } } });
  } else {
    await createPage(store, staff, day, nowIso());
  }
  return { message: staff + " さん 出勤", time: hhmm() };
}

async function actPunchOut(staff, store) {
  const day = businessDate();
  const existing = (await queryRows(store, staff, day))[0];
  if (!existing) throw new Error(staff + " さんの本日の出勤記録がありません");

  const rec = toRecord(existing);
  if (!rec.inIso) throw new Error(staff + " さんはまだ出勤打刻をしていません");
  if (rec.outIso) throw new Error(staff + " さんは既に退勤済みです（" + rec.out + "）");

  const outIso = nowIso();
  const worked = hoursBetween(rec.inIso, outIso);

  await updatePage(existing.id, {
    [P.out]:   { date: { start: outIso } },
    [P.hours]: { number: worked },
  });

  return { message: staff + " さん 退勤（稼働 " + worked + "h）", time: hhmm(), hours: worked };
}

async function actCloseInfo(store) {
  const day = businessDate();
  const info = await collectDay(store, day);
  return {
    businessDate: day,
    store,
    summary: info.summary,
    staff: info.records.map(r => ({ staff: r.staff, in: r.in, out: r.out, hours: r.hours })),
    repDefault: info.repDefault,
    closedBy: info.closedBy,
    startCash: info.startCash,
  };
}

async function actSetStartCash(store, amount) {
  const info = await collectDay(store, businessDate());
  const target = info.closedRow || info.repRow;
  if (!target) throw new Error('この営業日の出勤記録がありません。先に出勤打刻をしてください');

  const n = Number(amount);
  if (!Number.isFinite(n)) throw new Error('金額が正しくありません');

  await updatePage(target.id, { [P.startCash]: { number: n } });
  return { message: "スタートレジ金 ¥" + n.toLocaleString('ja-JP') + " を記録（" + target.staff + " の行）" };
}

// Notionのマニュアル一覧を返す。追加・削除はNotion側だけで完結する。
async function actManuals() {
  const body = await notion("/data_sources/" + MANUALS_DATA_SOURCE_ID + "/query", 'POST', { page_size: 100 });
  const manuals = (body.results || []).map((p) => {
    const props = p.properties || {};
    const titleProp = Object.keys(props).map((k) => props[k]).find((v) => v && v.type === 'title');
    const title = titleProp && titleProp.title ? titleProp.title.map((t) => t.plain_text).join('') : '';
    return { id: p.id, title: title, url: p.url };
  }).filter((m) => m.title && MANUALS_HIDDEN.indexOf(m.title) < 0);
  // Notionの並びと逆順（下から上）で返す
  manuals.reverse();
  // MANUALS_LAST に書いたものはいちばん下へ回す
  const head = manuals.filter(function (m) { return MANUALS_LAST.indexOf(m.title) < 0; });
  const tail = MANUALS_LAST
    .map(function (t) { return manuals.find(function (m) { return m.title === t; }); })
    .filter(Boolean);
  return { manuals: head.concat(tail) };
}

/* ---------------- マニュアル本文の読み込み ---------------- */

// 子ブロックまで含めて取得する。入れ子は3階層まで。
async function fetchBlocks(blockId, depth) {
  if (depth > 3) return [];
  const out = [];
  let cursor = null;

  do {
    const qs = '?page_size=100' + (cursor ? '&start_cursor=' + cursor : '');
    const body = await notion('/blocks/' + blockId + '/children' + qs, 'GET', null);
    for (const b of (body.results || [])) {
      if (b.has_children) b.__children = await fetchBlocks(b.id, depth + 1);
      out.push(b);
    }
    cursor = body.has_more ? body.next_cursor : null;
  } while (cursor);

  return out;
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function richText(arr) {
  return (arr || []).map((t) => {
    let s = esc(t.plain_text);
    const a = t.annotations || {};
    if (a.code) s = '<code>' + s + '</code>';
    if (a.bold) s = '<b>' + s + '</b>';
    if (a.italic) s = '<i>' + s + '</i>';
    if (a.strikethrough) s = '<s>' + s + '</s>';
    return s;
  }).join('');
}

function blocksToHtml(blocks) {
  let html = '';
  let listTag = null;
  const closeList = () => { if (listTag) { html += '</' + listTag + '>'; listTag = null; } };

  for (const b of blocks) {
    const type = b.type;
    const d = b[type] || {};
    const kids = (b.__children && b.__children.length) ? blocksToHtml(b.__children) : '';

    if (type === 'bulleted_list_item' || type === 'numbered_list_item') {
      const tag = type === 'bulleted_list_item' ? 'ul' : 'ol';
      if (listTag !== tag) { closeList(); html += '<' + tag + '>'; listTag = tag; }
      html += '<li>' + richText(d.rich_text) + kids + '</li>';
      continue;
    }
    closeList();

    if (type === 'heading_1')      html += '<h3>' + richText(d.rich_text) + '</h3>';
    else if (type === 'heading_2') html += '<h4>' + richText(d.rich_text) + '</h4>';
    else if (type === 'heading_3') html += '<h5>' + richText(d.rich_text) + '</h5>';
    else if (type === 'divider')   html += '<hr>';
    else if (type === 'to_do')     html += '<p>' + (d.checked ? '☑ ' : '☐ ') + richText(d.rich_text) + '</p>';
    else if (type === 'quote' || type === 'callout') html += '<blockquote>' + richText(d.rich_text) + kids + '</blockquote>';
    else if (type === 'toggle')    html += '<p><b>' + richText(d.rich_text) + '</b></p>' + kids;
    else if (type === 'code')      html += '<pre>' + esc((d.rich_text || []).map((x) => x.plain_text).join('')) + '</pre>';
    else if (type === 'image') {
      const u = d.file ? d.file.url : (d.external ? d.external.url : '');
      if (u) html += '<img src="' + esc(u) + '" alt="">';
    } else {
      const s = richText(d.rich_text);
      if (s) html += '<p>' + s + '</p>';
      if (kids) html += kids;
    }
  }

  closeList();
  return html;
}

async function actManual(pageId) {
  if (!pageId) throw new Error('マニュアルが指定されていません');
  const html = blocksToHtml(await fetchBlocks(pageId, 0));
  return { html: html || '<p>本文がありません</p>' };
}

// 押し忘れ対策。Vercel Cron から GET で叩かれる。
async function actAutoClose() {
  const day = prevBusinessDate();
  const log = [];
  for (const store of STORES) {
    try {
      const res = await closeDay(store, day, null, null, false);
      log.push(res.message);
    } catch (err) {
      log.push("[" + store + "] スキップ: " + err.message);
    }
  }
  return { businessDate: day, log };
}

/* ---------------- ハンドラ ---------------- */

export default async function handler(req, res) {
  // Vercel Cron からの定期実行（毎朝の自動日締め）
  if (req.method === 'GET') {
    if (req.query?.action === 'autoClose') {
      try {
        return res.status(200).json({ ok: true, ...(await actAutoClose()) });
      } catch (err) {
        return res.status(200).json({ ok: false, error: err.message });
      }
    }
    return res.status(200).json({ ok: true, staff: STAFF, stores: STORES, businessDate: businessDate() });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'POST してください' });
  }

  const { action, store, staff, repStaff, startCash, force, amount, pageId, hours, month, title, due, status, shared, mode, taskStore } = req.body || {};

  try {
    if (action !== 'status' && action !== 'manuals' && action !== 'manual' && !STORES.includes(store)) {
      throw new Error('店舗が正しくありません');
    }

    let data;
    switch (action) {
      case 'status':       data = await actStatus(store); break;
      case 'in':           data = await actPunchIn(staff, store); break;
      case 'out':          data = await actPunchOut(staff, store); break;
      case 'undo':         data = await actUndo(staff, store, mode); break;
      case 'closeInfo':    data = await actCloseInfo(store); break;
      case 'close':        data = await closeDay(store, businessDate(), repStaff, startCash, force, hours); break;
      case 'setStartCash': data = await actSetStartCash(store, amount); break;
      case 'manuals':      data = await actManuals(); break;
      case 'manual':       data = await actManual(pageId); break;
      case 'tasks':        data = await actTasks(store, month); break;
      case 'taskAdd':      data = await actTaskAdd(store, title, staff, due, shared, taskStore); break;
      case 'taskStatus':   data = await actTaskStatus(pageId, status); break;
      case 'taskDelete':   data = await actTaskDelete(pageId); break;
      default: throw new Error('不明な操作: ' + action);
    }
    return res.status(200).json({ ok: true, ...data });
  } catch (err) {
    // 画面側でメッセージを出すため、HTTPは200のまま ok:false で返す
    return res.status(200).json({ ok: false, error: err.message });
  }
}

