// Spring Boot サーバーと同じ約束（API・WebSocket）で動く、テスト用の模擬サーバー
const DEL_GUARD = new Set(["terrain", "bridges", "trees", "saplings", "rocks", "fences", "paths", "stakes"]), delCnt = new Map();
function delOk(id, v) { const k = v + ":" + id, now = Date.now(); let c = delCnt.get(k); if (!c || now - c[0] > 60000) delCnt.set(k, c = [now, 0]); return ++c[1] <= 40; }
// 使い方: npm install && node mock.js ../../src/main/resources/static/index.html 8099 [版] [時間の速さ]
// /mock/threads お便り一覧、/mock/reply?id=1&body=... 管理人の返事のまね、/mock/world 共有の村、/mock/reset 共有の村のリセット（前のしくみ）、/mock/renew?v=村 村を新しくする、/mock/saves セーブ一覧、/mock/jackpot ジャックポット、/mock/rooms 家の中と箱
// みんなのBJ・麻雀・競どんぐり・雪合戦を試すとき: javac -d bj/out ../../src/main/java/jp/komorebi/snow/SnowWarGame.java bj/SwBridge.java ../../src/main/java/jp/komorebi/sports/SportsDayGame.java bj/SdBridge.java ../../src/main/java/jp/komorebi/casino/BjGame.java ../../src/main/java/jp/komorebi/casino/mj/MjRules.java ../../src/main/java/jp/komorebi/casino/mj/MjAi.java ../../src/main/java/jp/komorebi/casino/mj/MjGame.java ../../src/main/java/jp/komorebi/casino/race/RaceGame.java bj/BjBridge.java bj/MjBridge.java bj/RaceBridge.java（Javaが要ります。なければBJ・麻雀・競どんぐりだけ動きません）
const http = require("http"), fs = require("fs"), crypto = require("crypto"), { WebSocketServer } = require("ws");
const INDEX = process.argv[2], PORT = +process.argv[3] || 8099, VERSION = process.argv[4] || "0.8.0";
const players = new Map(), threads = []; let pid = 1, tid = 1;
const accounts = []; const saves = new Map(); let jackpot = 3000n; const deletedTokens = new Set(); const farms = new Map();
// 建てた家の中身（HouseBook.java と同じ約束）
const rooms = new Map(); const KEYRE = /^(\d{1,3},\d{1,3}|home)$/, ITEMRE = /^[\p{L}\p{N}_:\-]{1,32}$/u;
const houseOf = k => k === "home" ? { open: true, ownerId: -1 } : (shared.houses || {})[k] || null;
const isOwner = (k, id) => { const h = houseOf(k); if (!h) return false; const o = h.ownerId == null ? -1 : +h.ownerId; return o < 0 || o === id; };
const canEdit = (k, id) => { if (k === "home") return true; const h = houseOf(k); return !!h && (isOwner(k, id) || (Array.isArray(h.keys) && h.keys.some(x => x && x.id === id && x.edit === true))); };
const canEnter = (k, id) => { const h = houseOf(k); return !!h && (isOwner(k, id) || !!h.open || (Array.isArray(h.keys) && h.keys.some(x => x && x.id === id))); };
const toList = m => Object.entries(m).map(([id, n]) => ({ id, n }));
const hview = (k, owner, me) => { const r = rooms.get(k); const v = { layout: r && r.layout ? JSON.parse(r.layout) : null, storage: toList(r ? r.shared : {}) }; if (owner) { const pr = k === "home" ? rooms.get("me:" + me) : r; v.priv = toList(pr ? pr.priv : {}); } return v; };
const addTo = (box, id, n) => { if (!ITEMRE.test(id) || !(n >= 1)) return -1; if (!(id in box) && Object.keys(box).length >= 60) return -1; box[id] = Math.min(99999, (box[id] || 0) + n); return box[id]; };
const toHouse = (k, msg, ex) => { const t = JSON.stringify(msg), b = "house:" + k; for (const o of sessions) if (o !== ex && o.pl && (!ex || !ex.pl || vOf(o.pl) === vOf(ex.pl)) && (o.map === b || o.map === b + "_f1" || o.map === b + "_f2")) o.send(t); };
const toMap = (map, msg, ex) => { const t = JSON.stringify(msg); for (const o of sessions) if (o !== ex && o.pl && (!ex || !ex.pl || vOf(o.pl) === vOf(ex.pl)) && o.map === map) o.send(t); };
// みんなのBJ：本物と同じ BjGame.java を小さな橋渡し（bj/BjBridge.java）で動かす。BJ_CP にコンパイル先を入れる
const path = require("path"), { spawn } = require("child_process");
const BJ_CP = process.env.BJ_CP || path.join(__dirname, "bj", "out");
let bj = null;
// 卓の中だけのチャット（本物は ws/TableChatHandler.java）。同じ卓の人は、麻雀とBJの橋渡しに聞く
const tReq = new Map(); let tSeq = 1;
function tchatDone(rid, ids, k) {
  const r = tReq.get(rid); if (!r) return; r.left--;
  const list = String(ids || "").split(",").filter(Boolean).map(Number);
  if (!r.done && list.includes(r.from)) { r.done = true; for (const o of sessions) if (o.pl && o.pl.id !== r.from && list.includes(o.pl.id)) o.send(JSON.stringify({ ...r.msg, k })); }
  if (r.left <= 0) { tReq.delete(rid); if (!r.done) r.s.send(JSON.stringify({ type: "tchatNg" })); }
}
if (fs.existsSync(BJ_CP)) {
  bj = spawn("java", ["-cp", BJ_CP, "BjBridge"], { stdio: ["pipe", "pipe", "ignore"] });
  let buf = "";
  bj.stdout.on("data", d => { buf += d.toString("utf8"); let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); const f = line.split("\t");
    if (f[0] === "A") { for (const o of sessions) if (o.pl) o.send(f[1]); } else if (f[0] === "P") { for (const o of sessions) if (o.pl && o.pl.id === +f[1]) o.send(f[2]); } else if (f[0] === "M") tchatDone(f[1], f[2], "bj"); } });
  setInterval(() => bj.stdin.write("T\t" + [...sessions].filter(o => o.pl).map(o => o.pl.id).join(",") + "\n"), 500);
  process.on("exit", () => bj.kill()); process.on("SIGTERM", () => { bj.kill(); process.exit(0); }); process.on("SIGINT", () => { bj.kill(); process.exit(0); });
}
// みんなの麻雀：本物と同じ casino/mj/*.java を bj/MjBridge.java で動かす。留守の人の精算は mjPending に取っておいて、次の welcome で渡す
let mj = null; const mjPending = new Map(), adminPending = new Map(), giftPending = new Map(), crank = new Map();
const dmPend = new Map(); // 留守の人へのひそひそ
const recycleBy = new Map(); // 村ごとのリサイクル品の棚
// みんなの水族館（本物は aqua/AquaHandler.java）。村ごとに {fund, fish:{id:{n,by}}, don:{id:{n,g,f}}}
// 週1回のオークション（本物は jp.komorebi.auction の AuctionService・村ごと・同じ約束）。AUC_MS（環境変数・ミリ秒）で、しめきりまでを短くできる。/mock/auc?v=村・/mock/aucend?v=村
const AUC_ITEMS = ["f_gthrone139", "aura_gold139", "f_gpiano139", "aura_rainbow139", "f_gfount139", "aura_sakura139", "f_gbed139", "f_gstatue139", "aura_heart142", "acc_fairy142", "aura_note142", "acc_bfly142", "aura_snow142"], AUC_MIN = 1000000, AUC_MAX = 5000000000, AUC_STEP = 10000;
const aucBy = new Map(), aucOf = v => aucBy.get(v) || (aucBy.set(v, { seq: 0, n: 0, pseq: 0, cur: null, last: [], pend: {} }), aucBy.get(v));
const aucNextEnd = now => { if (process.env.AUC_MS) return now + +process.env.AUC_MS; const t = new Date(now + 9 * 3600e3); const add = (5 - t.getUTCDay() + 7) % 7; let e = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + add, 21) - 9 * 3600e3; if (e - now < 6 * 3600e3) e += 7 * 86400e3; return e; };
const aucMin = c => { const top = c.top ? c.top.g : 0; if (top <= 0) return AUC_MIN; return Math.max(Math.ceil(top * 1.05 / AUC_STEP) * AUC_STEP, top + AUC_STEP); };
const aucOpen = (d, item, now) => { d.seq++; d.cur = { id: d.seq, item: item || AUC_ITEMS[d.n % AUC_ITEMS.length], start: now, end: aucNextEnd(now), k: 0, top: null }; if (!item) d.n++; };
const aucSt = d => ({ now: Date.now(), ...(d.cur ? { cur: { id: d.cur.id, item: d.cur.item, end: d.cur.end, k: d.cur.k, min: aucMin(d.cur), ...(d.cur.top ? { top: { n: d.cur.top.n, g: d.cur.top.g, u: d.cur.top.u } } : {}) } } : {}), last: d.last });
const aucPay = (d, v, to, why, g, item, id) => { const p = { pid: "a" + (++d.pseq), why, g, item, id }; (d.pend[to] = d.pend[to] || []).push(p); while (d.pend[to].length > 20) d.pend[to].shift(); for (const x of sessions) if (x.pl && x.pl.id === to && vOf(x.pl) === v) x.send(JSON.stringify({ type: "auc", ev: "pay", pay: [p] })); };
function aucTick() {
  for (const v of new Set([...[...sessions].filter(x => x.pl && !x.watch).map(x => vOf(x.pl)), ...aucBy.keys()])) {
    const d = aucOf(v), now = Date.now(), all = o => { const t = JSON.stringify({ type: "auc", ...o }); for (const x of sessions) if (x.pl && !x.watch && vOf(x.pl) === v) x.send(t); };
    if (!d.cur) { aucOpen(d, null, now); continue; }
    if (now < d.cur.end) continue;
    const c = d.cur;
    if (c.top) { aucPay(d, v, c.top.u, "win", c.top.g, c.item, c.id); d.last.unshift({ id: c.id, item: c.item, n: c.top.n, g: c.top.g, at: now }); d.last.length = Math.min(d.last.length, 6); aucOpen(d, null, now); all({ ev: "end", item: c.item, n: c.top.n, g: c.top.g, st: aucSt(d) }); }
    else aucOpen(d, c.item, now);
  }
}
setInterval(aucTick, 500);
function aucHandle(s, m) {
  if (s.watch || !(s.pl.id > 0)) return; const v = vOf(s.pl), d = aucOf(v), me = s.pl.id, rid = String(m.rid || "").slice(0, 16), send = o => s.send(JSON.stringify({ type: "auc", ...o }));
  if (m.a === "look") return send({ st: aucSt(d) });
  if (m.a === "ack") { const got = new Set((Array.isArray(m.pids) ? m.pids : []).slice(0, 40).map(String)); if (d.pend[me]) { d.pend[me] = d.pend[me].filter(p => !got.has(p.pid)); if (!d.pend[me].length) delete d.pend[me]; } return; }
  if (m.a !== "bid") return;
  const now = Date.now(), g = Math.floor(+m.g || 0), c = d.cur;
  if (!c || now >= c.end) return send({ ng: "いまは入札できないよ（しめきったところ）", rid });
  const min = aucMin(c);
  if (g < min || g > AUC_MAX || g % AUC_STEP) return send({ ng: g > AUC_MAX ? "入札は 50億G までだよ" : g % AUC_STEP ? "入札は 1万G きざみでね" : `いまは ${min.toLocaleString()}G から入れられるよ`, rid, st: aucSt(d) });
  let back = 0;
  if (c.top) { if (c.top.u === me) back = c.top.g; else aucPay(d, v, c.top.u, "refund", c.top.g, c.item, c.id); }
  c.top = { u: me, n: s.pl.name, g }; c.k++; if (c.end - now < 60000 && !process.env.AUC_MS) c.end = now + 60000;
  send({ ok: "bid", rid, g, back, st: aucSt(d) });
  const t = JSON.stringify({ type: "auc", ev: "bid", n: s.pl.name, g, st: aucSt(d) }); for (const x of sessions) if (x !== s && x.pl && !x.watch && vOf(x.pl) === v) x.send(t);
}
// 宇宙開発（本物は jp.komorebi.space の SpaceService・村ごと・同じ約束・額は「兆」の単位・合計は BigInt）。/mock/space?v=村
const SP_BASE = [1000000n, 5000000n, 30000000n, 100000000n, 500000000n, 2500000000n], SP_NEED = +(process.env.SPACE_NEED || 3);
const spStage = i => i < SP_BASE.length ? SP_BASE[i] : SP_BASE[SP_BASE.length - 1] * 5n ** BigInt(i - SP_BASE.length + 1);
const spCum = i => { let s = 0n; for (let k = 0; k <= i; k++) s += spStage(k); return s; };
const spBy = new Map(), spOf = v => spBy.get(v) || (spBy.set(v, { fund: 0n, lv: 0, ds: {}, don: {} }), spBy.get(v));
const spSt = (d, me) => { const ds = d.ds[d.lv] || [], all = Object.values(d.don).sort((a, b) => (b.t > a.t ? 1 : b.t < a.t ? -1 : 0));
  return { fund: String(d.fund), lv: d.lv, need: SP_NEED, goal: String(spCum(d.lv)), stage: String(spStage(d.lv)), dn: ds.length, top: all.slice(0, 10).map(x => ({ n: x.n, t: String(x.t) })), k: all.length, ...(me ? { my: String((d.don[me] || {}).t || 0n), myIn: ds.includes(me) } : {}) }; };
function spaceHandle(s, m) {
  if (s.watch || !(s.pl.id > 0)) return; const v = vOf(s.pl), d = spOf(v), me = s.pl.id, rid = String(m.rid || "").slice(0, 16), send = o => s.send(JSON.stringify({ type: "space", ...o }));
  if (m.a === "look") return send({ st: spSt(d, me) });
  if (m.a !== "give") return;
  const t = Math.floor(+m.t || 0);
  if (t < 10000 || t > 1000000000) return send({ ng: t < 10000 ? "寄付は1京から" : "1回に寄付できるのは10垓まで", rid });
  const before = d.lv; d.fund += BigInt(t); const mine = d.don[me] = d.don[me] || { n: s.pl.name, t: 0n }; mine.n = s.pl.name; mine.t += BigInt(t);
  const cur = d.ds[d.lv] = d.ds[d.lv] || []; if (!cur.includes(me)) cur.push(me);
  while (d.fund >= spCum(d.lv) && (d.ds[d.lv] || []).length >= SP_NEED && d.lv < 200) d.lv++;
  send({ ok: "give", rid, t, st: spSt(d, me) });
  const all = (o, ex) => { const x = JSON.stringify({ type: "space", ...o }); for (const y of sessions) if (y !== ex && y.pl && !y.watch && vOf(y.pl) === v) y.send(x); };
  all({ ev: "give", n: s.pl.name, t, st: spSt(d) }, s);
  if (d.lv > before) all({ ev: "up", lv: d.lv, from: before, st: spSt(d) }, null);
}
// 村ジャンボ宝くじ（本物は jp.komorebi.space の LotteryService・村ごと・同じ約束）。LOT_MS（環境変数・ミリ秒）で抽選までを短く。LOT_ODDS で1等の「全部の枚数」。/mock/lot?v=村・/mock/lotdraw?v=村
const LOT_PRICE = 100000000000n, LOT_ODDS = BigInt(process.env.LOT_ODDS || 100000000);
const lotBy = new Map(), lotOf = v => lotBy.get(v) || (lotBy.set(v, { seq: 0, pseq: 0, carry: 0n, cur: null, last: [], pend: {} }), lotBy.get(v));
const lotNext = now => { if (process.env.LOT_MS) return now + +process.env.LOT_MS; const t = new Date(now + 9 * 3600e3); const add = (7 - t.getUTCDay()) % 7; let e = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + add, 21) - 9 * 3600e3; if (e - now < 3600e3) e += 7 * 86400e3; return e; };
const lotOpen = (d, now) => { d.seq++; d.cur = { id: d.seq, draw: lotNext(now), sold: 0, tk: {} }; };
const lotSt = (d, me) => { const c = d.cur, s = c ? LOT_PRICE * BigInt(c.sold) : 0n;
  return { now: Date.now(), price: String(LOT_PRICE), odds: Number(LOT_ODDS), maxBuy: 100000000, maxWeek: 1000000000, ...(c ? { id: c.id, draw: c.draw, sold: c.sold, k: Object.keys(c.tk).length, pot1: String(s * 3n / 10n + d.carry), pot2: String(s / 100n), ...(me ? { mine: (c.tk[me] || {}).c || 0 } : {}) } : {}), carry: String(d.carry), last: d.last }; };
const lotPay = (d, v, to, why, g, id) => { const p = { pid: "l" + (++d.pseq), why, g: String(g), id }; (d.pend[to] = d.pend[to] || []).push(p); while (d.pend[to].length > 30) d.pend[to].shift(); for (const x of sessions) if (x.pl && x.pl.id === to && vOf(x.pl) === v) x.send(JSON.stringify({ type: "lot", ev: "pay", pay: [p] })); };
const lotPick = (list, r) => { let acc = 0; for (const [k, x] of list) { acc += x.c; if (r < acc) return [k, x]; } return list[list.length - 1]; };
function lotTick() {
  for (const [v, d] of lotBy) {
    const now = Date.now(); if (!d.cur) { lotOpen(d, now); continue; }
    if (now < d.cur.draw) continue;
    const c = d.cur, sold = c.sold; if (!sold) { lotOpen(d, now); continue; }
    const s = LOT_PRICE * BigInt(sold), list = Object.entries(c.tk), res = { id: c.id, at: now, sold, k: list.length, w2: [] }, p1 = s * 3n / 10n + d.carry;
    const N = Number(LOT_ODDS > BigInt(sold) ? LOT_ODDS : BigInt(sold));
    if (Math.floor(Math.random() * N) < sold) { const [k, x] = lotPick(list, Math.floor(Math.random() * sold)); lotPay(d, v, +k, "win1", p1, c.id); res.w1 = { n: x.n, g: String(p1) }; d.carry = 0n; }
    else { d.carry = p1; res.carryOut = String(p1); }
    for (let i = 0; i < 10; i++) { const [k, x] = lotPick(list, Math.floor(Math.random() * sold)); lotPay(d, v, +k, "win2", s / 100n, c.id); res.w2.push({ n: x.n, g: String(s / 100n) }); }
    d.last.unshift(res); d.last.length = Math.min(d.last.length, 6); lotOpen(d, now);
    const t = JSON.stringify({ type: "lot", ev: "draw", res }); for (const x of sessions) if (x.pl && !x.watch && vOf(x.pl) === v) x.send(t);
  }
}
setInterval(lotTick, 500);
function lotHandle(s, m) {
  if (s.watch || !(s.pl.id > 0)) return; const v = vOf(s.pl), d = lotOf(v), me = s.pl.id, rid = String(m.rid || "").slice(0, 16), send = o => s.send(JSON.stringify({ type: "lot", ...o }));
  if (!d.cur) lotOpen(d, Date.now());
  if (m.a === "look") return send({ st: lotSt(d, me) });
  if (m.a === "ack") { const got = new Set((Array.isArray(m.pids) ? m.pids : []).slice(0, 60).map(String)); if (d.pend[me]) { d.pend[me] = d.pend[me].filter(p => !got.has(p.pid)); if (!d.pend[me].length) delete d.pend[me]; } return; }
  if (m.a !== "buy") return;
  const n = Math.floor(+m.n || 0), c = d.cur;
  if (Date.now() >= c.draw) return send({ ng: "いまは抽選のところ。少しあとでね", rid });
  if (n < 1 || n > 100000000) return send({ ng: "1回に買えるのは1〜1億枚だよ", rid });
  const have = (c.tk[me] || {}).c || 0;
  if (have + n > 1000000000) return send({ ng: `1週に買えるのは10億枚までだよ（あと ${(1000000000 - have).toLocaleString()} 枚）`, rid });
  c.tk[me] = { n: s.pl.name, c: have + n }; c.sold += n;
  send({ ok: "buy", rid, n, st: lotSt(d, me) });
}
// 村の博物館（本物は jp.komorebi.museum の MuseumHandler・村ごと・同じ約束）。/mock/museum?v=村
const musBy = new Map(), musOf = v => musBy.get(v) || (musBy.set(v, { it: {}, don: {} }), musBy.get(v));
const musSt = d => ({ it: Object.fromEntries(Object.entries(d.it).map(([k, x]) => [k, x[0]])), n: Object.keys(d.it).length, top: Object.values(d.don).sort((a, b) => b.c - a.c).slice(0, 10).map(x => ({ n: x.n, c: x.c })) });
function musHandle(s, m) {
  if (s.watch || !(s.pl.id > 0)) return; const v = vOf(s.pl), d = musOf(v), rid = String(m.rid || "").slice(0, 16), send = o => s.send(JSON.stringify({ type: "museum", ...o }));
  if (m.a === "look") return send({ st: musSt(d) });
  if (m.a !== "give") return;
  const id = String(m.id || ""), ng = !/^(fish|sea|bug|fossil|dish|f)_[^\u0000-\u001f<>&"'\\\s]{1,28}$/.test(id) ? "これは寄贈できないみたい" : d.it[id] ? "それは、もう展示されているよ" : Object.keys(d.it).length >= 1500 ? "展示がいっぱいみたい" : null;
  if (ng) return send({ ng, rid });
  d.it[id] = [s.pl.name, s.pl.id]; const me = d.don[s.pl.id] = d.don[s.pl.id] || { n: s.pl.name, c: 0 }; me.n = s.pl.name; me.c++;
  send({ ok: "give", rid, id, st: musSt(d) });
  const t = JSON.stringify({ type: "museum", ev: "give", id, by: s.pl.name }); for (const x of sessions) if (x !== s && x.pl && !x.watch && vOf(x.pl) === v) x.send(t);
}
const aquaBy = new Map(), AQUA_GOALS = (process.env.AQUA_GOALS || "100000000,400000000,1000000000").split(",").map(Number);
const aquaOf = v => aquaBy.get(v) || (aquaBy.set(v, { fund: 0, fish: {}, don: {}, gave: {} }), aquaBy.get(v));
const aquaLoose = (d, id) => Math.max(0, ((d.fish[id] || {}).n || 0) - Object.values(d.gave).reduce((a, g) => a + (g[id] || 0), 0));
const aquaQuota = (d, pid) => Math.max(0, ((d.don[pid] || {}).f || 0) - Object.values(d.gave[pid] || {}).reduce((a, n) => a + n, 0));
const aquaMy = (d, pid) => { const q = aquaQuota(d, pid), u = {}; if (q > 0) for (const id in d.fish) { const n = aquaLoose(d, id); if (n > 0) u[id] = n; } return { q, g: { ...(d.gave[pid] || {}) }, u }; };
const aquaLv = f => AQUA_GOALS.filter(g => f >= g).length;
const aquaSt = d => ({ fund: d.fund, lv: aquaLv(d.fund), goals: AQUA_GOALS, fish: Object.fromEntries(Object.entries(d.fish).filter(([, f]) => f.n > 0).map(([k, f]) => [k, [f.n, f.by]])), top: Object.values(d.don).filter(x => x.g > 0 || x.f > 0).sort((a, b) => b.g - a.g).slice(0, 10).map(x => ({ n: x.n, g: x.g, f: x.f })) });
const rankHidden = new Set(); // ランキングに出さない人（本物は GameRankService の _gamerankHidden。本人には出る）
const grank = {}, cashLed = new Map(), cashPend = new Map(); let cashPool = 0;
function cashDeliver(to, ev) { const on = [...sessions].filter(o => o.pl && o.pl.id === to); if (on.length) on.forEach(o => o.send(JSON.stringify({ type: "cash77", ev }))); else { const l = cashPend.get(to) || []; l.push(ev); cashPend.set(to, l); } }
// 村のアルバイト（本物は JobService.java。お手紙は取っておき、脱走の手引きはメモリだけ）
const jobPend = new Map(), rescues = new Map(); // rescues: 村ID -> Map(inmateId -> {inmate, name, since, helper, helperName})
const jobSend = (to, o) => { for (const x of sessions) if (x.pl && x.pl.id === to) x.send(JSON.stringify(o)); };
const jobMine = s => { const v = vOf(s.pl); if (!rescues.has(v)) rescues.set(v, new Map()); return rescues.get(v); };
const jobPurge = s => { const m = jobMine(s), now = Date.now(); for (const [k, r] of m) if (now - r.since > 20 * 60000 || ![...sessions].some(o => o.pl && o.pl.id === r.inmate && !o.watch)) m.delete(k); };
const jobRs = new Map(); const jobSlow = new Map(); const slowJ = (k, ms) => { const n = Date.now(), p = jobSlow.get(k); jobSlow.set(k, n); return p != null && n - p < ms; };
// スマホコイン（本物は coin/CoinService.java と同じ約束。日付は日本時間・人ごと・村ごと）
const coinDB = new Map(), toriDB = new Map(), coinFc = [];
const COIN_SEASON = { "春": [["f_sakura98", 3, 1.5], ["f_hina98", 3, 1.5], ["f_tanpopo98", 2, 4.25], ["f_harucush98", 2, 4.25], ["f_chocho98", 2, 4.25], ["pc98_sakura", 2, 4.25]], "夏": [["f_kingyo98", 3, 1.5], ["f_furin98", 3, 1.5], ["f_suika98", 2, 4.25], ["f_mugi98", 2, 4.25], ["f_hanabi98", 2, 4.25], ["pc98_ukiwa", 2, 4.25]], "秋": [["f_tsukimi98", 3, 1.5], ["f_momiji98", 3, 1.5], ["f_donshelf98", 2, 4.25], ["f_pumpkin98", 2, 4.25], ["f_kuri98", 2, 4.25], ["pc98_donguri", 2, 4.25]], "冬": [["f_snowchan98", 3, 1.5], ["f_xtree98", 3, 1.5], ["f_yukidaruma98", 2, 4.25], ["f_yukiusagi98", 2, 4.25], ["f_mikan98", 2, 4.25], ["pc98_tonakai", 2, 4.25]] };
const COIN_COMMON = [["f_plant", 1, 16], ["f_lamp", 1, 16], ["f_rug", 1, 16], ["f_cushion", 1, 16], ["f_photo", 1, 16]];
const coinSeason = () => ["春", "夏", "秋", "冬"][Math.floor((clock.day - 1) / 7) % 4];
const coinPool = () => [...COIN_SEASON[coinSeason()], ...COIN_COMMON];
const jstDay = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const jstWeek = () => { const d = new Date(Date.now() + 9 * 3600e3); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7)); const y = d.getUTCFullYear(); return y + "-W" + Math.ceil(((d - Date.UTC(y, 0, 1)) / 86400e3 + 1) / 7); };
function coinMe(s) {
  const k = vOf(s.pl) + ":" + s.pl.id; let m = coinDB.get(k); if (!m) coinDB.set(k, m = { b: 0, pity: 0 });
  if (m.d !== jstDay()) Object.assign(m, { d: jstDay(), buy: 0, ga: 0, sp: 0 }); if (m.w !== jstWeek()) Object.assign(m, { w: jstWeek(), ws: 0 });
  if (process.env.COIN_START && !m.seeded) { m.seeded = true; m.b = +process.env.COIN_START; }
  return m;
}
function coinState(m) { const pool = coinPool(), tot = pool.reduce((a, p) => a + p[2], 0); return { type: "coin", a: "state", bal: m.b, today: { buy: m.buy, gacha: m.ga, spent: m.sp, date: m.d }, week: { spent: m.ws }, max: { buy: 100, gacha: 30, pity: 50 }, pity: m.pity, claimed: { login: m.lg === jstDay(), bingo: m.bg === jstDay(), rank: m.rk === jstWeek() }, season: coinSeason(), pool: pool.map(([id, star, w]) => ({ id, star, p: Math.round(w / tot * 10000) / 100 })) }; }
function coinFcFill() { while (coinFc.length < 7) { const d = clock.day + 1 + coinFc.length, se = Math.floor((d - 1) / 7) % 4, r = Math.random(); coinFc.push(se === 3 ? (r < .5 ? "snow" : "sun") : se === 1 ? (r < .6 ? "sun" : r < .85 ? "rain" : "storm") : (r < .62 ? "sun" : r < .9 ? "rain" : "storm")); } }
// こもれび闘鶏の果たし状（本物は jp.komorebi.duel の DuelHandler と DuelRace。村ごと・同じ約束）。/mock/duel?v=村 で中身が見られる
const duelBy = new Map();
const duelOf = v => { if (!duelBy.has(v)) duelBy.set(v, { seq: 0, ros: {}, box: [], live: [], res: {}, pay: {}, pt: {}, pd: {} }); const d = duelBy.get(v); d.box = d.box.filter(c => Date.now() - c.at <= 3 * 864e5); return d; };
const DUEL_SK = ["senko", "nobi", "saku", "nebari", "ochi", "kaze", "oikomi", "kokoro"], DUEL_ST = ["nige", "saki", "sashi", "oi"], DUEL_AB = ["spd", "sta", "pow", "gut", "wis"];
const duelName = s => String(s || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 12);
function duelChicken(c) {
  c = c || {}; const k = String(c.k || ""); if (!/^[a-z0-9]{1,16}$/.test(k)) return null;
  const ab = {}; for (const a of DUEL_AB) ab[a] = Math.max(0, Math.min(400, Math.floor(+(c.ab || {})[a] || 0)));
  const sk = [...new Set((Array.isArray(c.sk) ? c.sk : []).map(String).filter(x => DUEL_SK.includes(x)))].slice(0, 6);
  return { k, n: duelName(c.n) || "にわとり", ab, sk };
}
const duelTotal = c => DUEL_AB.reduce((p, a) => p + ((c.ab || {})[a] | 0), 0);
function duelRace(A, B) {
  let sd = (Math.random() * 2 ** 31) | 0; const rnd = () => { sd = (sd + 0x6D2B79F5) | 0; let t = Math.imul(sd ^ sd >>> 15, 1 | sd); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const PACE = { nige: [1.10, 1.02, .96], saki: [1.05, 1.02, 1.00], sashi: [.97, 1.01, 1.065], oi: [.93, 1.00, 1.115] }, NM = ["senko", "kaze", "nobi", "oikomi", "nebari", "saku", "ochi", "kokoro"];
  const R = [A, B].map(c => ({ ...c.ab, sk: new Set(c.sk), st: PACE[c.st] ? c.st : "saki" })), x = [0, 0], e = [0, 0], cm = [0, 0], fin = [-1, -1], cond = [0, 0], bl = [0, 0], bo = [1, 1], used = [[], []], ev = [], p = [[0], [0]];
  const ph = v => v < 300 ? 0 : v < 700 ? 1 : 2;
  for (let i = 0; i < 2; i++) { cond[i] = Math.floor(rnd() * 5) - 2; e[i] = 100 + R[i].sta * .6; cm[i] = 1 + cond[i] * .03; if (cond[i] < 0 && R[i].sk.has("ochi")) { cm[i] = 1; used[i][6] = 1; ev.push([0, i, "ochi"]); } if (R[i].sk.has("kokoro")) { used[i][7] = 1; ev.push([0, i, "kokoro"]); } }
  let step = 0;
  while ((fin[0] < 0 || fin[1] < 0) && step < 300) {
    step++; const sx = x.slice(); // 判断は、この歩のはじめの位置で（先に動く側が有利にならないように）
    for (let i = 0; i < 2; i++) {
      if (fin[i] >= 0) continue; const r = R[i], o = 1 - i, P = ph(x[i]), ch = Math.min(.95, .55 + r.wis / 800); let k = -1;
      if (step === 2 && !used[i][0] && r.sk.has("senko")) k = 0; else if (x[i] >= 400 && !used[i][1] && r.sk.has("kaze")) k = 1; else if (x[i] >= 750 && !used[i][2] && r.sk.has("nobi")) k = 2;
      else if (x[i] >= 700 && x[i] < sx[o] && !used[i][3] && r.sk.has("oikomi")) k = 3; else if (P === 2 && Math.abs(x[i] - sx[o]) < 25 && !used[i][4] && r.sk.has("nebari")) k = 4;
      if (k >= 0) { used[i][k] = 1; if (rnd() < ch) { bo[i] = [1.12, 1.10, 1.12, 1.15, 1.08][k]; bl[i] = [8, 8, 10, 10, 8][k]; ev.push([step, i, NM[k]]); } }
      const pace = PACE[r.st][P]; let m = pace * cm[i]; const amp = (.05 - r.wis / 400 * .03) * (used[i][7] ? .5 : 1), noise = 1 + (rnd() * 2 - 1) * amp;
      if ((r.st === "sashi" || r.st === "oi") && x[i] < sx[o] && sx[o] - x[i] < 60) m *= 1.01; // うしろにつけて風よけ
      if (e[i] <= 0) m *= .80 + r.gut / 400 * .15;
      let dx = (8 + r.spd * .02) * m * noise * (bl[i] > 0 ? bo[i] : 1);
      for (const h of [250, 500, 750]) if (x[i] < h && x[i] + dx >= h) { if (r.sk.has("saku")) { if (!used[i][5]) { used[i][5] = 1; ev.push([step, i, "saku"]); } } else dx *= .72 + .28 * Math.min(1, r.pow / 260); }
      e[i] -= pace * pace + (bl[i] > 0 ? .5 : 0); if (bl[i] > 0) bl[i]--;
      let nx = x[i] + dx; if (nx >= 1000) { fin[i] = step - 1 + (1000 - x[i]) / dx; nx = 1000; } x[i] = nx;
    }
    for (let i = 0; i < 2; i++) p[i].push(Math.round(x[i]));
  }
  for (let i = 0; i < 2; i++) if (fin[i] < 0) fin[i] = 300 + (1000 - x[i]);
  const w = fin[0] < fin[1] ? 0 : fin[1] < fin[0] ? 1 : (rnd() < .5 ? 0 : 1);
  return { e: ev, w, ph: Math.abs(fin[0] - fin[1]) < .35, d: Math.round(Math.abs(fin[0] - fin[1]) * 100) / 100, p, c: cond };
}
// アイドルの対決・カードのトレード・ファンサとはがし・グランプリ（本物は idol/IdolHandler.java）
const idolBy = new Map(), idolOf = v => { if (!idolBy.has(v)) idolBy.set(v, { seq: 0, ros: {}, box: [], res: {}, tres: {}, pt: {}, pd: {}, tops: {} }); const d = idolBy.get(v); d.box = d.box.filter(c => Date.now() - c.at < 3 * 86400e3); return d; };
const idolTr = new Map(); let idolTrSeq = 0; const idolLast = new Map(), idolFanAt = new Map();
const idolNm = (s, n) => String(s || "").replace(/[\u0000-\u001f\u007f-\u009f<>"&\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g, "").trim().slice(0, n);
const idolCl = (v, a, b) => Math.max(a, Math.min(b, Math.floor(+v || 0)));
function idolOne(c) { if (!c || typeof c !== "object") return null; const o = { nm: idolNm(c.nm, 10) || "アイドル", ty: idolCl(c.ty, 0, 3), vo: idolCl(c.vo, 0, 300), da: idolCl(c.da, 0, 300), ex: idolCl(c.ex, 0, 300), pw: idolCl(c.pw, 0, 300), lk: {} }; for (const k of ["idl", "icd", "iau"]) { const v = String((c.lk || {})[k] || ""); if (/^[0-9a-z]{1,20}$/.test(v)) o.lk[k] = v; } const mk = String((c.lk || {}).imk || ""), mpl = String((c.lk || {}).mpl || ""); if (mkOk(mk, 2688, 3000)) { o.lk.imk = mk; if (/^(?:[0-9a-f]{6}){1,19}$/.test(mpl)) o.lk.mpl = mpl; } return o; }
// 細かいメイク（v0.87.0・Java の Sanitize.mkOk と同じ）：36進数1文字＋くり返しは大文字（26進数・A＝2回）
function mkOk(s, cells, maxLen) {
  if (typeof s !== "string" || !s || s.length > maxLen) return false;
  let n = 0, i = 0, any = false;
  while (i < s.length) {
    const c = s[i++]; if (!/[0-9a-z]/.test(c)) return false;
    let run = 1;
    if (i < s.length && /[A-Z]/.test(s[i])) { let v = 0; while (i < s.length && /[A-Z]/.test(s[i])) { v = v * 26 + (s.charCodeAt(i++) - 65); if (v > 100000) return false; } run = v + 2; }
    if (c !== "0") any = true; n += run; if (n > cells) return false;
  }
  return n === cells && any;
}
const idolTot = i => i.vo + i.da + i.ex + i.pw;
const IDOL_ST = ["vo", "da", "ex"], IDOL_TYR = [2, 1, 0, -1];
function idolBattle(a, b) { const s = [a, b], sp = [false, false], wins = [0, 0], tot = [0, 0], rd = [];
  for (let k = 0; k < 3; k++) { const sc = [0, 0], used = [0, 0]; for (let i = 0; i < 2; i++) { const ty = s[i].ty; let v = s[i][IDOL_ST[k]] + s[i].pw * .4 + (IDOL_TYR[ty] === k ? 30 : ty === 3 ? 12 : 0) + Math.floor(Math.random() * 91); if (!sp[i] && (k === 2 || Math.random() < .35)) { sp[i] = true; used[i] = 1; v += 45; } sc[i] = Math.round(v); tot[i] += sc[i]; }
    if (sc[0] > sc[1]) wins[0]++; else if (sc[1] > sc[0]) wins[1]++; rd.push([sc[0], sc[1], used[0], used[1]]); }
  const w = wins[0] !== wins[1] ? (wins[0] > wins[1] ? 0 : 1) : tot[0] !== tot[1] ? (tot[0] > tot[1] ? 0 : 1) : (Math.random() < .5 ? 0 : 1); return { a: { ...a }, b: { ...b }, rd, w }; }
const idolWeek = back => { const d = new Date(Date.now() + 9 * 3600e3), wd = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - wd - 7 * back - +(process.env.IDOL_WEEK_SHIFT || 0) * 7); return d.toISOString().slice(0, 10); };
function idolLeader(d, wk) { let best = null; for (const [id, e] of Object.entries(d.pt)) if (e.wk === wk && e.wp > (best ? best.p : 0)) best = { id: +id, n: e.n, nm: e.nm, p: e.wp }; return best; }
function idolPoints(d, f, fn, fnm, t, tn, tnm, w, sa, sb) { const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), pair = Math.min(f, t) + "-" + Math.max(f, t);
  if (d.pd.day !== day) d.pd = { day, pairs: {} }; const n = d.pd.pairs[pair] || 0; if (n >= 3) return [0, 0]; d.pd.pairs[pair] = n + 1;
  const gain = 10 + idolCl((w === 0 ? sb - sa : sa - sb) / 60, 0, 10), wk = idolWeek(0), out = [0, 0];
  [[f, fn, fnm], [t, tn, tnm]].forEach(([id, n2, nm], i) => { const e = d.pt[id] = d.pt[id] || { p: 0, wp: 0 }; if (e.wk !== wk) { e.wk = wk; e.wp = 0; } const dl = i === w ? gain : 3; Object.assign(e, { n: idolNm(n2, 12), nm: idolNm(nm, 10), p: e.p + dl, wp: e.wp + dl }); out[i] = dl; });
  const top = idolLeader(d, wk); if (top) d.tops[wk] = top; return out; }
function idolCards(L) { const out = []; for (const c of (Array.isArray(L) ? L : [])) { if (out.length >= 5) break; const id = Math.floor(+(c && c.c)); if (!(id >= 0 && id <= 255)) continue; out.push({ c: id, p: c.p === 1 ? 1 : 0, s: idolNm(c.s, 10) }); } return out; }
function idolHandle(s, m) {
  if (s.watch || !(s.pl.id > 0)) return; const me = s.pl.id, V = vOf(s.pl), d = idolOf(V), a = String(m.a || ""), send = o => s.send(JSON.stringify({ type: "idol", ...o }));
  const on = id => [...sessions].some(x => x.pl && x.pl.id === id && !x.watch && vOf(x.pl) === V), toP = (id, o) => { for (const x of sessions) if (x.pl && x.pl.id === id && !x.watch && vOf(x.pl) === V) x.send(JSON.stringify({ type: "idol", ...o })); };
  const acc = id => accounts.find(x => x.id === id && !x.deleted && vOf(x) === V), now = Date.now();
  if (a === "fan" || a === "hagasu") { const pv = idolFanAt.get(me); if (pv && now - pv < 1500) return; idolFanAt.set(me, now); const to = Math.floor(+m.to || 0); if (to > 0 && to !== me && on(to)) toP(to, { ev: a, from: me, name: idolNm(s.pl.name, 12) }); return; }
  if (!["list", "put", "rank"].includes(a) && !(a === "tr" && m.op === "look")) { const pv = idolLast.get(me); idolLast.set(me, now); if (pv && now - pv < 300) return send({ ng: "少し待ってからもう一度ためしてね" }); }
  if (a === "put") { const i = idolOne(m.i); if (i) d.ros[me] = { n: idolNm(s.pl.name, 12), i }; else delete d.ros[me]; return; }
  if (a === "list") return send({ a: "list", list: Object.entries(d.ros).map(([id, r]) => [+id, r]).filter(([id]) => id !== me && acc(id)).slice(0, 40).map(([id, r]) => ({ id, owner: acc(id).name, i: r.i })) });
  if (a === "send") { const to = Math.floor(+m.to || 0), mine = idolOne(m.me); if (!to || to === me || !mine) return send({ ng: "対決状を書けなかった" }); const p = acc(to); if (!p) return send({ ng: "その人には対決状を送れないみたい" });
    const tg = (d.ros[to] || {}).i; if (!tg) return send({ ng: "その人のアイドルが見つからなかった" }); if (d.box.some(c => c.f === me && c.t === to)) return send({ ng: "その人には、もう対決状を送ってあるよ" });
    if (d.box.filter(c => c.f === me).length >= 5) return send({ ng: "送れる対決状は5通まで。返事を待とう" }); if (d.box.filter(c => c.t === to).length >= 10) return send({ ng: "その人には対決状がたまっているみたい。また今度" });
    const c = { id: ++d.seq, f: me, fn: idolNm(s.pl.name, 12), t: to, tn: p.name, at: now, a: mine, b: { ...tg } }; d.box.push(c); send({ ok: "send", c }); if (on(to)) toP(to, { ev: "in", c }); return; }
  if (a === "cancel" || a === "no") { const id = +m.id, k = a === "cancel" ? "f" : "t", i = d.box.findIndex(c => c.id === id && c[k] === me); if (i >= 0) { const c = d.box.splice(i, 1)[0], other = a === "cancel" ? c.t : c.f; if (on(other)) toP(other, { ev: "gone", id }); } return send({ ok: a, id }); }
  if (a === "yes") { const id = +m.id, i = d.box.findIndex(c => c.id === id && c.t === me); if (i < 0) return send({ ev: "gone", id }); const c = d.box.splice(i, 1)[0], mine = idolOne(m.me); if (!mine) return send({ ng: "アイドルの用意ができていないみたい" });
    const r = idolBattle(c.a, mine); r.id = id; r.at = now; Object.assign(r.a, { id: c.f, o: c.fn }); Object.assign(r.b, { id: me, o: idolNm(s.pl.name, 12) });
    r.pt = idolPoints(d, c.f, c.fn, c.a.nm, me, idolNm(s.pl.name, 12), mine.nm, r.w, idolTot(c.a), idolTot(mine));
    for (const who of [c.f, me]) { if (on(who)) toP(who, { ev: "res", r }); else { const L = d.res[who] = d.res[who] || []; L.push(r); while (L.length > 10) L.shift(); } } return; }
  if (a === "rank") { const wk = idolWeek(0), rows = Object.entries(d.pt).map(([id, e]) => [+id, e]).filter(([id]) => acc(id)).map(([id, e]) => ({ id, n: acc(id).name, nm: e.nm, p: e.p, wp: e.wk === wk ? e.wp : 0 })), mine = rows.find(r => r.id === me);
    return send({ a: "rank", all: rows.filter(r => r.p > 0).sort((x, y) => y.p - x.p).slice(0, 20), week: rows.filter(r => r.wp > 0).sort((x, y) => y.wp - x.wp).slice(0, 20), me: { p: mine ? mine.p : 0, wp: mine ? mine.wp : 0 }, ...(d.tops[idolWeek(1)] ? { sup: d.tops[idolWeek(1)] } : {}), ...(idolLeader(d, wk) ? { lead: idolLeader(d, wk) } : {}), wk }); }
  if (a === "tr") { const R = idolTr.get(V) || new Map(); idolTr.set(V, R); const op = String(m.op || ""), T0 = { a: "tr" };
    if (op === "look") return send({ ...T0, list: [...R.values()].filter(T => T.f === me || T.t === me) });
    if (op === "ask") { const to = Math.floor(+m.to || 0), p = to && to !== me ? acc(to) : null; if (!p || !on(to)) return send({ ng: "トレードは、いま同じ村でつないでいる人とだけできるよ" });
      const mineN = [...R.values()].filter(T => T.f === me || T.t === me); if (mineN.some(T => (T.f === me && T.t === to) || (T.f === to && T.t === me))) return send({ ng: "その人とは、もうトレードの話をしているよ" }); if (mineN.length >= 3) return send({ ng: "トレードは同時に3つまで" });
      const T = { id: ++idolTrSeq, f: me, fn: idolNm(s.pl.name, 12), t: to, tn: p.name, okf: false, okt: false, at: now, gf: idolCards(m.give), gt: [] }; R.set(T.id, T); send({ ...T0, ok: "ask", tr: T }); toP(to, { ...T0, ev: "in", tr: T }); return; }
    const id = +m.id, T = R.get(id); if (!T || (T.f !== me && T.t !== me)) return send({ ...T0, ev: "gone", id }); const isF = T.f === me, other = isF ? T.t : T.f;
    if (op === "put") { T[isF ? "gf" : "gt"] = idolCards(m.give); T.okf = T.okt = false; T.at = now; for (const w of [me, other]) toP(w, { ...T0, ev: "up", tr: T }); return; }
    if (op === "ok") { T[isF ? "okf" : "okt"] = true; if (T.okf && T.okt) { R.delete(id); const done = (who, get, give) => { const o = { ...T0, ev: "done", id, with: who === T.f ? T.tn : T.fn, get, give }; if (on(who)) toP(who, o); else { const L = d.tres[who] = d.tres[who] || []; L.push(o); while (L.length > 10) L.shift(); } }; done(T.f, T.gt, T.gf); done(T.t, T.gf, T.gt); } else for (const w of [me, other]) toP(w, { ...T0, ev: "up", tr: T }); return; }
    if (op === "cancel") { R.delete(id); for (const w of [me, other]) toP(w, { ...T0, ev: "gone", id }); return; } }
}
function idolWelcome(pl) { const d = idolOf(vOf(pl)), id = pl.id, R = idolTr.get(vOf(pl)) || new Map(), w = { trs: [...R.values()].filter(T => T.f === id || T.t === id).map(T => T.id), in: d.box.filter(c => c.t === id), out: d.box.filter(c => c.f === id) };
  for (const k of ["res", "tres"]) if (d[k][id] && d[k][id].length) { w[k] = d[k][id]; delete d[k][id]; } const sp = d.tops[idolWeek(1)]; if (sp) w.sup = sp; return { idolx: w }; }
const duelLast = new Map();
function duelHandle(s, m) {
  if (s.watch || !(s.pl.id > 0)) return; const me = s.pl.id, V = vOf(s.pl), d = duelOf(V), a = String(m.a || ""), send = o => s.send(JSON.stringify({ type: "duel", ...o }));
  const toP = (id, o) => { for (const x of sessions) if (x.pl && x.pl.id === id && !x.watch && vOf(x.pl) === V) x.send(JSON.stringify({ type: "duel", ...o })); }, on = id => [...sessions].some(x => x.pl && x.pl.id === id && !x.watch && vOf(x.pl) === V);
  if (a !== "list" && a !== "put" && a !== "rank" && !(a === "cup" && (m.op || "look") === "look")) { const n = Date.now(), pv = duelLast.get(me); duelLast.set(me, n); if (pv && n - pv < 400) return send({ ng: "少し待ってからもう一度ためしてね" }); }
  if (a === "put") { const L = [], ks = new Set(); for (const c of (Array.isArray(m.list) ? m.list : [])) { if (L.length >= 20) break; const o = duelChicken(c); if (o && !ks.has(o.k)) { ks.add(o.k); L.push(o); } } if (L.length) d.ros[me] = { n: duelName(s.pl.name), list: L }; else delete d.ros[me]; return; }
  if (a === "list") { const list = Object.entries(d.ros).map(([id, r]) => [+id, r]).filter(([id]) => id !== me && accounts.some(x => x.id === id && !x.deleted && vOf(x) === V)).slice(0, 40).map(([id, r]) => ({ id, owner: (accounts.find(x => x.id === id) || {}).name || r.n, chs: r.list.map(c => ({ k: c.k, n: c.n, s: duelTotal(c), sk: c.sk })) })); return send({ a: "list", list }); }
  if (a === "send") { const to = Math.floor(+m.to || 0), tk = String(m.tk || ""), st = String(m.st || ""), mine = duelChicken(m.me);
    if (!to || to === me || !mine || !DUEL_ST.includes(st)) return send({ ng: "果たし状を書けなかった" });
    const acc = accounts.find(x => x.id === to && !x.deleted); if (!acc || vOf(acc) !== V) return send({ ng: "その人には果たし状を送れないみたい" });
    const tg = ((d.ros[to] || {}).list || []).find(c => c.k === tk); if (!tg) return send({ ng: "そのにわとりは、もう牧場にいないみたい" });
    if (d.box.some(c => c.f === me && c.t === to)) return send({ ng: "その人には、もう果たし状を送ってあるよ" });
    if (d.box.filter(c => c.f === me).length >= 5) return send({ ng: "送れる果たし状は5通まで。返事を待とう" });
    if (d.box.filter(c => c.t === to).length >= 10) return send({ ng: "その人には果たし状がたまっているみたい。また今度" });
    const c = { id: ++d.seq, f: me, fn: duelName(s.pl.name), t: to, tn: acc.name, at: Date.now(), a: { ...mine, st }, b: { k: tk, n: tg.n, s: duelTotal(tg) } }; d.box.push(c);
    send({ ok: "send", c }); toP(to, { ev: "in", c }); return; }
  if (a === "cancel" || a === "no") { const id = Math.floor(+m.id || 0), by = a === "cancel" ? "f" : "t", i = d.box.findIndex(c => c.id === id && c[by] === me);
    if (i >= 0) { const c = d.box.splice(i, 1)[0]; toP(a === "cancel" ? c.t : c.f, { ev: "gone", id }); } return send({ ok: a, id }); }
  if (a === "yes") { const id = Math.floor(+m.id || 0), st = String(m.st || ""), mine = duelChicken(m.me), i = d.box.findIndex(c => c.id === id && c.t === me);
    if (i < 0) return send({ ev: "gone", id }); const c = d.box.splice(i, 1)[0];
    if (!mine || !DUEL_ST.includes(st) || mine.k !== c.b.k) return send({ ng: "そのにわとりでは受けられないみたい" });
    const L = { ...c, b2: { ...mine, st }, bets: [] }, others = [...sessions].some(x => x.pl && !x.watch && x.pl.id > 0 && vOf(x.pl) === V && x.pl.id !== me && x.pl.id !== c.f);
    if (others && d.live.length < 6) { L.until = Date.now() + DUEL_BET_MS; d.live.push(L); return duelBc(V, { ev: "open", m: duelView(L, 0) }); }
    return duelSettle(V, L); }
  if (a === "bet") { const id = Math.floor(+m.id || 0), side = +m.side, n = Math.floor(+m.n || 0);
    if ((side !== 0 && side !== 1) || n < 100 || n > 5000) return send({ ng: "賭けられなかった" });
    const L = d.live.find(x => x.id === id); if (!L) return send({ ng: "その勝負は、もう終わったみたい" });
    if (Date.now() >= L.until) return send({ ng: "もうレースが始まるよ。賭けの時間はおしまい" });
    if (L.f === me || L.t === me) return send({ ng: "自分の勝負には賭けられないよ" });
    if (L.bets.some(b => b.u === me)) return send({ ng: "この勝負には、もう賭けてあるよ" });
    L.bets.push({ u: me, side, n }); send({ ok: "bet", id, side, n }); const v = duelView(L, 0); return duelBc(V, { ev: "pool", id, pool: v.pool, k: v.k }); }
  if (a === "cup") return duelCup(s, m, V, d, send);
  if (a === "rank") { const wk = duelWeek(), rows = Object.entries(d.pt).map(([id, e]) => [+id, e]).filter(([id]) => accounts.some(x => x.id === id && !x.deleted && vOf(x) === V)).map(([id, e]) => ({ id, name: (accounts.find(x => x.id === id) || {}).name || e.n, p: e.p, wp: e.wk === wk ? e.wp : 0 }));
    const col = k => rows.filter(x => x[k] > 0).sort((x, y) => y[k] - x[k]).slice(0, 20).map(x => ({ name: x.name, v: x[k], ...(x.id === me ? { me: true } : {}) })), mine = d.pt[me] || {};
    return send({ a: "rank", all: col("p"), week: col("wp"), me: { p: mine.p || 0, wp: mine.wk === wk ? mine.wp || 0 : 0 } }); }
}
// 賭けの時間（本物は DuelHandler.BET_MS。テストでは DUEL_BET_MS=ミリ秒で短くできる）
const DUEL_BET_MS = +process.env.DUEL_BET_MS || 90000;
const duelBc = (V, o) => { const t = JSON.stringify({ type: "duel", ...o }); for (const x of sessions) if (x.pl && !x.watch && vOf(x.pl) === V) x.send(t); };
const duelOnline = (V, id) => [...sessions].some(x => x.pl && x.pl.id === id && !x.watch && vOf(x.pl) === V);
function duelView(L, me) { const pool = [0, 0]; let my = null; for (const b of L.bets) { pool[b.side ? 1 : 0] += b.n; if (b.u === me) my = { side: b.side, n: b.n }; }
  return { id: L.id, until: L.until, a: { id: L.f, o: L.fn, n: L.a.n, st: L.a.st, s: duelTotal(L.a), sk: L.a.sk }, b: { id: L.t, o: L.tn, n: L.b2.n, st: L.b2.st, s: duelTotal(L.b2), sk: L.b2.sk }, pool, k: L.bets.length, ...(my ? { my } : {}) }; }
const duelJst = () => new Date(Date.now() + 9 * 3600e3), duelDay = () => duelJst().toISOString().slice(0, 10);
const duelWeek = () => { const t = duelJst(); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
function duelPay(V, to, o) { if (duelOnline(V, to)) { for (const x of sessions) if (x.pl && x.pl.id === to && !x.watch && vOf(x.pl) === V) x.send(JSON.stringify({ type: "duel", ...o })); return; } const d = duelOf(V), L = d.pay[to] = d.pay[to] || []; L.push(o); while (L.length > 30) L.shift(); }
function duelPoints(d, L, w) {
  const day = duelDay(), pair = Math.min(L.f, L.t) + "-" + Math.max(L.f, L.t); if (d.pd.day !== day) d.pd = { day, pairs: {} };
  const n = d.pd.pairs[pair] || 0; if (n >= 3) return [0, 0]; d.pd.pairs[pair] = n + 1;
  const sa = duelTotal(L.a), sb = duelTotal(L.b2), gain = 10 + Math.max(0, Math.min(10, Math.trunc((w === 0 ? sb - sa : sa - sb) / 20))), wk = duelWeek();
  return [[L.f, L.fn], [L.t, L.tn]].map(([id, nm], i) => { const e = d.pt[id] = d.pt[id] || { n: nm, p: 0, wk, wp: 0 }; if (e.wk !== wk) { e.wk = wk; e.wp = 0; } const dl = i === w ? gain : -Math.min(4, e.p); e.n = nm; e.p += dl; e.wp = Math.max(0, e.wp + (i === w ? gain : -4)); return dl; });
}
function duelSettle(V, L) {
  const d = duelOf(V), r = { ...duelRace(L.a, L.b2), id: L.id, at: Date.now(), a: { id: L.f, o: L.fn, k: L.a.k, n: L.a.n, st: L.a.st, s: duelTotal(L.a), sk: L.a.sk }, b: { id: L.t, o: L.tn, k: L.b2.k, n: L.b2.n, st: L.b2.st, s: duelTotal(L.b2), sk: L.b2.sk } };
  const pool = [0, 0]; for (const b of L.bets) pool[b.side ? 1 : 0] += b.n; const all = pool[0] + pool[1], w = r.w; r.pool = pool;
  const own = Math.floor(all * 3 / 10); r.own = own;
  r.pt = duelPoints(d, L, w);
  for (const who of [L.f, L.t]) if (!duelOnline(V, who)) { const R2 = d.res[who] = d.res[who] || []; R2.push(r); while (R2.length > 5) R2.shift(); }
  duelBc(V, { ev: "race", r });   // レースが先、賞金があと（本物と同じ順）
  if (own > 0) duelPay(V, w === 0 ? L.f : L.t, { ev: "pay", id: L.id, why: "owner", n: own });
  for (const b of L.bets) duelPay(V, b.u, { ev: "pay", id: L.id, why: "bet", stake: b.n, n: b.side === w && pool[w] > 0 ? Math.floor(Math.floor(all * 7 / 10) * b.n / pool[w]) : 0, side: b.side });
}
setInterval(() => { for (const [V, d] of duelBy) { const due = d.live.filter(L => Date.now() >= L.until); if (!due.length) continue; d.live = d.live.filter(L => Date.now() < L.until); due.forEach(L => duelSettle(V, L)); } }, 1000);
// にわとりグランプリ（本物は DuelHandler の cup と DuelRace.runMany）。毎日 21:00（日本時間）。テストは /mock/cuprun?v=村 ですぐ走る
const CUP_PRIZE = [200000, 80000, 40000], CUP_PT = [30, 20, 10], CUP_NPC = ["ハヤテ", "コトブキ", "ツバサ", "ヒナタ", "モミジ", "ゴマ", "キナコ", "シロガネ", "アカネ", "ミドリ"];
const cupDay = () => { const t = duelJst(); if (t.getUTCHours() >= 21) t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); };
const cupSun = day => new Date(day + "T00:00:00Z").getUTCDay() === 0;
function cupOf(d) { const c = d.cup = d.cup || { day: cupDay(), ent: [] }; const want = cupDay(); if (c.day !== want && (!c.ent.length || c.day === c.done)) { c.day = want; c.ent = []; } return c; }
function cupView(c, me) { const sun = cupSun(c.day); return { day: c.day, hour: 21, max: 12, per: 2, sun, prize: CUP_PRIZE.map(x => x * (sun ? 3 : 1)), ent: c.ent.map(e => ({ u: e.u, o: e.o, k: e.c.k, n: e.c.n, st: e.c.st, s: duelTotal(e.c), ...(e.u === me ? { me: true } : {}) })), ...(c.last ? { last: { day: c.last.day, id: c.last.id, top: c.last.top } } : {}) }; }
function duelCup(s, m, V, d, send) {
  const me = s.pl.id, c = cupOf(d), op = String(m.op || "look"); let ng = null, msg = null;
  if (op === "join") { const ch = duelChicken(m.me), st = DUEL_ST.includes(String(m.st)) ? String(m.st) : "saki", mine = c.ent.filter(e => e.u === me);
    if (!ch) ng = "そのにわとりは出られないみたい"; else if (mine.some(e => e.c.k === ch.k)) ng = "その子はもう登録してあるよ"; else if (mine.length >= 2) ng = "1人 2 羽までだよ"; else if (c.ent.length >= 12) ng = "今回の登録は 12 羽でいっぱいだよ";
    else { c.ent.push({ u: me, o: duelName(s.pl.name), c: { ...ch, st } }); msg = "「" + ch.n + "」をにわとりグランプリに登録した。21:00 に走るよ"; } }
  if (op === "leave") { const k = String(m.k || ""), n0 = c.ent.length; c.ent = c.ent.filter(e => !(e.u === me && e.c.k === k)); if (c.ent.length < n0) msg = "登録をとりけした"; else ng = "とりけせる登録はないよ"; }
  send({ a: "cup", ...(ng ? { ng } : {}), ...(msg ? { msg } : {}), cup: cupView(c, me) });
}
function duelRaceMany(list) {
  // 2羽ずつの duelRace とは別に、同じ決まりのかんたん版（mock なので数はちがってよい）
  const PACE = { nige: [1.10, 1.02, .96], saki: [1.05, 1.02, 1.00], sashi: [.97, 1.01, 1.065], oi: [.93, 1.00, 1.115] }, N = list.length;
  const x = Array(N).fill(0), e = list.map(c => 100 + (c.ab.sta | 0) * .6), cond = list.map(() => Math.floor(Math.random() * 5) - 2), fin = Array(N).fill(-1), p = list.map(() => [0]), ev = [];
  let step = 0; while (fin.some(f => f < 0) && step < 300) { step++;
    for (let i = 0; i < N; i++) { if (fin[i] >= 0) continue; const c = list[i], st = PACE[c.st] ? c.st : "saki", P = x[i] < 300 ? 0 : x[i] < 700 ? 1 : 2, pace = PACE[st][P];
      let m = pace * (1 + cond[i] * .03) * (1 + (Math.random() * 2 - 1) * (.05 - (c.ab.wis | 0) / 400 * .03)); if (e[i] <= 0) m *= .80 + (c.ab.gut | 0) / 400 * .15;
      let dx = (8 + (c.ab.spd | 0) * .02) * m; for (const h of [250, 500, 750]) if (x[i] < h && x[i] + dx >= h) { if ((c.sk || []).includes("saku")) { if (!ev.some(q => q[1] === i && q[2] === "saku")) ev.push([step, i, "saku"]); } else dx *= .72 + .28 * Math.min(1, (c.ab.pow | 0) / 260); }
      if (P === 2 && (c.sk || []).includes("nobi") && !ev.some(q => q[1] === i && q[2] === "nobi") && Math.random() < .6) { ev.push([step, i, "nobi"]); dx *= 1.12; }
      e[i] -= pace * pace; let nx = x[i] + dx; if (nx >= 1000) { fin[i] = step - 1 + (1000 - x[i]) / dx; nx = 1000; } x[i] = nx; }
    for (let i = 0; i < N; i++) p[i].push(Math.round(x[i])); }
  for (let i = 0; i < N; i++) if (fin[i] < 0) fin[i] = 300 + (1000 - x[i]);
  const rank = [...Array(N).keys()].sort((a, b) => fin[a] - fin[b]);
  return { p, e: ev, rank, fin: fin.map(f => Math.round(f * 100) / 100), ph: N > 1 && Math.abs(fin[rank[0]] - fin[rank[1]]) < .35, c: cond };
}
function cupRun(V) {
  const d = duelOf(V), c = cupOf(d); if (!c.ent.length) return null; const day = c.day, sun = cupSun(day);
  const who = c.ent.map(e => ({ id: e.u, o: e.o, k: e.c.k, n: e.c.n, st: e.c.st, s: duelTotal(e.c), sk: e.c.sk, ab: e.c.ab })), npc = CUP_NPC.slice().sort(() => Math.random() - .5);
  while (who.length < 6) { const ab = {}; let t = 0; for (const a of DUEL_AB) { ab[a] = 50 + Math.floor(Math.random() * 110); t += ab[a]; } who.push({ id: 0, o: "村", k: "npc" + who.length, n: npc.shift(), st: DUEL_ST[Math.floor(Math.random() * 4)], s: t, sk: [], ab }); }
  const r = { ...duelRaceMany(who), id: "cup" + day, day, at: Date.now(), sun, n: who.map(({ ab, ...w }) => w) }, wk = duelWeek();
  r.prize = r.rank.map((i, pos) => pos < 3 && who[i].id > 0 ? CUP_PRIZE[pos] * (sun ? 3 : 1) : 0);
  r.rank.forEach((i, pos) => { const w = who[i]; if (w.id > 0 && pos < 3) { const e = d.pt[w.id] = d.pt[w.id] || { n: w.o, p: 0, wk, wp: 0 }; if (e.wk !== wk) { e.wk = wk; e.wp = 0; } e.p += CUP_PT[pos]; e.wp += CUP_PT[pos]; } });
  c.last = { day, id: r.id, top: r.rank.slice(0, 3).map((i, pos) => ({ pos: pos + 1, n: who[i].n, o: who[i].o })), r }; c.done = day; c.ent = []; c.day = cupDay(); d.cres = d.cres || {};
  duelBc(V, { ev: "cup", r });
  const seen = new Set(); r.rank.forEach((i, pos) => { const w = who[i]; if (!(w.id > 0)) return; if (!seen.has(w.id)) { seen.add(w.id); if (!duelOnline(V, w.id)) d.cres[w.id] = r.id; } if (r.prize[pos] > 0) duelPay(V, w.id, { ev: "pay", id: r.id, why: "cup", n: r.prize[pos], pos: pos + 1, cn: w.n }); });
  return r;
}
setInterval(() => { const t = duelJst(), today = t.toISOString().slice(0, 10); for (const [V, d] of duelBy) { const c = d.cup; if (c && c.ent.length && c.day !== c.done && (c.day < today || (c.day === today && t.getUTCHours() >= 21))) cupRun(V); } }, 1000);
// 村の大会（本物は jp.komorebi.tourney.TourneyService。村ごと）。/mock/tny?v=村 で中身、/mock/tnyend?v=&id= ですぐおわる
const TNY_GAMES = { blk: "こもれびブロック", tsu: "こもれびつなぎ", mrg: "マージパズル", jmp: "にわとりジャンプ", puyo: "こもれびドロップ" };
const TNY_ANY = ["フナ", "アジ", "マグロ", "タコ"], TNY_SEASON = [["イワナ", "タイ", "ヤマメ", "ニジマス", "ヒラメ"], ["ブラックバス", "タイ", "ネッタイギョ", "カツオ", "ヤマメ", "ザリガニ", "キス"], ["イワナ", "サケ", "カツオ", "サバ"], ["ワカサギ", "ブリ", "ニジマス", "ヒラメ", "ハタハタ"]];
const tnyBy = new Map(), tnyOf = v => { if (!tnyBy.has(v)) tnyBy.set(v, { seq: 0, cur: [], last: [], pend: {} }); return tnyBy.get(v); };
const tnyRank = t => Object.entries(t.ent || {}).sort((a, b) => b[1].s - a[1].s || a[1].at - b[1].at);
function tnyView(t, me) { const es = tnyRank(t), v = { id: t.id, kind: t.kind, title: t.title, host: t.host, hostName: t.hostName, purse: t.purse, start: t.start, end: t.end, ...(t.done ? { done: true } : {}), ...(t.kind === "puzzle" ? { game: t.game, gameName: TNY_GAMES[t.game] } : { fish: t.fish, rnd: !!t.rnd }), n: es.length, top: es.slice(0, 20).map(([id, e]) => ({ n: e.n, s: e.s, ...(+id === me ? { me: true } : {}) })) };
  if (t.ent && t.ent[me]) { v.in = true; v.best = t.ent[me].s; } if (t.win) v.win = t.win; if (t.pay) v.pay = t.pay; return v; }
const tnyBc = (V, o) => { const x = JSON.stringify({ type: "tny", ...o }); for (const q of sessions) if (q.pl && !q.watch && vOf(q.pl) === V) q.send(x); };
function tnyPay(V, to, t, n, why, pos) { const o = { ev: "pay", id: t.id, n, why, pos, title: t.title }; if (duelOnline(V, to)) { for (const q of sessions) if (q.pl && q.pl.id === to && !q.watch && vOf(q.pl) === V) q.send(JSON.stringify({ type: "tny", ...o })); return; } const d = tnyOf(V); (d.pend[to] = d.pend[to] || []).push(o); }
function tnyTick(V, now) { const d = tnyOf(V); for (const t of d.cur.filter(t => now >= t.end)) { d.cur = d.cur.filter(x => x !== t); t.done = true; t.pay = []; let back = 0;
    if (t.cancel) back = t.purse; else if (t.kind === "fish") { if (t.win) { t.pay.push({ pos: 1, n: t.win.n, g: t.purse }); tnyPay(V, t.win.id, t, t.purse, "win", 1); } else back = t.purse; }
    else { const es = tnyRank(t).filter(([, e]) => e.s > 0); let given = 0; es.slice(0, 3).forEach(([id, e], pos) => { const g = Math.round(t.purse * [.6, .25, .15][pos]); given += g; t.pay.push({ pos: pos + 1, n: e.n, g, s: e.s }); tnyPay(V, +id, t, g, "win", pos + 1); }); back = t.purse - given; }
    if (back > 0 && t.host > 0) tnyPay(V, t.host, t, back, "refund", 0); t.back = back; tnyBc(V, { ev: "end", t: tnyView(t, 0) }); delete t.ent; d.last.unshift(t); d.last.length = Math.min(d.last.length, 6); } }
setInterval(() => { const now = Date.now(); for (const V of tnyBy.keys()) tnyTick(V, now); }, 1000);
const tnyLast = new Map();
// 大会に入ってからの時間で出せる点の上限（本物の TourneyService.LIMIT と同じ数）
const TNY_LIMIT = { blk: [3000, 800, 10, 30000000], tsu: [1500, 700, 0, 80000], mrg: [2000, 1200, 0, 5000000], jmp: [30, 20, 0, 500000], puyo: [5000, 4000, 0, 20000000] };
function tnyHandle(s, m) {
  if (s.watch || !(s.pl.id > 0)) return; const me = s.pl.id, V = vOf(s.pl), d = tnyOf(V), a = String(m.a || ""), rid = String(m.rid || "").slice(0, 16), send = o => s.send(JSON.stringify({ type: "tny", ...o }));
  if (a === "look") return send({ st: { cur: d.cur.map(t => tnyView(t, me)), last: d.last.map(t => tnyView(t, me)), now: Date.now() } });
  // 連打よけ（本物と同じ）：スコアと「釣れた」は別に数える（ここでは止めない）。ほかは 0.3 秒に1回
  if (a !== "score" && a !== "catch") { const now = Date.now(), prev = tnyLast.get(me); tnyLast.set(me, now); if (prev && now - prev < 300) return send({ ng: "少し待ってからもう一度", rid }); }
  if (a === "host") { const kind = String(m.kind), puzzle = kind === "puzzle", mins = +m.mins, purse = Math.floor(+m.purse || 0); let fish = String(m.fish || ""), title = String(m.title || "").replace(/[\u0000-\u001f<>&"'\\]/g, "").trim().slice(0, 16);
    if (d.cur.length >= 3) return send({ ng: "いっぺんに開ける大会は 3 つまで。いまの大会がおわってからね", rid });
    if (d.cur.some(t => t.host === me)) return send({ ng: "開いている大会がおわってから、次を開けるよ", rid });
    if (!puzzle && kind !== "fish") return send({ ng: "大会の種類がわからなかった", rid });
    if (!(puzzle ? [10, 30, 60, 180] : [10, 30, 60]).includes(mins)) return send({ ng: "時間の長さがおかしいよ", rid });
    if (puzzle && !TNY_GAMES[m.game]) return send({ ng: "そのゲームでは大会を開けないよ", rid });
    if (!puzzle && m.rnd) { const P = TNY_ANY.concat(TNY_SEASON[Math.floor((clock.day - 1) / 7) % 4]); fish = P[Math.floor(Math.random() * P.length)]; }
    if (!puzzle && !/^[^\u0000-\u001f<>&"'\\\s]{1,16}$/.test(fish)) return send({ ng: "魚の名前がおかしいよ", rid });
    if (purse < 10000 || purse > 1e8 || purse % 1000) return send({ ng: "賞金は 10000〜100000000G（1,000Gきざみ）だよ", rid });
    if (!title) title = puzzle ? TNY_GAMES[m.game] + "大会" : (m.rnd ? "なぞの魚" : fish) + "釣り大会";
    const now = Date.now(), t = { id: ++d.seq, kind, title, host: me, hostName: s.pl.name, purse, start: now, end: now + mins * 60000 * (+process.env.TNY_SCALE || 1), ent: {}, ...(puzzle ? { game: m.game } : { fish, rnd: !!m.rnd }) };
    d.cur.push(t); send({ ok: "host", rid, purse }); return tnyBc(V, { ev: "new", t: tnyView(t, 0) }); }
  const t = d.cur.find(x => x.id === +m.id);
  if (a === "join") { if (!t) return send({ ng: "その大会は、もうおわったみたい", rid }); if (!t.ent[me]) { if (Object.keys(t.ent).length >= 60) return send({ ng: "参加は 60 人まで。もういっぱいだよ", rid }); t.ent[me] = { n: s.pl.name, s: 0, at: Date.now(), j: Date.now() }; } return send({ ok: "join", id: t.id, rid, t: tnyView(t, me) }); }
  if (a === "score") { if (!t || t.kind !== "puzzle" || Date.now() > t.end || !t.ent[me]) return; const v = Math.max(0, Math.min(99999999, Math.floor(+m.s || 0))); { const L = TNY_LIMIT[t.game], sec = Math.min(4 * 3600, Math.max(0, Math.floor((Date.now() - (t.ent[me].j || t.start)) / 1000))); if (L && v > Math.min(L[3], L[0] + L[1] * sec + L[2] * sec * sec)) return send({ ng: "大会に入ってからの時間にしては、点が高すぎるみたい。この点は記録できなかった", rid }); } if (v > t.ent[me].s) { t.ent[me].s = v; t.ent[me].at = Date.now(); } return send({ ok: "score", id: t.id, best: t.ent[me].s, rid }); }
  if (a === "catch") { const now = Date.now(); for (const x of d.cur) if (x.kind === "fish" && !x.win && now <= x.end && x.ent[me] && x.fish === String(m.f)) { x.win = { id: me, n: s.pl.name, at: now }; x.end = now; } return tnyTick(V, now); }
  if (a === "cancel") { if (!t || t.host !== me) return send({ ng: "とりやめられる大会はないよ", rid }); if (Object.keys(t.ent).some(id => +id !== me)) return send({ ng: "もう参加している人がいるので、とりやめられないよ", rid }); t.cancel = true; t.end = 0; tnyTick(V, Date.now()); return send({ ok: "cancel", id: t.id, rid }); }
}
function tnyWelcome(pl) { const d = tnyOf(vOf(pl)), w = { cur: d.cur.map(t => tnyView(t, pl.id)) }; if (d.pend[pl.id] && d.pend[pl.id].length) { w.pay = d.pend[pl.id]; delete d.pend[pl.id]; } return w.cur.length || w.pay ? { tny: w } : {}; }
// 通話アプリの部屋（本物は jp.komorebi.voice.CallHandler。6人まで・村ごと・メモリだけ）
const callRooms = new Map(), callWhere = new Map(); let callSeq = 0;
const callOn = (id, V) => [...sessions].some(x => x.pl && x.pl.id === id && !x.watch && vOf(x.pl) === V);
const callTo = (id, o) => { for (const x of sessions) if (x.pl && x.pl.id === id && !x.watch) x.send(JSON.stringify({ type: "call", ...o })); };
const callMembers = r => [...r.members].map(id => ({ id, name: r.names[id] || "" }));
const callRoomSend = r => { for (const id of r.members) callTo(id, { ev: "room", room: r.id, members: callMembers(r) }); };
function callLeave(me) { const r = callRooms.get(callWhere.get(me)); callWhere.delete(me); if (!r) return; r.members.delete(me); if (!r.members.size) callRooms.delete(r.id); else callRoomSend(r); }
function callHandle(s, m) {
  if (s.watch || !(s.pl.id > 0)) return; const me = s.pl.id, V = vOf(s.pl), a = String(m.a || ""), send = o => s.send(JSON.stringify({ type: "call", ...o }));
  if (a === "ring") { const to = Math.floor(+m.to || 0); if (!(to > 0) || to === me || !callOn(to, V)) return send({ ng: "その人は、いまつないでいないみたい" });
    let r = callRooms.get(callWhere.get(me)); if (!r) { callLeave(me); r = { id: "c" + (++callSeq), v: V, members: new Set([me]), names: { [me]: s.pl.name }, invited: {} }; callRooms.set(r.id, r); callWhere.set(me, r.id); callRoomSend(r); }
    if (r.members.has(to)) return; if (r.members.size >= 6) return send({ ng: "通話は 6 人までだよ" });
    r.invited[to] = Date.now(); callTo(to, { ev: "ring", room: r.id, from: me, name: s.pl.name, members: callMembers(r) }); return send({ ok: "ring", to, room: r.id }); }
  if (a === "join") { const r = callRooms.get(String(m.room)); const inv = r && r.invited[me]; if (!r || !inv || Date.now() - inv > 45000 || r.v !== V) return send({ ng: "その通話は、もうおわったみたい" }); delete r.invited[me];
    if (r.members.size >= 6) return send({ ng: "通話は 6 人までだよ" }); if (callWhere.get(me) !== r.id) callLeave(me); r.members.add(me); r.names[me] = s.pl.name; callWhere.set(me, r.id); return callRoomSend(r); }
  if (a === "decline") { const r = callRooms.get(String(m.room)); if (!r || !r.invited[me]) return; delete r.invited[me]; for (const id of r.members) callTo(id, { ev: "declined", room: r.id, id: me, name: s.pl.name }); return; }
  if (a === "leave") return callLeave(me);
  if (a === "look") { const r = callRooms.get(callWhere.get(me)); return r ? callRoomSend(r) : send({ ev: "room", room: "", members: [] }); }
}
setInterval(() => { for (const r of [...callRooms.values()]) for (const id of [...r.members]) if (!callOn(id, r.v)) { callWhere.set(id, r.id); callLeave(id); } }, 10000);   // 本物と同じ 10 秒ごと
function duelWelcome(pl) { const d = duelOf(vOf(pl)), id = pl.id, w = { in: d.box.filter(c => c.t === id), out: d.box.filter(c => c.f === id), live: d.live.map(L => duelView(L, id)) };
  if (d.res[id] && d.res[id].length) { w.res = d.res[id]; delete d.res[id]; } if (d.pay[id] && d.pay[id].length) { w.pay = d.pay[id]; delete d.pay[id]; }
  if (d.cres && d.cres[id]) { if (d.cup && d.cup.last && d.cup.last.id === d.cres[id]) w.cup = d.cup.last.r; delete d.cres[id]; }
  return w.in.length || w.out.length || w.live.length || w.res || w.pay || w.cup ? { duel: w } : {}; }
function coinHandle(s, m) {
  if (!s.pl || s.watch) return; const a = String(m.a || ""), me = coinMe(s), out = { type: "coin", a, rid: String(m.rid || "") }, send = o => s.send(JSON.stringify(o));
  if (a === "tori") { const t = m.t || {}; toriDB.set(vOf(s.pl) + ":" + s.pl.id, { name: String(t.name || "にわとり").slice(0, 12), sp: Math.max(0, Math.min(999, t.sp | 0)), jp: Math.max(0, Math.min(999, t.jp | 0)), st: Math.max(0, Math.min(999, t.st | 0)) }); return; }
  if (a === "toriList") { const V = vOf(s.pl); return send({ ...out, list: [...toriDB].filter(([k]) => +k.split(":")[0] === V && +k.split(":")[1] !== s.pl.id).slice(0, 20).map(([k, t]) => ({ ...t, id: +k.split(":")[1], owner: (accounts.find(x => x.id === +k.split(":")[1]) || {}).name || "だれか" })) }); }
  if (a === "buy") {
    const by = String(m.by || ""), n = m.n | 0; let err = null, coins = 0;
    if (by === "g") { if (n < 1 || n > 100) err = "買う数がおかしいよ"; coins = n; } else if (by === "cash") { if (n < 1 || n > 9) err = "お札の枚数がおかしいよ"; coins = n * 12; } else err = "買い方がわからない";
    if (!err && me.buy + coins > 100) err = `きょう買えるのは、あと${Math.max(0, 100 - me.buy)}コインまで（1日100コイン）`;
    if (!err) { me.buy += coins; me.b = Math.min(99999, me.b + coins); }
    send({ ...out, by, n, coins, ok: !err, ...(err ? { text: err } : {}) });
  } else if (a === "gacha") {
    const n = m.n | 0, cost = n === 1 ? 10 : 90; let err = null;
    if (n !== 1 && n !== 10) err = "回す数がおかしいよ"; else if (me.ga + n > 30) err = `きょう回せるのは、あと${Math.max(0, 30 - me.ga)}回まで（1日30回）`; else if (me.b < cost) err = `コインが足りないよ（${cost}コイン）`;
    if (err) send({ ...out, ok: false, text: err });
    else {
      const pool = coinPool(), tot = pool.reduce((x, p) => x + p[2], 0), lim = pool.filter(p => p[1] === 3), items = [];
      for (let i = 0; i < n; i++) { me.pity++; let p; if (me.pity >= 50) p = lim[Math.floor(Math.random() * lim.length)]; else { let r = Math.random() * tot; p = pool[pool.length - 1]; for (const x of pool) { r -= x[2]; if (r < 0) { p = x; break; } } } if (p[1] === 3) me.pity = 0; items.push(p[0]); }
      me.ga += n; me.b -= cost; me.sp += cost; me.ws += cost; send({ ...out, ok: true, items });
    }
  } else if (a === "spend") {
    const n = m.n | 0, what = String(m.what || ""); let err = null;
    if (n < 1 || n > 500) err = "使う数がおかしいよ"; else if (!/^[a-z0-9]{1,12}$/.test(what)) err = "使い道がわからない"; else if (me.b < n) err = `コインが足りないよ（${n}コイン）`;
    if (!err) { me.b -= n; me.sp += n; me.ws += n; }
    if (!err && what === "fc") coinFcFill();
    send({ ...out, what, ok: !err, ...(err ? { text: err } : {}), ...(!err && what === "fc" ? { fc: coinFc.slice(0, 7) } : {}) });
  } else if (a === "earn") {
    const why = String(m.why || ""); let add = 0;
    if (why === "login" && me.lg !== jstDay()) { me.lg = jstDay(); add = 5; } else if (why === "bingo" && me.bg !== jstDay()) { me.bg = jstDay(); add = 3; }
    else if (why === "rank" && me.rk !== jstWeek() && process.env.COIN_RANK === "1") { me.rk = jstWeek(); add = 10; }
    me.b = Math.min(99999, me.b + add); send({ ...out, why, n: add });
  } else if (a !== "get") return;
  send(coinState(me));
}
function jobHandle(s, m) {
  if (!s.pl || s.watch) return; const me = s.pl.id, a = String(m.a || ""), V = vOf(s.pl);
  if (a === "letter") {
    const to = +m.to | 0, k = m.k | 0, out = { type: "job", a: "letter", rid: String(m.rid || "") };
    let err = null;
    if (to === me) err = "自分あてのお手紙は届けられないよ"; else if (k < 0 || k > 6) err = "お手紙が見つからなかった"; else if (slowJ("l" + me, 1000)) err = "少し待ってから届けてね";
    else if (!accounts.some(x => x.id === to && !x.deleted && vOf(x) === V)) err = "その家の人は見つからなかった";
    if (!err) { const ev = { kind: "letter", from: me, name: s.pl.name, k }; if ([...sessions].some(o => o.pl && o.pl.id === to)) jobSend(to, { type: "job", ev }); else { const l = jobPend.get(to) || []; if (l.length < 20) l.push(ev); jobPend.set(to, l); } }
    return s.send(JSON.stringify({ ...out, ok: !err, ...(err ? { text: err } : {}) }));
  }
  const mm = jobMine(s);
  if (a === "help") {
    if (m.on) { if (slowJ("h" + me, 2000)) return; jobPurge(s); if (mm.has(me)) return; mm.set(me, { inmate: me, name: s.pl.name, since: Date.now(), helper: null, helperName: "" }); }
    else { const r = mm.get(me); if (!r) return; mm.delete(me); if (r.helper) jobSend(r.helper, { type: "job", ev: { kind: "bye", id: me } }); }
    return bc({ type: "job", ev: { kind: "help", id: me, name: s.pl.name, on: !!m.on } }, s);
  }
  if (a === "list") { if (slowJ("ls" + me, 500)) return; jobPurge(s); return s.send(JSON.stringify({ type: "job", a: "list", list: [...mm.values()].filter(r => r.inmate !== me).sort((x, y) => x.since - y.since).map(r => ({ id: r.inmate, name: r.name, busy: !!r.helper })) })); }
  if (a === "join") {
    if (slowJ("jn" + me, 800)) return; jobPurge(s); const id = +m.id | 0, r = mm.get(id), out = { type: "job", a: "joined", id };
    if (!r || id === me) return s.send(JSON.stringify({ ...out, ok: false, text: "その人の「助けて」は、もう終わったみたい" }));
    if (r.helper && r.helper !== me) return s.send(JSON.stringify({ ...out, ok: false, text: "ほかの人が助けに行っているよ" }));
    r.helper = me; r.helperName = s.pl.name; s.send(JSON.stringify({ ...out, ok: true, name: r.name })); return jobSend(id, { type: "job", ev: { kind: "joined", id: me, name: s.pl.name } });
  }
  if (a === "gift") {
    const id = +m.id | 0, g = m.g | 0, out = { type: "job", a: "gift", id }; let err = null;
    if (id === me) err = "自分には届けられないよ"; else if (g < 0 || g > 7) err = "差し入れが見つからなかった"; else if (slowJ("g" + me, 3000)) err = "少し待ってから届けてね";
    else { jobPurge(s); if (!mm.get(id)) err = "その人の「助けて」は、もう終わったみたい"; }
    if (!err) jobSend(id, { type: "job", ev: { kind: "gift", id: me, name: s.pl.name, g } });
    return s.send(JSON.stringify({ ...out, ok: !err, ...(err ? { text: err } : {}) }));
  }
  if (a === "rs") {
    { const n = Date.now(); const w = jobRs.get(me) || { t: n, c: 0 }; if (n - w.t > 1000) { w.t = n; w.c = 0; } w.c++; jobRs.set(me, w); if (w.c > 20) return; } const id = +m.id | 0, r = mm.get(id); if (!r || !r.helper) return;
    const isIn = me === r.inmate, isHe = me === r.helper; if (!isIn && !isHe) return; const to = isIn ? r.helper : r.inmate, op = String(m.op || "");
    if (op === "won") { if (!isHe) return; mm.delete(id); jobSend(to, { type: "job", ev: { kind: "freed", id: me, name: r.helperName } }); return bc({ type: "job", ev: { kind: "help", id, name: r.name, on: false } }, s); }
    if (!["flash", "hit", "miss", "next", "ready", "lost", "bye"].includes(op)) return;
    if (op === "bye") { if (isHe) r.helper = null; else mm.delete(id); }
    jobSend(to, { type: "job", ev: { kind: "rs", id, op, c: Math.max(0, Math.min(3, m.c | 0)), n: Math.max(0, Math.min(99, m.n | 0)) } });
  }
}
// イベント（本物は EventService.java。ここでは同じ約束をメモリだけで）
let ev = null; let evNext = 1; const evRewards = new Map(); // playerId -> [{id,name,rank,total,reward}]
const evAct = e => ["easter", "halloween", "christmas"].includes(e.kind) ? "collect" : e.kind === "fishing" ? "fish" : e.scoring === "collect" ? "collect" : e.scoring === "none" ? "none" : "fish";
const evVal = (e, sc) => ({ count: sc.count, kinds: sc.kinds.length, biggest: sc.best, collect: sc.collected, none: 0 })[e.scoring] ?? sc.points;
const evTop = e => [...e.scores.entries()].map(([id, sc]) => ({ id, name: sc.name, score: evVal(e, sc) })).sort((a, b) => b.score - a.score);
const evNode = (e, me) => { const sc = e.scores.get(me); return { id: e.id, name: e.name, kind: e.kind, kindName: e.kind, scoring: e.scoring, scoringName: e.scoring, activity: evAct(e), rules: e.rules, startsAt: e.startsAt, endsAt: e.endsAt, now: Date.now(), joinFee: e.joinFee, minLevel: e.minLevel, rewards: e.rewards, joined: !!sc, ...(sc ? { score: evVal(e, sc), count: sc.count, points: sc.points, kinds: sc.kinds.length, best: sc.best, collected: sc.collected } : {}), top: evTop(e).slice(0, 10).map(r => ({ name: r.name, score: r.score })), people: e.scores.size }; };
function evFinish() {
  const e = ev; if (!e) return; ev = null; const top = evTop(e), rw = e.rewards, goal = +rw.goalScore || 0;
  top.forEach((r, i) => { const spec = [i < 3 && e.scoring !== "none" ? rw["r" + (i + 1)] : "", rw.all, goal && r.score >= goal ? rw.goal : ""].filter(Boolean).join(",");
    const msg = { type: "evReward", id: e.id, name: e.name, rank: e.scoring === "none" ? 0 : i + 1, total: top.length, reward: spec };
    const on = [...sessions].filter(o => o.pl && o.pl.id === r.id); if (on.length) on.forEach(o => o.send(JSON.stringify(msg))); evRewards.set(r.id, [...(evRewards.get(r.id) || []).filter(x => x.id !== e.id), msg]); });
  for (const o of sessions) if (o.pl) { o.send(JSON.stringify({ type: "evState", event: null })); o.send(JSON.stringify({ type: "evEnd", id: e.id, name: e.name, top: top.slice(0, 3).map((r, i) => ({ rank: i + 1, name: r.name, score: r.score })) })); }
}
setInterval(() => { if (ev && Date.now() >= ev.endsAt) evFinish(); if (ev && ev.dirty) { ev.dirty = false; for (const o of sessions) if (o.pl) o.send(JSON.stringify({ type: "evBoard", id: ev.id, people: ev.scores.size, top: evTop(ev).slice(0, 10).map(r => ({ name: r.name, score: r.score })) })); } }, 1000);
if (fs.existsSync(path.join(BJ_CP, "MjBridge.class"))) {
  mj = spawn("java", ["-cp", BJ_CP, "MjBridge"], { stdio: ["pipe", "pipe", "ignore"] });
  let buf = "";
  mj.stdout.on("data", d => { buf += d.toString("utf8"); let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); const f = line.split("\t");
    if (f[0] === "A") { for (const o of sessions) if (o.pl) o.send(f[1]); } else if (f[0] === "P") { for (const o of sessions) if (o.pl && o.pl.id === +f[1]) o.send(f[2]); }
    else if (f[0] === "M") tchatDone(f[1], f[2], "mj");
    else if (f[0] === "Y") { const id = +f[1], money = +f[2], on = [...sessions].filter(o => o.pl && o.pl.id === id); if (on.length) on.forEach(o => o.send(JSON.stringify({ type: "mjPay", money, text: f[3] }))); else if (money) mjPending.set(id, (mjPending.get(id) || 0) + money); } } });
  setInterval(() => mj.stdin.write("T\t" + [...sessions].filter(o => o.pl).map(o => o.pl.id).join(",") + "\n"), 400);
  process.on("exit", () => mj.kill());
}
// 雪合戦の陣取り：本物と同じ snow/SnowWarGame.java を bj/SwBridge.java で動かす（SW_WINTER=1 でいつでも冬あつかい）
let sw = null;
if (fs.existsSync(path.join(BJ_CP, "SwBridge.class"))) {
  sw = spawn("java", ["-cp", BJ_CP, "SwBridge"], { stdio: ["pipe", "pipe", "ignore"] });
  let buf = "";
  sw.stdout.on("data", d => { buf += d.toString("utf8"); let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); const f = line.split("\t");
    if (f[0] === "A") { for (const o of sessions) if (o.pl) o.send(f[1]); } else if (f[0] === "P") { for (const o of sessions) if (o.pl && o.pl.id === +f[1]) o.send(f[2]); } } });
  setInterval(() => sw.stdin.write("T\t" + [...sessions].filter(o => o.pl).map(o => o.pl.id).join(",") + "\n"), 500);
  process.on("exit", () => sw.kill());
}
// 村の運動会：本物と同じ sports/SportsDayGame.java を bj/SdBridge.java で動かす。管理人の操作は、ためしに {"type":"sdAdmin","act":"open|start|stop"} で
let sd = null, sdLast = null; const pairAsks = new Map();
if (fs.existsSync(path.join(BJ_CP, "SdBridge.class"))) {
  sd = spawn("java", ["-cp", BJ_CP, "SdBridge"], { stdio: ["pipe", "pipe", "ignore"] });
  let buf = "";
  sd.stdout.on("data", d => { buf += d.toString("utf8"); let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); const f = line.split("\t");
    if (f[0] === "A") { try { const o = JSON.parse(f[1]); if (o.type === "sd") sdLast = o.phase === "idle" ? null : o; } catch (e) {} for (const o of sessions) if (o.pl) o.send(f[1]); } else if (f[0] === "P") { for (const o of sessions) if (o.pl && o.pl.id === +f[1]) o.send(f[2]); } } });
  setInterval(() => sd.stdin.write("T\t" + [...sessions].filter(o => o.pl).map(o => o.pl.id).join(",") + "\n"), 500);
  process.on("exit", () => sd.kill());
}
// 競どんぐり：本物と同じ casino/race/RaceGame.java を bj/RaceBridge.java で動かす。村の新聞（本物は NewsService.java）はここでメモリだけで
let race = null, raceLast = null; const raceResults = [], news = {}, newsWait = new Map();
if (fs.existsSync(path.join(BJ_CP, "RaceBridge.class"))) {
  race = spawn("java", ["-cp", BJ_CP, "RaceBridge"], { stdio: ["pipe", "pipe", "ignore"] });
  let buf = "";
  race.stdout.on("data", d => { buf += d.toString("utf8"); let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); const f = line.split("\t");
    if (f[0] === "A") { try { const m = JSON.parse(f[1]); if (m.type === "race") { raceLast = m; if (m.phase === "result" && !raceResults.some(r => r.id === m.id)) { raceResults.unshift({ id: m.id, order: m.order }); raceResults.length = Math.min(raceResults.length, 40); } } } catch (e) {} for (const o of sessions) if (o.pl) o.send(f[1]); }
    else if (f[0] === "P") { for (const o of sessions) if (o.pl && o.pl.id === +f[1]) o.send(f[2]); }
    else if (f[0] === "S") { const w = newsWait.get(f[1] + ":" + f[2]); newsWait.delete(f[1] + ":" + f[2]); if (w) { let sum = { races: 0 }; try { sum = JSON.parse(f[3]); } catch (e) {} w.s.send(JSON.stringify({ type: "news", day: +f[2], reports: w.reps, race: sum })); } } } });
  setInterval(() => race.stdin.write("T\t" + clock.day + "\t" + Math.min(1439.9, ctime()).toFixed(1) + "\n"), 500);
  process.on("exit", () => race.kill());
}
const RATE = +process.argv[5] || 1;
const clock = { day: 1, start: Date.now(), weather: "sun" };
const ctime = () => 360 + (Date.now() - clock.start) / 1000 * RATE;
const cstate = () => ({ day: clock.day, time: Math.min(1439.9, ctime()), rate: RATE, weather: clock.weather });
const sessions = new Set(); let shared = {}; let epoch = 0;
const genBy = new Map(), regrowBy = new Map();   // 村を新しくした回数（世代）と、木と岩をまだ生やしなおしていない世代
const staleProj = (k, v) => { const g = genBy.get(v) || 0; if (k.startsWith("proj:")) return g > 0; const m = /^pj(\d+):/.exec(k); return !!m && +m[1] !== g; };
// 村（本物と同じ約束：1番はこもれび村。ほかの村は村の合言葉で入る。共有の村・チャットは村ごと）
const villages = [{ id: 1, name: "こもれび村", code: "MAIN", owner: null }]; let vid = 2, curV = 1; const sharedBy = new Map([[1, shared]]), epochBy = new Map([[1, 0]]);
function useV(v) { v = v || 1; if (v === curV) return; sharedBy.set(curV, shared); epochBy.set(curV, epoch); curV = v; shared = sharedBy.get(v) || {}; epoch = epochBy.get(v) || 0; sharedBy.set(v, shared); }
const vOf = pl => (pl && pl.village) || 1;
const vView = (v, pl) => ({ id: v.id, name: v.name, main: v.id === 1, ...(v.id !== 1 && pl && vOf(pl) === v.id ? { code: v.code } : {}), owner: !!pl && v.owner === pl.id });
const newCode = () => { const C = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; let c; do { c = Array.from({ length: 6 }, () => C[Math.floor(Math.random() * C.length)]).join(""); } while (villages.some(v => v.code === c)); return c; };
const watchTokens = new Map(); let watchN = 1000; const returns = new Map(); const chat = []; const board = []; let bid = 1;
const json = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(obj === undefined ? "" : JSON.stringify(obj)); };
const body = req => new Promise(r => { let d = ""; req.on("data", c => d += c); req.on("end", () => { try { r(JSON.parse(d || "{}")); } catch (e) { r({}); } }); });
const who = req => players.get(req.headers["x-player-token"]);
const view = t => ({ ...t, playerName: t.player.name, playerId: t.player.id, player: undefined });
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x"); const p = u.pathname;
  if (p === "/" ) { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(fs.readFileSync(INDEX)); }
  if (p === "/api/version") return json(res, 200, { app: "komorebi", version: VERSION, online: sessions.size });
  // こもれび村に新しく入るときだけ招待コード。友だちの村は村の合言葉だけ。新しい村は /api/village/new（こもれび村にいる人だけ）
  const enterV = (res, V, b, founding) => {
    const name = (String(b.name || "").trim() || "たびびと").slice(0, 8), pass = String(b.pass || "").trim();
    if ([...pass].length < 4 || [...pass].length > 32) return json(res, 400, { message: "合言葉は4〜32文字で決めてね" });
    const same = founding ? [] : accounts.filter(a => a.name === name && !a.deleted && vOf(a) === V.id); let pl = same.find(a => a.pass === pass), created = false;
    if (!pl) { if (same.some(a => a.pass)) return json(res, 409, { message: "このなまえはもう使われているか、合言葉がちがいます" }); pl = same[0]; if (!pl) { pl = { id: pid++, name, village: V.id }; accounts.push(pl); created = true; } pl.pass = pass; }
    if (founding) V.owner = pl.id;
    for (const [t, a] of players) if (a === pl) players.delete(t);
    const token = crypto.randomBytes(18).toString("base64url"); players.set(token, pl); return json(res, 200, { token, id: pl.id, name: pl.name, created, village: vView(V, pl) });
  };
  if (p === "/api/join" && req.method === "POST") {
    const b = await body(req);
    if (String(b.newVillage || "").trim()) return json(res, 400, { message: "新しい村は、こもれび村にいる人が、スマホの「村」アプリから作れるよ" });
    const vc = String(b.villageCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, ""); let V = villages[0];
    if (vc) { V = villages.find(v => v.id !== 1 && v.code === vc); if (!V) return json(res, 404, { message: "村の合言葉がちがうみたい" }); }
    else if (b.inviteCode !== "komorebi") return json(res, 403, { message: "招待コードがちがいます" });
    return enterV(res, V, b, false);
  }
  if (p === "/api/village/new" && req.method === "POST") {
    const me = players.get(req.headers["x-player-token"]); if (!me) return json(res, 401, { message: "もう一度参加してください" });
    const b = await body(req);
    if (vOf(me) !== 1) return json(res, 403, { message: "新しい村を作れるのは、こもれび村にいる人だけだよ" });
    const nv = String(b.village || "").trim().slice(0, 10); if (!nv) return json(res, 400, { message: "村の名前を入れてね" });
    if ([...String(b.pass || "").trim()].length < 4) return json(res, 400, { message: "合言葉は4〜32文字で決めてね" });
    if (villages.length - 1 >= 10) return json(res, 409, { message: "村はもういっぱい（10こまで）。管理人に相談してね" });
    if (villages.some(v => v.name === nv)) return json(res, 409, { message: "その名前の村はもうあるよ" });
    const V = { id: vid++, name: nv, code: newCode(), owner: null }; villages.push(V);
    return enterV(res, V, b, true);
  }
  if (p === "/mock/delplayer") { const id = +u.searchParams.get("id"); const a = accounts.find(x => x.id === id && !x.deleted); if (!a) return json(res, 404, {}); a.deleted = true; a.pass = null; saves.delete(id);
    for (const [t, x] of [...players]) if (x === a) { players.delete(t); deletedTokens.add(t); }
    for (const o of sessions) if (o.pl && o.pl.id === id) { o.send(JSON.stringify({ type: "error", code: "deleted", text: "このキャラクターは削除されました" })); o.pl = null; o.close(); }
    return json(res, 200, { ok: true }); }
  if (p === "/mock/players") return json(res, 200, accounts.filter(a => !a.deleted).map(a => ({ id: a.id, name: a.name })));
  if (p === "/mock/saves") return json(res, 200, Object.fromEntries([...saves].map(([k, v]) => [k, { rev: v.rev, size: v.doc.length }])));
  if (p === "/mock/day") { const d = +u.searchParams.get("d"); if (d >= 1) { clock.day = d; if (u.searchParams.get("t")) clock.start = Date.now() - (+u.searchParams.get("t") - 360) / RATE * 1000; for (const o of sessions) o.pl && o.send(JSON.stringify({ type: "clock", ...cstate(), reason: "mock" })); } return json(res, 200, cstate()); }
  if (p === "/mock/jackpot") { if (u.searchParams.get("set")) jackpot = BigInt(u.searchParams.get("set")); return json(res, 200, { jackpot: String(jackpot) }); }
  if (p.startsWith("/mock/reply")) { const t = threads.find(t => t.id === +u.searchParams.get("id")); t.messages.push({ sender: "ADMIN", body: u.searchParams.get("body"), createdAt: new Date().toISOString() }); t.playerUnread = true; t.status = "WIP"; for (const s of sessions) if (s.pl && s.pl.id === t.player.id) s.send(JSON.stringify({ type: "feedbackReply", threadId: t.id, title: t.title })); return json(res, 200, {}); }
  if (p === "/mock/threads") return json(res, 200, threads.map(view));
  if (p === "/mock/idolsup") { const d = idolOf(+u.searchParams.get("v") || 1), top = idolLeader(d, idolWeek(0)); if (top) d.tops[idolWeek(1)] = top; return json(res, 200, { sup: top }); }
  if (p === "/mock/world") { if (u.searchParams.has("v")) useV(+u.searchParams.get("v")); return json(res, 200, shared); }
  if (p === "/mock/villages") return json(res, 200, villages);
  if (p === "/mock/tny") return json(res, 200, tnyOf(+u.searchParams.get("v") || 1));
  if (p === "/mock/tnyend") { const t = tnyOf(+u.searchParams.get("v") || 1).cur.find(x => x.id === +u.searchParams.get("id")); if (t) t.end = 0; return json(res, 200, { ok: !!t }); }
  if (p === "/mock/duel") return json(res, 200, duelOf(+u.searchParams.get("v") || 1));
  if (p === "/mock/cuprun") { const r = cupRun(+u.searchParams.get("v") || 1); return json(res, 200, r ? { ok: true, rank: r.rank } : { ok: false }); }
  if (p === "/mock/rankhide") { const id = +u.searchParams.get("id"); if (id) { if (u.searchParams.get("hide") === "0") rankHidden.delete(id); else rankHidden.add(id); } return json(res, 200, [...rankHidden]); }
  if (p === "/mock/raid") { const q = u.searchParams, v = +q.get("v") || 1, R = raidOf(v), act = q.get("act") || "";
    if (act === "plan") { const id = ++R.seq; R.plans.push({ id, kind: q.get("kind") || "boar", place: q.get("place") || "hill", start: Date.now() + (+q.get("in") || 0) * 1000, mins: +q.get("mins") || 10, hp: +q.get("hp") || 3000, reward: +q.get("reward") || 3000 }); bcVil(v, raidState(v)); return json(res, 200, { id }); }
    if (act === "start") { const i = R.plans.findIndex(x => x.id === +q.get("id")); if (i >= 0 && !R.cur) raidBegin(v, R.plans.splice(i, 1)[0]); }
    if (act === "stop" && R.cur) raidEnd(v, false, true);
    if (act === "hp" && R.cur) { R.cur.hp = Math.max(1, +q.get("hp") || 1); }
    return json(res, 200, { ...raidState(v), plansFull: R.plans, cur: R.cur || null }); }
  if (p === "/mock/watch") { const v = +u.searchParams.get("village") || 1; const t = "w_" + crypto.randomBytes(12).toString("base64url"); watchTokens.set(t, v); return json(res, 200, { token: t }); }
  if (p === "/mock/event/start") { const q = u.searchParams; ev = { id: evNext++, name: q.get("name") || "テスト大会", kind: q.get("kind") || "fishing", scoring: q.get("scoring") || "points", rules: q.get("rules") || "", startsAt: Date.now(), endsAt: Date.now() + (+q.get("secs") || 60) * 1000, joinFee: +q.get("fee") || 0, minLevel: +q.get("lv") || 0, rewards: { r1: q.get("r1") || "", r2: q.get("r2") || "", r3: q.get("r3") || "", all: q.get("all") || "", goal: q.get("goal") || "", goalScore: q.get("goalScore") || "0" }, scores: new Map() };
    for (const o of sessions) if (o.pl) o.send(JSON.stringify({ type: "evState", event: evNode(ev, -1) })); return json(res, 200, { id: ev.id }); }
  if (p === "/mock/event/end") { evFinish(); return json(res, 200, {}); }
  if (p === "/mock/aquaforget") { aquaOf(+u.searchParams.get("v") || 1).gave = {}; return json(res, 200, { ok: true }); }
  if (p === "/mock/aqua") { const v = +u.searchParams.get("v") || 1, d = aquaOf(v); if (u.searchParams.has("fund")) d.fund = +u.searchParams.get("fund"); return json(res, 200, aquaSt(d)); }
  if (p === "/mock/adminpay") { const id = +u.searchParams.get("id"), money = +u.searchParams.get("money") || 0, cash = +u.searchParams.get("cash") || 0, text = u.searchParams.get("text") || ""; const on = [...sessions].filter(o => o.pl && o.pl.id === id); if (on.length) on.forEach(o => o.send(JSON.stringify({ type: "adminPay", money, cash, text }))); else { const e = adminPending.get(id) || { money: 0, cash: 0 }; e.money += money; e.cash = (e.cash || 0) + cash; if (text) e.text = text; adminPending.set(id, e); } return json(res, 200, { now: on.length > 0 }); }
  if (p === "/mock/cash") { if (u.searchParams.has("pool")) cashPool = +u.searchParams.get("pool"); return json(res, 200, { pool: cashPool, led: Object.fromEntries(cashLed), pend: Object.fromEntries(cashPend), grank }); }
  if (p === "/mock/crank") { const id = +u.searchParams.get("id"); if (u.searchParams.has("a")) { const e = crank.get(id) || { a: 0, d: {} }; e.a = +u.searchParams.get("a"); if (u.searchParams.has("day")) e.d[u.searchParams.get("day")] = +u.searchParams.get("w"); crank.set(id, e); } return json(res, 200, Object.fromEntries(crank)); }
  if (p === "/mock/admingift") { const id = +u.searchParams.get("id"), items = [{ id: u.searchParams.get("item") || "f_bed", n: Math.max(1, Math.min(999, +u.searchParams.get("n") || 1)) }], text = u.searchParams.get("text") || ""; const on = [...sessions].filter(o => o.pl && o.pl.id === id); if (on.length) on.forEach(o => o.send(JSON.stringify({ type: "adminGift", items, text }))); else { const l = giftPending.get(id) || []; l.push({ items, text }); giftPending.set(id, l); } return json(res, 200, { now: on.length > 0 }); }
  if (p === "/mock/event") return json(res, 200, ev ? { ...ev, scores: Object.fromEntries(ev.scores) } : null);
  if (p === "/mock/event/rewards") return json(res, 200, Object.fromEntries(evRewards));
  if (p === "/mock/rooms") return json(res, 200, Object.fromEntries([...rooms].map(([k, r]) => [k, r])));
  // 村を新しくする（本物の SharedWorldService.renew と同じ）：共同プロジェクト・木・苗木・岩・採石場・水族館だけ最初から。家・地形・柵・道・飾り・帳簿は残す
  if (p === "/mock/renew") { const v = +u.searchParams.get("v") || 1; useV(v); for (const k of Object.keys(shared.meta || {})) if (/^(proj:|pj\d+:)/.test(k)) delete shared.meta[k]; aquaBy.delete(v); const g = (genBy.get(v) || 0) + 1; genBy.set(v, g); regrowBy.delete(v); for (const s of sessions) s.pl && vOf(s.pl) === v && s.send(JSON.stringify({ type: "worldRenew", gen: g })); return json(res, 200, { gen: g }); }
  if (p === "/mock/space") { const d = spOf(+u.searchParams.get("v") || 1); return json(res, 200, spSt(d)); }
  if (p === "/mock/lot") return json(res, 200, lotSt(lotOf(+u.searchParams.get("v") || 1)));
  if (p === "/mock/lotdraw") { const d = lotOf(+u.searchParams.get("v") || 1); if (d.cur) d.cur.draw = Date.now() - 1; lotTick(); return json(res, 200, lotSt(d)); }
  if (p === "/mock/auc") return json(res, 200, aucOf(+u.searchParams.get("v") || 1));
  if (p === "/mock/aucend") { const d = aucOf(+u.searchParams.get("v") || 1); if (d.cur) d.cur.end = Date.now() - 1; aucTick(); return json(res, 200, d); }
  if (p === "/mock/museum") return json(res, 200, musOf(+u.searchParams.get("v") || 1));
  if (p === "/mock/gen") { const v = +u.searchParams.get("v") || 1; return json(res, 200, { gen: genBy.get(v) || 0, regrow: regrowBy.get(v) || 0 }); }
  if (p === "/mock/reset") { for (const [k, r] of rooms) { if (!/,/.test(k)) continue; const o = (houseOf(k) || {}).ownerId; if (!(o > 0)) continue; const to = returns.get(o) || {}; for (const [id, n] of [...Object.entries(r.shared), ...Object.entries(r.priv)]) to[id] = (to[id] || 0) + n; returns.set(o, to); } shared = {}; for (const k of [...rooms.keys()]) if (/,/.test(k)) rooms.delete(k); epoch++; for (const s of sessions) s.pl && s.send(JSON.stringify({ type: "worldReset" })); return json(res, 200, {}); }
  if (p === "/mock/notice") { for (const s of sessions) s.pl && s.send(JSON.stringify({ type: "notice", text: u.searchParams.get("t") })); return json(res, 200, {}); }
  const pl = who(req); if (p.startsWith("/api/") && !pl) return deletedTokens.has(req.headers["x-player-token"]) ? json(res, 410, { message: "このキャラクターは削除されました" }) : json(res, 401, { message: "もう一度参加してください" });
  if (p === "/api/session") return json(res, 200, { id: pl.id, name: pl.name, version: VERSION, unread: threads.filter(t => t.player === pl && t.playerUnread).length, hasPass: !!pl.pass, village: vView(villages.find(v => v.id === vOf(pl)) || villages[0], pl) });
  if (p === "/api/village/name" || p === "/api/village/code") {
    const V = villages.find(v => v.id === vOf(pl)); if (!V || V.id === 1 || V.owner !== pl.id) return json(res, 403, { message: "村長だけができるよ" });
    if (p.endsWith("name")) { const b = await body(req); const n = String(b.name || "").trim().slice(0, 10); if (!n) return json(res, 400, { message: "村の名前を入れてね" }); if (villages.some(v => v !== V && v.name === n)) return json(res, 409, { message: "その名前の村はもうあるよ" }); V.name = n; } else V.code = newCode();
    for (const o of sessions) if (o.pl && !o.watch && vOf(o.pl) === V.id) o.send(JSON.stringify({ type: "village", village: { ...vView(V, o.pl), code: V.code } }));
    return json(res, 200, vView(V, pl)); }
  if (p === "/api/save" && req.method === "GET") { const v = saves.get(pl.id); return v ? json(res, 200, v) : json(res, 204); }
  if (p === "/api/save" && req.method === "PUT") { const b = await body(req); if (typeof b.doc !== "string" || !b.doc.trim().startsWith("{") || b.doc.length > 900000) return json(res, 400, {}); saves.set(pl.id, { doc: b.doc, rev: +b.rev || 0, savedAt: new Date().toISOString() }); return json(res, 200, { savedAt: new Date().toISOString(), rev: +b.rev || 0 }); }
  if (p === "/api/save" && req.method === "DELETE") { saves.delete(pl.id); return json(res, 204); }
  if (p === "/api/me/pass") { const b = await body(req); const pw = String(b.pass || "").trim(); if ([...pw].length < 4) return json(res, 400, { message: "合言葉は4〜32文字で決めてね" }); pl.pass = pw; return json(res, 204); }
  if (p === "/api/me/name") { const b = await body(req); pl.name = String(b.name).slice(0, 8); return json(res, 200, { id: pl.id, name: pl.name }); }
  if (p === "/api/feedback" && req.method === "GET") return json(res, 200, threads.filter(t => t.player === pl).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(view));
  if (p === "/api/feedback" && req.method === "POST") { const b = await body(req); if (!["BUG", "IDEA", "OTHER"].includes(b.category) || !b.title || !b.body) return json(res, 400, {}); const now = new Date().toISOString(); const t = { id: tid++, player: pl, category: b.category, title: b.title, status: "OPEN", context: b.context, playerUnread: false, adminUnread: true, createdAt: now, updatedAt: now, messages: [{ sender: "PLAYER", body: b.body, createdAt: now }] }; threads.push(t); return json(res, 201, view(t)); }
  if (p === "/api/board" && req.method === "GET") return json(res, 200, board.filter(b => !b.deleted).slice().reverse());
  if (p === "/api/board" && req.method === "POST") { const b = await body(req); const post = { id: bid++, playerId: pl.id, name: pl.name, body: String(b.body || "").slice(0, 200), createdAt: new Date().toISOString() }; board.push(post); for (const s of sessions) s.pl && s.send(JSON.stringify({ type: "board", id: post.id, name: post.name })); return json(res, 201, post); }
  let bd = p.match(/^\/api\/board\/(\d+)\/delete$/); if (bd) { const b = board.find(b => b.id === +bd[1] && b.playerId === pl.id); if (b) b.deleted = true; return json(res, 204); }
  let m = p.match(/^\/api\/feedback\/(\d+)\/(messages|read)$/);
  if (m) { const t = threads.find(t => t.id === +m[1] && t.player === pl); if (!t) return json(res, 404, {}); if (m[2] === "read") { t.playerUnread = false; return json(res, 204); } const b = await body(req); t.messages.push({ sender: "PLAYER", body: b.body, createdAt: new Date().toISOString() }); t.adminUnread = true; t.updatedAt = new Date().toISOString(); return json(res, 200, view(t)); }
  json(res, 404, {});
});
function advance(reason, pl) { clock.day++; clock.start = Date.now(); clock.weather = coinFc.length ? coinFc.shift() : ["sun", "rain", "sun"][clock.day % 3]; const msg = { type: "clock", ...cstate(), reason, ...(pl ? { by: pl.id, byName: pl.name } : {}) }; for (const o of sessions) o.pl && o.send(JSON.stringify(msg)); }
setInterval(() => { if (ctime() >= 1440) advance("midnight"); }, 500);
server.listen(PORT, () => console.log("mock on", PORT));
const wss = new WebSocketServer({ server, path: "/ws" });
const desc = s => ({ id: s.pl.id, name: s.pl.name, map: s.map, x: s.x, y: s.y, dir: s.dir, cfg: s.cfg || {} });
// 全員に送る：送った人（ex）の村、いなければいまの村の人にだけ
// 討伐クエスト（本物は raid/RaidService.java）。予定・討伐中・宴・前回の結果を村ごとに
const raidBy = new Map(), raidOf = v => { if (!raidBy.has(v)) raidBy.set(v, { plans: [], seq: 0, buff: 0, hitAt: {} }); return raidBy.get(v); };
const bcVil = (v, m) => { const t = JSON.stringify(m); for (const o of sessions) if (o.pl && vOf(o.pl) === v) o.send(t); };
const raidTop = (c, n) => Object.entries(c.dmg).sort((a, b) => b[1] - a[1]).slice(0, n).map(([id, d]) => ({ id: +id, name: c.names[id] || "", dmg: d }));
const raidView = c => ({ id: c.id, kind: c.kind, place: c.place, hp: c.hp, max: c.max, start: c.start, end: c.end, buff: c.buff, now: Date.now(), top: raidTop(c, 3) });
function raidState(v) { const R = raidOf(v); return { type: "raid", ev: "state", ...(R.cur ? { raid: raidView(R.cur) } : {}), plans: R.plans.slice().sort((a, b) => a.start - b.start).map(p => ({ id: p.id, kind: p.kind, place: p.place, start: p.start, mins: p.mins })), ...(R.feast && Date.now() < R.feast.until ? { feast: R.feast } : {}), buff: R.buff, ...(R.last ? { last: R.last } : {}), now: Date.now() }; }
function raidBegin(v, p) { const R = raidOf(v), now = Date.now(); R.cur = { id: p.id, kind: p.kind, place: p.place, hp: p.hp, max: p.hp, reward: p.reward, start: now, end: now + p.mins * 60000, buff: Math.min(50, R.buff), dmg: {}, names: {} }; R.buff = 0; R.feast = null; bcVil(v, { type: "raid", ev: "start", raid: raidView(R.cur) }); }
function raidEnd(v, won, stopped) { const R = raidOf(v), c = R.cur, now = Date.now(); R.cur = null; const people = Object.keys(c.dmg).length;
  const total = Object.values(c.dmg).reduce((a, b) => a + b, 0), pay = {}; if (won && total > 0) { const first = Object.entries(c.dmg).sort((a, b) => b[1] - a[1])[0][0]; for (const [id, d] of Object.entries(c.dmg)) pay[id] = Math.round(c.reward * (1 + Math.min(1, d / total * people)) * (id === first ? 1.5 : 1)); }
  R.last = { id: c.id, kind: c.kind, won, at: now, top: raidTop(c, 10), people, pay }; if (won) R.feast = { until: now + 600000, raid: c.id, dishes: [], by: {} };
  bcVil(v, { type: "raid", ev: won ? "won" : "fail", id: c.id, kind: c.kind, stopped, top: R.last.top, people, pay, ...(won ? { feast: R.feast } : {}) }); }
setInterval(() => { const now = Date.now(); for (const [v, R] of raidBy) {
  if (R.cur) { if (now >= R.cur.end) raidEnd(v, false, false); else if (R.cur.dirty && now - (R.hpAt || 0) > 500) { R.cur.dirty = false; R.hpAt = now; bcVil(v, { type: "raid", ev: "hp", id: R.cur.id, hp: R.cur.hp, max: R.cur.max, top: raidTop(R.cur, 3) }); } continue; }
  const i = R.plans.findIndex(p => p.start <= now); if (i >= 0) raidBegin(v, R.plans.splice(i, 1)[0]); } }, 1000);
const bc = (m, ex) => { const v = ex && ex.pl ? vOf(ex.pl) : curV; const t = JSON.stringify(m); for (const o of sessions) if (o !== ex && o.pl && vOf(o.pl) === v) o.send(t); };
wss.on("connection", s => {
  sessions.add(s);
  s.on("message", raw => {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (s.pl) useV(vOf(s.pl));
    if (!s.pl && m.type === "hello" && String(m.token || "").startsWith("w_")) {
      const v = watchTokens.get(m.token); if (!v) { s.send(JSON.stringify({ type: "error", code: "watch", text: "見学の期限が切れたみたい" })); return s.close(); }
      s.pl = { id: -(watchN++), name: "管理人（見学）", village: v }; s.watch = true; useV(v); Object.assign(s, { map: "village", x: 0, y: 0, dir: "down" });
      const V = villages.find(x => x.id === v) || villages[0];
      return s.send(JSON.stringify({ type: "welcome", version: VERSION, watch: true, you: { id: s.pl.id, name: s.pl.name }, village: { id: V.id, name: V.name, main: V.id === 1 }, players: [...sessions].filter(o => o !== s && o.pl && !o.watch && vOf(o.pl) === v).map(desc), world: shared, worldEpoch: epoch, chat: chat.filter(c => (c.v || 1) === v).slice(-30), clock: cstate(), raid: raidState(v), jackpot: Number(jackpot), jackpotS: String(jackpot), farms: [...farms].filter(([id]) => (accounts.find(a => a.id === id) || {}).village === v || (v === 1 && !(accounts.find(a => a.id === id) || {}).village)).map(([, f]) => f) }));
    }
    if (s.watch && m.type !== "ping") return;
    if (!s.pl) {
      if (m.type !== "hello") return;
      const pl = players.get(m.token); if (!pl) { s.send(JSON.stringify({ type: "error", code: deletedTokens.has(m.token) ? "deleted" : "auth" })); return s.close(); }
      s.pl = pl; useV(vOf(pl)); Object.assign(s, { map: m.map, x: m.x, y: m.y, dir: m.dir, cfg: m.cfg });
      const V = villages.find(x => x.id === vOf(pl)) || villages[0];
      s.send(JSON.stringify({ type: "welcome", version: VERSION, you: { id: pl.id, name: pl.name }, village: vView(V, pl), players: [...sessions].filter(o => o !== s && o.pl && !o.watch && vOf(o.pl) === vOf(pl)).map(desc), world: shared, worldEpoch: epoch, worldGen: genBy.get(vOf(pl)) || 0, ...((aucOf(vOf(pl)).pend[pl.id] || []).length ? { auc: { pay: aucOf(vOf(pl)).pend[pl.id] } } : {}), ...((lotOf(vOf(pl)).pend[pl.id] || []).length ? { lot: { pay: lotOf(vOf(pl)).pend[pl.id] } } : {}), ...(spBy.has(vOf(pl)) ? { space: { lv: spOf(vOf(pl)).lv, fund: String(spOf(vOf(pl)).fund) } } : {}), ...(regrowBy.get(vOf(pl)) ? { regrow: regrowBy.get(vOf(pl)) } : {}), ...(mjPending.has(pl.id) ? { mjPay: mjPending.get(pl.id) } : {}), ...(adminPending.has(pl.id) ? { adminPay: adminPending.get(pl.id) } : {}), ...(giftPending.has(pl.id) ? { adminGift: giftPending.get(pl.id) } : {}), ...(cashPend.has(pl.id) ? { cash77: cashPend.get(pl.id) } : {}), ...(jobPend.has(pl.id) ? { job93: jobPend.get(pl.id) } : {}), ...(ev ? { event: evNode(ev, pl.id) } : {}), evRewards: evRewards.get(pl.id) || [], chat: chat.filter(c => (c.v || 1) === vOf(pl)).slice(-30), clock: cstate(), raid: raidState(vOf(pl)), ...((d => (dmPend.delete(pl.id), d ? { dm: d } : {}))(dmPend.get(pl.id))), ...duelWelcome(pl), ...idolWelcome(pl), ...tnyWelcome(pl), ...(aquaOf(vOf(pl)).fund > 0 ? { aqua: (({ top, ...x }) => x)(aquaSt(aquaOf(vOf(pl)))) } : {}), jackpot: Number(jackpot), jackpotS: String(jackpot), ...(raceLast ? { race: raceLast } : {}), ...(sdLast ? { sd: sdLast } : {}), raceResults, farms: [...farms].filter(([id]) => id !== pl.id && vOf(accounts.find(a => a.id === id)) === vOf(pl)).map(([, f]) => f), ...(farms.get(pl.id)?.stolen?.length ? { farmStolen: farms.get(pl.id).stolen } : {}) }));
      mjPending.delete(pl.id); adminPending.delete(pl.id); giftPending.delete(pl.id); cashPend.delete(pl.id); jobPend.delete(pl.id);
      return bc({ type: "join", player: desc(s) }, s);
    }
    if (m.type === "move") { if (!/^[A-Za-z0-9:,_\-]{1,40}$/.test(String(m.map || ""))) return; Object.assign(s, { map: m.map, x: m.x, y: m.y, dir: m.dir }); bc({ type: "move", id: s.pl.id, map: m.map, x: m.x, y: m.y, dir: m.dir }, s); }
    if (m.type === "cfg") { s.cfg = m.cfg; bc({ type: "cfg", id: s.pl.id, cfg: m.cfg }, s); }
    if (m.type === "emote") bc({ type: "emote", id: s.pl.id, e: m.e }, s);
    if (m.type === "snow") { const o = { type: "snow", id: s.pl.id, x: m.x | 0, y: m.y | 0, dir: m.dir, m: String(m.m || "").slice(0, 32) }; if (m.to && m.to !== s.pl.id) o.to = m.to; bc(o, s); }
    if (m.type === "ping") s.send(JSON.stringify({ type: "pong" }));
    if (m.type === "sleep") { if (Date.now() - clock.start < 3000) return s.send(JSON.stringify({ type: "notice", text: "さっき朝になったばかり" })); advance("sleep", s.pl); }
    if (m.type === "regrow") { const v = vOf(s.pl); if (+m.gen > 0 && regrowBy.get(v) === +m.gen) regrowBy.delete(v); return; }
    // 持ち主のないものを消すのは1人1分に40こまで（本物の SharedWorldService.delAllowed と同じ・v0.87.8）
    if (m.type === "edits") { const out = [], back = []; for (const e of (m.list || []).slice(0, 300)) { if (!e || typeof e.k !== "string") continue; if (e.l === "meta" && staleProj(e.k, vOf(s.pl))) continue; shared[e.l] = shared[e.l] || {};
      if (e.l === "cfarm") { const cur = shared.cfarm?.[e.k]; const o = cur ? +(cur.o || 0) : 0; if (o > 0 && o !== s.pl.id) { back.push({ l: e.l, k: e.k, v: cur ?? null }); continue; } if (e.v != null) { const v = e.v; if (!(v.w >= 2 && v.h >= 2 && v.w <= 12 && v.h <= 12 && v.x >= 0 && v.y >= 0)) continue; e.v = { x: v.x | 0, y: v.y | 0, w: v.w | 0, h: v.h | 0, o: o > 0 ? o : s.pl.id, n: s.pl.name }; } }
      if (e.l === "houses") { const cur = shared.houses?.[e.k]; const o = cur ? +(cur.ownerId || 0) : 0; if (o > 0 && o !== s.pl.id) { back.push({ l: e.l, k: e.k, v: cur ?? null }); continue; } if (e.v != null) { if (typeof e.v !== "object") continue; e.v = { ...e.v, ownerId: o > 0 ? o : s.pl.id }; } }
      if (e.l === "decor") { const cur = shared.decor[e.k]; const ok = !cur || !cur.o || cur.o === s.pl.id; if (!ok || (e.v != null && !/^[a-z0-9_]{1,32}$/.test(String(e.v.id || "")))) { back.push({ l: e.l, k: e.k, v: cur ?? null }); continue; } if (e.v != null) { const sh = Array.isArray(e.v.s) ? [...new Set(e.v.s.map(x => Math.floor(+x)).filter(x => x > 0 && x !== s.pl.id))].slice(0, 8) : []; const stIn = e.v.id === "statue139" && e.v.st && typeof e.v.st === "object" ? e.v.st : null, bad = /[\u0000-\u001f<>&"'\\]/; const st = stIn ? { p: Math.max(0, Math.min(15, Math.floor(+stIn.p || 0))), w: [...String(stIn.w || "").replace(/[\u0000-\u001f<>&"'\\]/g, "").trim()].slice(0, 20).join(""), c: Object.fromEntries(Object.entries(stIn.c && typeof stIn.c === "object" ? stIn.c : {}).filter(([k, v]) => typeof v === "string" && (k === "mk" ? mkOk(v, 2688, 3000) : k === "mpl" ? /^([0-9a-f]{6})+$/.test(v) && v.length <= 114 : /^[A-Za-z0-9]{1,12}$/.test(k) && v.length <= 20 && !bad.test(v))).slice(0, 18)) } : null; e.v = { id: e.v.id, o: s.pl.id, n: s.pl.name, ...(sh.length ? { s: sh } : {}), ...(st ? { st } : {}) }; } } if (e.v == null && DEL_GUARD.has(e.l) && (e.k in shared[e.l]) && !delOk(s.pl.id, vOf(s.pl))) { back.push({ l: e.l, k: e.k, v: shared[e.l][e.k] }); continue; } if (e.v == null) { if (!(e.k in shared[e.l])) continue; delete shared[e.l][e.k]; } else shared[e.l][e.k] = e.v; out.push({ l: e.l, k: e.k, v: e.v == null ? null : e.v }); } if (back.length) s.send(JSON.stringify({ type: "edits", by: 0, list: back })); if (out.length) bc({ type: "edits", by: s.pl.id, list: out }, s); }
    if (m.type === "job") return jobHandle(s, m);
    if (m.type === "coin") return coinHandle(s, m);
    if (m.type === "duel") return duelHandle(s, m);
    if (m.type === "idol") return idolHandle(s, m);
    if (m.type === "raid") { const v = vOf(s.pl), R = raidOf(v), a = String(m.a || ""), now = Date.now(), id = String(s.pl.id);
      if (a === "look") { s.send(JSON.stringify(raidState(v))); return; }
      if (a === "hit" && R.cur && now < R.cur.end && R.cur.hp > 0 && s.pl.id > 0) { if (now - (R.hitAt[id] || 0) < 250) return; R.hitAt[id] = now;
        const dd = Math.round(Math.max(1, Math.min(80, Math.floor(+m.d || 0))) * (1 + R.cur.buff / 100)); R.cur.hp = Math.max(0, R.cur.hp - dd); R.cur.dmg[id] = (R.cur.dmg[id] || 0) + dd; R.cur.names[id] = s.pl.name; R.cur.dirty = true;
        if (R.cur.hp <= 0) raidEnd(v, true, false); return; }
      if (a === "dish" && R.feast && now < R.feast.until && /^[a-z0-9_]{1,32}$/.test(String(m.id || "")) && s.pl.id > 0) { const n = R.feast.by[id] || 0; if (n >= 3) return; R.feast.by[id] = n + 1;
        if (R.feast.dishes.length < 60) R.feast.dishes.push({ id: String(m.id), n: String(m.n || "").slice(0, 16), who: s.pl.name }); R.buff = Math.min(50, R.buff + 2); bcVil(v, { type: "raid", ev: "feast", feast: R.feast, buff: R.buff }); }
      return; }
    if (m.type === "grank") {
      const jst = d => new Date(Date.now() + 9 * 3600e3 - d * 86400e3).toISOString().slice(0, 10), today = jst(0), from = jst(6);
      const g = String(m.game || "");
      // v0.58.0 こもれび闘鶏：にわとりごとのスコア（list）。鍵は「人のID:にわとりのID」、本人の今のにわとりだけ残す
      if (/^[a-z0-9]{1,12}$/.test(g) && Array.isArray(m.list) && m.list.length) { const G = grank[g] = grank[g] || {}; delete G[s.pl.id]; const keep = new Set();
        for (const x of m.list.slice(0, 20)) { const k = String(x && x.k || ""), sc = Math.min(1e8, Math.floor(+x.s || 0)); if (!/^[a-z0-9]{1,16}$/.test(k) || sc <= 0) continue; const key = s.pl.id + ":" + k; keep.add(key); const e = G[key] = G[key] || { b: 0, d: {} }; e.n = String(x.n || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 12) || "にわとり"; e.b = Math.max(e.b, sc); e.d[today] = Math.max(e.d[today] || 0, sc); }
        for (const key of Object.keys(G)) if (key.startsWith(s.pl.id + ":") && !keep.has(key)) delete G[key]; }
      if (/^[a-z0-9]{1,12}$/.test(g) && +m.score > 0) { const G = grank[g] = grank[g] || {}; const e = G[s.pl.id] = G[s.pl.id] || { b: 0, d: {} }; e.b = Math.max(e.b, +m.score); e.d[today] = Math.max(e.d[today] || 0, +m.score); }
      const q = String(m.get || ""); if (/^[a-z0-9]{1,12}$/.test(q)) {
        const G = grank[q] || {}, rows = Object.entries(G).map(([key, e]) => { const id = +String(key).split(":")[0], a = accounts.find(x => x.id === id); if (!a || a.deleted || !(m.everywhere || vOf(a) === vOf(s.pl))) return null; if (rankHidden.has(id) && id !== s.pl.id) return null; const nm = m.everywhere ? `${a.name}（${(villages.find(v => v.id === vOf(a)) || villages[0]).name}）` : a.name; return { id, name: String(key).includes(":") ? `${nm}の${e.n || "にわとり"}` : nm, b: e.b, w: Math.max(0, ...Object.entries(e.d).filter(([k]) => k >= from && k <= today).map(([, v]) => v)) }; }).filter(Boolean);
        const me = {}, part = (k, tag) => { const L = rows.filter(r => r[k] > 0).sort((x, y) => y[k] - x[k] || x.id - y.id); const i = L.findIndex(r => r.id === s.pl.id); me[tag] = i >= 0 ? L[i][k] : 0; me[tag + "Rank"] = i + 1; return L.slice(0, 10).map(r => ({ name: r.name, v: r[k], ...(r.id === s.pl.id ? { me: true } : {}) })); };
        s.send(JSON.stringify({ type: "grank", board: { all: part("b", "all"), week: part("w", "week"), me, game: q, from, to: today } }));
      }
    }
    if (m.type === "pochi") {
      const to = +m.to, n = Math.floor(+m.n || 0), f = Math.max(0, Math.min(n, Math.floor(+m.f || 0))), u = Math.max(0, Math.min(n - f, Math.floor(+m.u || 0))), tgt = accounts.find(a => a.id === to && !a.deleted);
      const err = to === s.pl.id ? "自分には贈れないよ" : !(n >= 1 && n <= 200) ? "お札は1〜200枚で贈ってね" : !tgt ? "その人は見つからなかった" : null;
      if (!err) { if (f) cashLed.set(s.pl.id + ">" + to, (cashLed.get(s.pl.id + ">" + to) || 0) + f); cashDeliver(to, { kind: "pochi", from: s.pl.id, name: s.pl.name, n, f, u, msg: String(m.msg || "").slice(0, 40) }); }
      s.send(JSON.stringify({ type: "pochiOk", rid: String(m.rid || ""), ok: !err, ...(err ? { text: err } : {}) }));
    }
    if (m.type === "fakeRep") {
      const o = +m.origin, k = o + ">" + s.pl.id, have = cashLed.get(k) || 0, n = Math.min(have, Math.floor(+m.n || 0));
      if (o !== s.pl.id && n > 0) { cashLed.set(k, have - n); const on = accounts.find(a => a.id === o); cashDeliver(s.pl.id, { kind: "refund", n, name: on ? on.name : "だれか" }); cashDeliver(o, { kind: "police", n, by: s.pl.name }); }
    }
    if (m.type === "fake77") {
      if (m.act === "pass") cashPool += Math.max(0, Math.min(200, Math.floor(+m.n || 0)));
      if (m.act === "draw") { const want = Math.max(0, Math.min(200, Math.floor(+m.n || 0))), p = process.env.FAKE_P ? +process.env.FAKE_P : Math.min(.25, cashPool / (cashPool + 300)); let k = 0; for (let i = 0; i < want && k < cashPool; i++) if (Math.random() < p) k++; cashPool -= k; s.send(JSON.stringify({ type: "fake77", rid: String(m.rid || ""), k })); }
    }
    if (m.type === "crank") {
      const jst = d => new Date(Date.now() + 9 * 3600e3 - d * 86400e3).toISOString().slice(0, 10), today = jst(+(process.env.CRANK_SHIFT || 0));
      if ("total" in m || "add" in m) { const e = crank.get(s.pl.id) || { a: 0, d: {} }; if (typeof m.total === "number") e.a = m.total; const add = Math.floor(+m.add || 0), rid = String(m.rid || "").slice(0, 16); e.rids = e.rids || []; if (add && !(rid && e.rids.includes(rid))) e.d[today] = (e.d[today] || 0) + add; if (rid && !e.rids.includes(rid)) { e.rids.push(rid); if (e.rids.length > 20) e.rids.shift(); } crank.set(s.pl.id, e); s.send(JSON.stringify({ type: "crank", ok: String(m.rid || "") })); }
      if (m.get) {
        const from = jst(+(process.env.CRANK_SHIFT || 0) + 6), rows = accounts.filter(a => !a.deleted && crank.has(a.id) && (m.everywhere || vOf(a) === vOf(s.pl))).map(a => { const e = crank.get(a.id); return { id: a.id, name: m.everywhere ? `${a.name}（${(villages.find(v => v.id === vOf(a)) || villages[0]).name}）` : a.name, a: e.a, w: Object.entries(e.d).filter(([k]) => k >= from && k <= today).reduce((x, [, v]) => x + v, 0) }; });
        const me = {}, part = (k, tag) => { const win = rows.filter(r => r[k] > 0).sort((x, y) => y[k] - x[k] || x.id - y.id), lose = rows.filter(r => r[k] < 0).sort((x, y) => x[k] - y[k] || x.id - y.id); me[tag] = (rows.find(r => r.id === s.pl.id) || {})[k] || 0; me[tag + "Win"] = win.findIndex(r => r.id === s.pl.id) + 1; me[tag + "Lose"] = lose.findIndex(r => r.id === s.pl.id) + 1; const f = l => l.slice(0, 10).map(r => ({ name: r.name, v: r[k], ...(r.id === s.pl.id ? { me: true } : {}) })); return { win: f(win), lose: f(lose) }; };
        s.send(JSON.stringify({ type: "crank", board: { all: part("a", "all"), week: part("w", "week"), me, from, to: today } }));
      }
    }
    // ジャックポットは BigInt（Java の JackpotService と同じ・v0.87.4）。pot はだいたいの数・ps はぴったりの文字列
    if (m.type === "jp") { const as = /^[1-9][0-9]{0,59}$/.test(String(m.as || "")) ? BigInt(m.as) : 0n, n = Math.floor(+m.add || 0); if (as > 0n || n > 0) { jackpot = BigInt(jackpot) + (as > 0n ? as : BigInt(Math.min(n, Number.MAX_SAFE_INTEGER))); bc({ type: "jp", pot: Number(jackpot), ps: String(jackpot) }); } }
    if (m.type === "jpWin") { const won = BigInt(jackpot); jackpot = 3000n; bc({ type: "jp", pot: 3000, ps: "3000", won: Number(won), wonS: String(won), by: s.pl.id, winner: s.pl.name }); }
    if (m.type === "gift") { const to = +m.to, amt = +m.amount, rid = String(m.rid || "").slice(0, 20); const t = [...sessions].find(o => o.pl && o.pl.id === to);
      if (!(amt > 0 && amt <= Number.MAX_SAFE_INTEGER) || to === s.pl.id) s.send(JSON.stringify({ type: "giftNg", rid, text: "渡せる額は1G以上だよ" }));
      else if (!t) s.send(JSON.stringify({ type: "giftNg", rid, text: "相手がいまつないでいないみたい" }));
      else { t.send(JSON.stringify({ type: "gift", from: s.pl.id, name: s.pl.name, amount: amt })); s.send(JSON.stringify({ type: "giftOk", rid, to, amount: amt })); } }
    if (m.type === "ev") { const me = s.pl.id, send = o => s.send(JSON.stringify(o));
      if (m.act === "claim") { evRewards.set(me, (evRewards.get(me) || []).filter(x => x.id !== +m.id)); return; }
      if (m.act === "look") return send({ type: "evMe", event: ev ? evNode(ev, me) : null });
      if (!ev) return send({ type: "evNg", text: "いまは開催中のイベントがありません" });
      if (m.act === "join") { if (ev.scores.has(me)) return send({ type: "evMe", event: evNode(ev, me) }); if ((+m.level || 0) < ev.minLevel) return send({ type: "evNg", text: "評判レベルが足りない" });
        ev.scores.set(me, { name: s.pl.name, points: 0, count: 0, best: 0, collected: 0, kinds: [], last: 0 }); ev.dirty = true; return send({ type: "evMe", event: evNode(ev, me), joined: true, fee: ev.joinFee }); }
      const sc = ev.scores.get(me); if (!sc) return; const now = Date.now(), act = evAct(ev);
      if (m.act === "fish" && act === "fish" && now - sc.last >= 2500) { sc.last = now; const size = Math.floor(+m.size || 0); if (size < 1 || size > 210) return; sc.points += 50; sc.count++; if (!sc.kinds.includes(m.fish)) sc.kinds.push(String(m.fish).slice(0, 16)); sc.best = Math.max(sc.best, size); ev.dirty = true; return send({ type: "evMe", event: evNode(ev, me) }); }
      if (m.act === "collect" && act === "collect" && now - sc.last >= 700) { sc.last = now; sc.collected++; ev.dirty = true; return send({ type: "evMe", event: evNode(ev, me) }); }
      return; }
    if (m.type === "motion") { const ok = ["hoe", "axe", "pick", "can", "sword", "shovel", "plant", "fish", "catch", "status", "emote"]; if (!ok.includes(m.k)) return; const o = { type: "motion", id: s.pl.id, k: m.k }; if (m.k === "catch") o.f = String(m.f || "").slice(0, 16); if (m.k === "status") o.s = String(m.s || "").slice(0, 12); if (m.k === "emote") { if (!["wave", "bow", "clap", "jump", "dance", "sit", "sleep", "sad", "stop"].includes(m.e)) return; o.e = m.e; } toMap(s.map, o, s); }
    // ふたりでするエモート（本物は ws/PairEmoteHandler.java）
    if (m.type === "pair") { const to = Math.floor(+m.to || 0), me = s.pl.id, o2 = [...sessions].find(o => o.pl && o.pl.id === to), sendTo = (id, obj) => { for (const o of sessions) if (o.pl && o.pl.id === id) o.send(JSON.stringify(obj)); };
      if (!to || to === me) return;
      if (m.act === "ask") { if (!["hifive", "hand", "cheers"].includes(m.e)) return; if (!o2 || o2.map !== s.map || Math.abs(o2.x - s.x) + Math.abs(o2.y - s.y) > 3) { s.send(JSON.stringify({ type: "pair", act: "far", from: to })); return; } pairAsks.set(me, { to, e: m.e, at: Date.now() }); sendTo(to, { type: "pair", act: "ask", from: me, name: s.pl.name, e: m.e }); }
      else if (m.act === "ok" || m.act === "no") { const a = pairAsks.get(to); if (!a || a.to !== me || Date.now() - a.at > 20000) return; pairAsks.delete(to); if (m.act === "no") { sendTo(to, { type: "pair", act: "no", from: me, name: s.pl.name }); return; } if (!o2 || o2.map !== s.map) return; toMap(s.map, { type: "pair", act: "do", a: to, b: me, e: a.e }, null); }
      else if (m.act === "end") { const o = { type: "pair", act: "end", a: me, b: to }; toMap(s.map, o, null); if (o2 && o2.map !== s.map) o2.send(JSON.stringify(o)); } }
    if (m.type === "farm" && m.act === "steal") { const owner = Math.floor(+m.owner || 0), x = m.x | 0, y = m.y | 0, f = farms.get(owner); if (!owner || owner === s.pl.id) return;
      if (s.map !== "village" || Math.abs(s.x - x) + Math.abs(s.y - y) > 2) return s.send(JSON.stringify({ type: "farmSteal", ok: false, text: "はなれていて、手がとどかない" }));
      const i = f ? f.crops.findIndex(c => c[0] === x && c[1] === y && (c[3] | 0) >= 2) : -1; if (i < 0) return s.send(JSON.stringify({ type: "farmSteal", ok: false, text: "もう収穫されちゃったみたい" }));
      const t = f.crops[i][2]; f.crops.splice(i, 1); (f.stolen = f.stolen || []).push([x, y, t, s.pl.name]);
      s.send(JSON.stringify({ type: "farmSteal", ok: true, t, owner, name: f.name, x, y })); bc(f, null);
      for (const o of sessions) if (o.pl && o.pl.id === owner) o.send(JSON.stringify({ type: "farmStolen", items: [[x, y, t, s.pl.name]] })); return; }
    if (m.type === "farm") { const old = farms.get(s.pl.id); let pend = old && old.stolen ? old.stolen : [];
      const f = { type: "farm", id: s.pl.id, name: s.pl.name, crops: (Array.isArray(m.crops) ? m.crops : []).slice(0, 600), animals: (Array.isArray(m.animals) ? m.animals : []).slice(0, 40), pets: (Array.isArray(m.pets) ? m.pets : []).slice(0, 20).filter(x => Array.isArray(x)).map(x => [String(x[0]), x[1] | 0, String(x[2] || "").slice(0, 12), ...(/^[a-z0-9]{1,12}$/.test(String(x[3] || "")) ? [String(x[3])] : mkOk(x[4], 256, 400) ? [""] : []), ...(mkOk(x[4], 256, 400) ? [x[4]] : [])]), gh: (Array.isArray(m.gh) ? m.gh : []).slice(0, 4).filter(g => Array.isArray(g) && g[0] >= 0 && g[1] >= 0 && g[0] <= 200 && g[1] <= 200).map(g => [g[0] | 0, g[1] | 0, (Array.isArray(g[2]) ? g[2] : []).map(x => Math.floor(+x)).filter(x => x > 0).slice(0, 8)]), sl: (Array.isArray(m.sl) ? m.sl : []).filter(g => Array.isArray(g) && g[0] >= 0 && g[1] >= 0 && g[0] <= 200 && g[1] <= 200).slice(0, 4).map(g => [g[0] | 0, g[1] | 0, (Array.isArray(g[2]) ? g[2] : []).filter(Array.isArray).map(it => [String(it[0] || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 40), Math.max(0, Math.min(9999, it[1] | 0)), Math.max(0, Math.min(9007199254740991, Math.floor(+it[2] || 0)))]).filter(it => it[0]).slice(0, 6)]) };
      pend = pend.filter(p => { const i = f.crops.findIndex(c => c[0] === p[0] && c[1] === p[1] && c[2] === p[2] && (c[3] | 0) >= 2); if (i >= 0) { f.crops.splice(i, 1); return true; } return false; }); if (pend.length) f.stolen = pend;
      farms.set(s.pl.id, f); bc(f, s); }
    if (m.type === "race" && race) { if (m.act === "bet") race.stdin.write(["B", s.pl.id, String(s.pl.name).replace(/\s/g, ""), Math.floor(+m.runner || 0), String(m.kind || "").replace(/\W/g, ""), Math.floor(+m.amount || 0)].join("\t") + "\n"); else if (m.act === "look") race.stdin.write("L\t" + s.pl.id + "\n"); else if (m.act === "host" && s.pl.id > 0) race.stdin.write(["H", s.pl.id, String(s.pl.name).replace(/\s/g, ""), String(m.op || "look").replace(/\W/g, ""), String(m.title || "").replace(/[\t\n\r]/g, ""), Math.floor(+m.purse || 0), String(m.k || "").replace(/\W/g, ""), String(m.cond || "").replace(/\W/g, "")].join("\t") + "\n"); else if (m.act === "own" && s.pl.id > 0) race.stdin.write(["O", s.pl.id, String(s.pl.name).replace(/\s/g, ""), String(m.op || "list").replace(/\W/g, ""), String(m.name || "").replace(/[\t\n\r]/g, ""), String(m.k || "").replace(/\W/g, "")].join("\t") + "\n"); }
    if (m.type === "news") { const day = Math.floor(+m.day || 0);
      if (m.act === "put" && day >= clock.day - 2 && day <= clock.day && day >= 1) { (news[day] = news[day] || {})[s.pl.id] = { name: s.pl.name, items: (Array.isArray(m.items) ? m.items : []).slice(0, 12).map(it => ({ k: String(it.k || "").slice(0, 12), t: String(it.t || "").slice(0, 90), s: Math.max(0, Math.min(999, it.s | 0)) })).filter(it => it.t), sum: m.sum && typeof m.sum === "object" ? m.sum : {} }; }
      else if (m.act === "get") { const reps = Object.entries(news[day] || {}).map(([id, r]) => ({ ...r, id })); if (race) { newsWait.set(s.pl.id + ":" + day, { s, reps }); race.stdin.write("S\t" + s.pl.id + "\t" + day + "\n"); } else s.send(JSON.stringify({ type: "news", day, reports: reps, race: { races: 0 } })); } }
    if (m.type === "sd" && sd) sd.stdin.write(["C", s.pl.id, String(s.pl.name).replace(/\s/g, ""), String(m.act || "").replace(/\W/g, ""), Math.floor(+m.round), Math.floor(+m.value || 0)].join("\t") + "\n");
    if (m.type === "sdAdmin" && sd) sd.stdin.write({ open: "O", start: "S", stop: "X" }[m.act] + "\n");
    if (m.type === "sw" && sw) { const winter = process.env.SW_WINTER === "1" || Math.floor((clock.day - 1) / 7) % 4 === 3; const inV = s.map === "village"; sw.stdin.write(["C", s.pl.id, String(s.pl.name).replace(/\s/g, ""), String(m.act || "").replace(/\W/g, ""), inV ? (s.x | 0) : -9, inV ? (s.y | 0) : -9, Math.floor(+m.to || 0), winter ? 1 : 0].join("\t") + "\n"); }
    if (m.type === "mj" && mj) mj.stdin.write(["C", s.pl.id, String(s.pl.name).replace(/\s/g, ""), String(m.act || "").replace(/\W/g, ""), Math.floor(+m.a || 0), Math.floor(+m.b || 0)].join("\t") + "\n");
    if (m.type === "bj" && bj) bj.stdin.write(["C", s.pl.id, String(s.pl.name).replace(/\s/g, ""), String(m.act || "").replace(/\W/g, ""), Math.floor(+m.amount || 0)].join("\t") + "\n");
    if (m.type === "house" && m.act === "returns") { const it = returns.get(s.pl.id); returns.delete(s.pl.id); if (it && Object.keys(it).length) s.send(JSON.stringify({ type: "houseReturn", items: Object.entries(it).map(([id, n]) => ({ id, n })) })); return; }
    if (m.type === "house") { const k = String(m.key || ""); if (!KEYRE.test(k)) return; const me = s.pl.id;
      if (!houseOf(k)) return s.send(JSON.stringify({ type: "house", key: k, missing: true }));
      const owner = isOwner(k, me), rep = o => ({ type: "house", key: k, owner: o, open: !!houseOf(k).open, ...hview(k, o, me) });
      if (m.act === "send" && k !== "home") { const ok = {}; if (owner) { let r = rooms.get(k); if (!r) { r = { layout: null, shared: {}, priv: {} }; rooms.set(k, r); }
          for (const [id, n] of Object.entries(m.items || {})) { const v = Math.min(9999, Math.floor(+n || 0)); if (v > 0 && addTo(r.priv, id, v) >= 0) ok[id] = v; } }
        if (owner) s.send(JSON.stringify({ type: "houseSend", rid: String(m.rid || "").slice(0, 20), key: k, ok })); return; }
      if (m.act === "import" && k === "home") { const key = "me:" + me; let r = rooms.get(key); if (!r) { r = { layout: null, shared: {}, priv: {} }; rooms.set(key, r); } const ok = {};
        for (const [id, n] of Object.entries(m.items || {})) { const v = Math.min(9999, Math.floor(+n || 0)); if (v > 0 && addTo(r.priv, id, v) >= 0) ok[id] = v; }
        s.send(JSON.stringify({ type: "houseImport", rid: String(m.rid || "").slice(0, 20), ok })); const b = { type: "houseBox", key: k, ...hview(k, true, me) }; delete b.layout; s.send(JSON.stringify(b)); return; }
      if (m.act === "get") { if (!canEnter(k, me)) return s.send(JSON.stringify({ type: "house", key: k, locked: true })); return s.send(JSON.stringify(rep(owner))); }
      if (m.act === "put" && (owner || canEdit(k, me)) && m.layout && typeof m.layout === "object") { const text = JSON.stringify(m.layout); if (text.length > 80000) return;
        let r = rooms.get(k); const fresh = !r; if (fresh) { r = { layout: null, shared: {}, priv: {} }; rooms.set(k, r); } r.layout = text;
        if (fresh && owner && m.seed && k !== "home") { for (const [id, n] of Object.entries(m.seed.storage || {})) addTo(r.shared, id, +n); for (const [id, n] of Object.entries(m.seed.priv || {})) addTo(r.priv, id, +n); }
        s.send(JSON.stringify(rep(owner))); toHouse(k, rep(false), s); } }
    if (m.type === "box") { const k = String(m.key || ""), id = String(m.id || ""), n = Math.floor(+m.n || 0), rid = String(m.rid || "").slice(0, 20), me = s.pl.id, priv = m.box === "priv";
      const ng = t => s.send(JSON.stringify({ type: "boxNg", rid, text: t }));
      if (!KEYRE.test(k) || !houseOf(k)) return ng("その家は見つからなかった");
      const owner = isOwner(k, me); if (priv ? !owner : !canEnter(k, me)) return ng(priv ? "鍵がかかっていて開かない" : "この家の箱は使えないみたい");
      if (!priv && m.act === "take" && !canEdit(k, me)) return ng("この箱から出せるのは、持ち主と同居人だけだよ（入れるのはOK）");
      if (n < 1 || n > 9999 || !ITEMRE.test(id)) return ng("その数は入れられないよ");
      const bk = priv && k === "home" ? "me:" + me : k;
      let r = rooms.get(bk); if (!r) { r = { layout: null, shared: {}, priv: {} }; rooms.set(bk, r); } const box = priv ? r.priv : r.shared;
      if (m.act === "put") { if (addTo(box, id, n) < 0) return ng("箱がいっぱいみたい"); }
      else if (m.act === "take") { if ((box[id] || 0) < n) return ng("箱にそれだけ入っていないみたい"); box[id] -= n; if (!box[id]) delete box[id]; } else return;
      s.send(JSON.stringify({ type: "boxOk", rid, act: m.act, id, n }));
      const mine = { type: "houseBox", key: k, ...hview(k, owner, me) }; delete mine.layout; s.send(JSON.stringify(mine));
      if (bk !== k) return;
      const oth = { type: "houseBox", key: k, ...hview(k, false) }; delete oth.layout; toHouse(k, oth, s); }
    if (m.type === "tchat") { const t = String(m.text || "").slice(0, 60).trim(); if (!t) return; const rid = String(tSeq++), bridges = [mj, bj].filter(Boolean);
      if (!bridges.length) { s.send(JSON.stringify({ type: "tchatNg" })); return; }
      tReq.set(rid, { from: s.pl.id, s, left: bridges.length, msg: { type: "tchat", id: s.pl.id, name: s.pl.name, text: t, at: Date.now() } });
      for (const br of bridges) br.stdin.write(["M", s.pl.id, rid].join("\t") + "\n"); return; }
    // リサイクル品の棚（本物は recycle/RecycleHandler.java）。共有の村の _recycle（村ごと）
    if (m.type === "recycle") { if (s.watch || !(s.pl.id > 0)) return; const d = recycleBy.get(vOf(s.pl)) || (recycleBy.set(vOf(s.pl), { seq: 0, items: [] }), recycleBy.get(vOf(s.pl))); const view = () => ({ type: "recycle", items: JSON.parse(JSON.stringify(d.items)) });
      if (m.a === "list") { s.send(JSON.stringify(view())); return; }
      const now = Date.now(); if (s.rc114 && now - s.rc114 < 250) { if (m.a === "buy") s.send(JSON.stringify({ type: "recycleNg", text: "少し待ってから買ってね" })); return; } s.rc114 = now;
      if (m.a === "put") { let n = 0; for (const it of (Array.isArray(m.items) ? m.items : []).slice(0, 30)) { const id = String(it.id || ""), p = Math.floor(+it.p || 0); if (!/^[a-z0-9_]{1,40}$/.test(id) || p < 1 || p > 1e7) continue; d.items.push({ u: ++d.seq, id, p, o: s.pl.id, n: s.pl.name }); n++; }
        while (d.items.length > 80) d.items.shift(); s.send(JSON.stringify({ ...view(), ok: "put", k: String(m.k || "").slice(0, 20) })); if (n) bc(view(), s); return; }
      if (m.a === "buy") { const i = d.items.findIndex(x => x.u === Math.floor(+m.u || 0)); if (i < 0) { s.send(JSON.stringify({ type: "recycleNg", text: "その道具は、もうだれかが買ったみたい" })); s.send(JSON.stringify(view())); return; }
        const [it] = d.items.splice(i, 1); s.send(JSON.stringify({ type: "recycleOk", u: it.u, id: it.id, p: it.p })); const t = JSON.stringify(view()); for (const o of sessions) if (o.pl && vOf(o.pl) === vOf(s.pl)) o.send(t); return; }
      return; }
    // みんなの水族館（本物は aqua/AquaHandler.java）
    if (m.type === "tny") return tnyHandle(s, m);
    if (m.type === "rtc") { if (s.watch || !(s.pl.id > 0)) return; const to = Math.floor(+m.to || 0), k = String(m.k || ""); if (!(to > 0) || to === s.pl.id || !["offer", "answer", "ice", "bye"].includes(k) || JSON.stringify(m.d || null).length > 16000) return; for (const x of sessions) if (x.pl && x.pl.id === to && !x.watch && vOf(x.pl) === vOf(s.pl)) x.send(JSON.stringify({ type: "rtc", from: s.pl.id, name: s.pl.name, k, ...(m.d !== undefined ? { d: m.d } : {}) })); return; }
    if (m.type === "call") return callHandle(s, m);
    if (m.type === "cheer") { if (s.watch || !(s.pl.id > 0)) return; const to = Math.floor(+m.to || 0), k = Math.floor(+m.k); if (!(to > 0) || to === s.pl.id || !(k >= 0 && k <= 3)) return; const n = Date.now(); s.cr = s.cr && n - s.cr.t < 1000 ? s.cr : { t: n, c: 0 }; if (++s.cr.c > 4) return; for (const x of sessions) if (x.pl && x.pl.id === to && !x.watch && vOf(x.pl) === vOf(s.pl)) x.send(JSON.stringify({ type: "cheer", from: s.pl.id, name: s.pl.name, k })); return; }
    if (m.type === "auc") return aucHandle(s, m);
    if (m.type === "space") return spaceHandle(s, m);
    if (m.type === "lot") return lotHandle(s, m);
    if (m.type === "museum") return musHandle(s, m);
    if (m.type === "aqua") { if (s.watch || !(s.pl.id > 0)) return; const v = vOf(s.pl), d = aquaOf(v), rid = String(m.rid || "").slice(0, 16), send = o => s.send(JSON.stringify({ type: "aqua", ...o })), others = o => { const t = JSON.stringify({ type: "aqua", ...o }); for (const x of sessions) if (x !== s && x.pl && vOf(x.pl) === v) x.send(t); };
      if (m.a === "look") { send({ st: aquaSt(d), my: aquaMy(d, String(s.pl.id)) }); return; }
      const now = Date.now(); if (s.aq128 && now - s.aq128 < 300) { send({ ng: "少し待ってからもう一度", rid }); return; } s.aq128 = now;
      const me = () => { const k = String(s.pl.id); d.don[k] = d.don[k] || { n: s.pl.name, g: 0, f: 0 }; d.don[k].n = s.pl.name; return d.don[k]; };
      if (m.a === "give") { const g = Math.floor(+m.g || 0); if (!(g >= 1 && g <= 1e9)) { send({ ng: "募金は 1〜1,000,000,000G で", rid }); return; }
        const lv0 = aquaLv(d.fund); d.fund += g; me().g += g; const lv1 = aquaLv(d.fund); send({ ok: "give", rid, g, st: aquaSt(d) });
        if (lv1 > lv0) { const t = JSON.stringify({ type: "aqua", up: lv1, by: s.pl.name, st: aquaSt(d) }); for (const x of sessions) if (x.pl && vOf(x.pl) === v) x.send(t); } else others({ st: aquaSt(d) }); return; }
      if (m.a === "fish") { if (aquaLv(d.fund) < 1) { send({ ng: "水族館がまだ建っていないよ", rid }); return; } const id = String(m.id || ""), n = Math.floor(+m.n || 0);
        if (!/^(fish|sea)_[^\u0000-\u001f<>&"'\\\s]{1,24}$/.test(id) || !(n >= 1 && n <= 99)) { send({ ng: "その魚は寄贈できないよ", rid }); return; }
        const first = !d.fish[id]; d.fish[id] = d.fish[id] || { n: 0, by: s.pl.name }; d.fish[id].n += n; me().f += n; { const k = String(s.pl.id); d.gave[k] = d.gave[k] || {}; d.gave[k][id] = (d.gave[k][id] || 0) + n; } send({ ok: "fish", rid, id, n, first, st: aquaSt(d), my: aquaMy(d, String(s.pl.id)) }); others({ st: aquaSt(d) }); return; }
      if (m.a === "back") { const id = String(m.id || ""), n = Math.floor(+m.n || 0), k = String(s.pl.id), f = d.fish[id];
        if (!f || !(n >= 1 && n <= 99)) { send({ ng: "その魚は引きとれないよ", rid }); return; }
        const own = (d.gave[k] || {})[id] || 0, k1 = Math.min(n, own, f.n), k2 = Math.min(n - k1, aquaQuota(d, k), aquaLoose(d, id)), got = k1 + k2;
        if (got < 1) { send({ ng: "引きとれる分がないよ", rid, st: aquaSt(d), my: aquaMy(d, k) }); return; }
        f.n = Math.max(0, f.n - got); if (k1 > 0) { if (own - k1 > 0) d.gave[k][id] = own - k1; else delete d.gave[k][id]; if (!Object.keys(d.gave[k]).length) delete d.gave[k]; }
        if (d.don[k]) d.don[k].f = Math.max(0, d.don[k].f - got);
        send({ ok: "back", rid, id, n: got, st: aquaSt(d), my: aquaMy(d, k) }); others({ st: aquaSt(d) }); return; }
      return; }
    // ひとりあてのチャット（本物は ws/DmHandler.java）
    if (m.type === "dm") { const t = String(m.text || "").replace(/[\u0000-\u001f]/g, "").slice(0, 60).trim(), to = Math.floor(+m.to || 0); if (!t || !to || to === s.pl.id || s.pl.id <= 0) return;
      const a = accounts.find(x => x.id === to && !x.deleted); if (!a || vOf(a) !== vOf(s.pl)) { s.send(JSON.stringify({ type: "dmNg", text: "その人には、ひそひそを送れないみたい" })); return; }
      const line = { type: "dm", id: s.pl.id, name: s.pl.name, text: t, at: Date.now() }, on = [...sessions].filter(o => o.pl && o.pl.id === to && !o.watch);
      if (on.length) on.forEach(o => o.send(JSON.stringify(line))); else { const L = dmPend.get(to) || []; L.push({ id: line.id, name: line.name, text: t, at: line.at }); dmPend.set(to, L.slice(-20)); }
      s.send(JSON.stringify({ type: "dmOk", to, name: a.name, online: !!on.length })); return; }
    if (m.type === "chat") { const t = String(m.text || "").slice(0, 60).trim(); if (!t) return; chat.push({ name: s.pl.name, text: t, at: Date.now(), v: vOf(s.pl) }); bc({ type: "chat", id: s.pl.id, name: s.pl.name, text: t, at: Date.now() }, s); }
  });
  s.on("close", () => { sessions.delete(s); if (s.pl && !s.watch) bc({ type: "leave", id: s.pl.id }, s); });
});
