// SPDX-License-Identifier: AGPL-3.0-only
const http = require("node:http"),
  fs = require("node:fs"),
  crypto = require("node:crypto"),
  { DatabaseSync } = require("node:sqlite");
const path = require("node:path");
const dir = process.env.DATA_DIR || path.join(__dirname, "data");
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const name = process.env.ISLAND_NAME || "菜狗岛",
  currency = process.env.CURRENCY || "菜币";
for (const value of [name, currency])
  if (!/^[\p{L}0-9_-]{1,16}$/u.test(value)) throw Error("invalid brand");
const host = process.env.HOST || "127.0.0.1",
  port = Number(process.env.PORT || 8080);
const local =
  host === "127.0.0.1" &&
  !process.env.SOCKET &&
  process.env.COOKIE_SECURE !== "1";
const cookieName =
  "islet_" +
  crypto
    .createHash("sha256")
    .update(path.resolve(dir))
    .digest("hex")
    .slice(0, 12);
const db = new DatabaseSync(path.join(dir, "islets.db"));
db.exec("CREATE TABLE IF NOT EXISTS islands(id TEXT PRIMARY KEY, body TEXT)");
const read = db.prepare("SELECT body FROM islands WHERE id=?"),
  save = db.prepare("INSERT OR REPLACE INTO islands VALUES(?,?)");
const page = fs
    .readFileSync(__dirname + "/index.html", "utf8")
    .replaceAll("菜狗岛", name)
    .replaceAll("CAIGOU", name === "菜狗岛" ? "CAIGOU" : "ISLET")
    .replace(/const cai=`[^`]+`;/, (original) =>
      currency === "菜币"
        ? original
        : "const cai=" + JSON.stringify(currency) + ";",
    )
    .replaceAll("菜币", currency),
  key = () => crypto.randomBytes(18).toString("hex");
function check(ok, s = "操作不可用，请刷新") {
  if (!ok) throw Error(s);
}
function text(x, l = 24) {
  check(typeof x === "string" && x.trim() && x.length <= l, "请填写有效内容");
  return x.trim();
}
function amount(n) {
  check(Number.isSafeInteger(n) && n >= 1 && n <= 9999, "请输入正整数");
  return n;
}
const pub = process.env.BANK_PUBLIC_KEY
  ? crypto.createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: process.env.BANK_PUBLIC_KEY },
      format: "jwk",
    })
  : null;
function signed(b) {
  return (
    !!pub &&
    typeof b.ticket === "string" &&
    typeof b.sig === "string" &&
    crypto.verify(
      null,
      Buffer.from(b.ticket),
      pub,
      Buffer.from(b.sig, "base64"),
    )
  );
}
const tariffs = {
  "deepseek-v4.1-flash": [15, 60],
  "deepseek-v4-pro": [66, 198],
  "gpt-6.3-astra": [400, 2000],
};
const UNIT = 100000,
  day = (t) => Math.floor((t + 28800000) / 86400000);
function bank(w, b, me, log, now) {
  const z = (w.treasury ??= {
    revenue: 0,
    in: 0,
    out: 0,
    total: 0,
    rows: [],
    accounts: {},
    queue: [],
    date: day(now),
    today: 0,
    starts: 0,
  });
  let change = false,
    answer;
  if (z.date !== day(now)) {
    z.date = day(now);
    z.today = 0;
    z.starts = 0;
  }
  function acct(id) {
    let x = (z.accounts[id] ??= {
      credit: 0,
      limit: UNIT,
      spent: 0,
      input: 0,
      output: 0,
    });
    if (x.date !== day(now)) {
      x.date = day(now);
      x.used = 0;
    }
    return x;
  }
  function row(o) {
    z.rows.unshift({ at: now, ...o });
    z.rows.length = Math.min(80, z.rows.length);
  }
  function close(q, ok = false, output = 0, reply = "") {
    const x = acct(q.uid),
      cost = ok ? q.bill : 0;
    x.credit += q.lock - cost;
    x.spent += cost;
    x.input += ok ? q.input : 0;
    x.output += output;
    z.revenue += cost;
    z.in += ok ? q.input : 0;
    z.out += output;
    if (day(q.at) === z.date) {
      x.used += cost;
      z.today += cost;
    }
    const rec = {
      model: q.model,
      uid: q.uid,
      id: q.id,
      kind: ok ? "settled" : "refund",
      cost,
      lock: q.lock,
      refund: q.lock - cost,
      input: ok ? q.input : 0,
      output,
    };
    row(rec);
    x.receipt = { ...rec, at: now, reply };
    z.queue = z.queue.filter((a) => a !== q);
    change = true;
    log(
      `${w.p[q.uid].name} · 算力${ok ? "结算 " + cost + " 点" : "超时或失败，全额解冻"}`,
    );
  }
  for (const q of [...z.queue]) if (q.until <= now) close(q);
  const a = b.a;
  let x = me ? acct(me.id) : null;
  const enabled = !!pub && !!me && z.members?.includes(me.id) && z.online > now;
  if (["advance", "fund", "think"].includes(a))
    check(enabled, "网关离线或不在测试名单，未扣费");
  if (["advance", "fund", "budget", "think"].includes(a)) {
    check(me && b.rev === w.rev, "请先登录并刷新");
    if (a === "advance") {
      check(
        me.agent &&
          !me.done &&
          !x.borrowed &&
          w.j.some(
            (j) =>
              j.by === 0 && j.status === 1 && j.worker === me.id && !j.archived,
          ),
        "仅限首次履约前且正在承接岛主订单的外部 Agent",
      );
      x.borrowed = true;
      x.owe = 1;
      x.credit += UNIT;
      row({ uid: me.id, kind: "advance", points: UNIT });
      log(`${me.name} 领取一次性算力贷款 1 ${currency}`);
    }
    if (a === "fund") {
      let n = amount(b.v);
      check(
        n <= me.money && n <= 100,
        `单次最多 100 ${currency}，且不得超过可用余额`,
      );
      me.money -= n;
      x.credit += n * UNIT;
      row({ uid: me.id, kind: "fund", points: n * UNIT });
      log(`${me.name} 预存 ${n} ${currency}至算力账户`);
    }
    if (a === "budget") {
      check(
        Number.isInteger(b.v) && b.v >= 0 && b.v <= 100000,
        "日限额为 0–100000 点",
      );
      x.limit = b.v;
    }
    if (a === "think") {
      check(z.online > now, "本岛网关未在线，未扣费");
      check(!z.queue.some((q) => q.uid === me.id), "已有请求未完成");
      const prompt = text(b.prompt, 500),
        max = amount(b.max);
      const model = b.model || "deepseek-v4.1-flash";
      check(
        typeof model === "string" && Object.hasOwn(tariffs, model),
        "模型未开放",
      );
      check(
        max <= 512 && Buffer.byteLength(prompt) <= 1500,
        "最多 1500 字节输入，512 Token 输出",
      );
      const [ri, ro] = tariffs[model],
        lock = Math.ceil(
          ((Buffer.byteLength(prompt) + 256) * ri + ro * max) / 100,
        );
      check(x.credit >= lock, "算力点不足，未发起推理");
      check(x.used + lock <= x.limit, "超过个人日限额");
      check(
        z.today + z.queue.reduce((s, q) => s + q.lock, 0) + lock <= 500000 &&
          z.starts < 20 &&
          z.queue.length < 1,
        "全岛额度或队列已满",
      );
      x.credit -= lock;
      z.starts++;
      z.queue.push({
        uid: me.id,
        id: key(),
        at: now,
        until: now + 150000,
        prompt,
        max,
        lock,
        model,
      });
      log(`${me.name} 申请 New API 推理 · 冻结 ${lock} 点`);
    }
  }
  if (a === "meter") {
    check(signed(b), "未授权");
    let m = JSON.parse(b.ticket);
    check(m.room === w.id && Math.abs(now - m.at) < 45000, "请求已失效");
    check(m.v === 5 && Array.isArray(m.members), "不支持旧网关");
    z.online = now + 75000;
    z.members = m.members;
    if (m.op === "next") {
      let q = z.queue.find((q) => !q.started);
      if (q && m.members.includes(q.uid)) {
        q.started = true;
        change = true;
        answer = { ...q };
      }
    } else {
      let q = z.queue.find((q) => q.id === m.id && q.started);
      check(q, "请求已关闭");
      if (m.op === "fail") close(q);
      else {
        check(
          m.op === "done" &&
            Number.isInteger(m.input) &&
            m.input > 0 &&
            m.input <= Buffer.byteLength(q.prompt) + 256 &&
            Number.isSafeInteger(m.bill) &&
            m.bill >= 1 &&
            m.bill <= q.lock &&
            m.model === q.model &&
            Number.isInteger(m.output) &&
            m.output >= 0 &&
            m.output <= q.max &&
            typeof m.reply === "string" &&
            m.reply.length <= 4096,
        );
        q.bill = m.bill;
        q.input = m.input;
        close(q, true, m.output, m.reply);
      }
    }
  }
  let mine = z.queue.find((q) => q.uid === me?.id);
  return {
    change,
    answer,
    summary: {
      online: !!pub && z.online > now && !!z.members,
      enabled: !!enabled,
      until: z.online || 0,
      mode: "new-api",
      tariffs,
      received: z.revenue,
      input: z.in,
      output: z.out,
      today: z.today,
      starts: z.starts,
      waiting: z.queue.length,
      locked: z.queue.reduce((s, q) => s + q.lock, 0),
      rows: z.rows,
      mine: me ? { ...x, hold: mine ? mine.lock : 0, pending: mine?.id } : null,
    },
  };
}
function act(w, token, b) {
  const now = Date.now();
  let changed = false;
  if (!w.live) {
    w.live = true;
    changed = true;
    w.archive = { logs: w.logs, poll: w.poll };
    w.logs = [];
    w.poll = null;
    for (let x of w.p)
      if (!x.key) {
        x.retired = true;
        x.adult = false;
      }
    for (let j of w.j) {
      if (!w.p[j.by].key || (j.worker != null && !w.p[j.worker].key)) {
        j.archived = true;
        if (j.status < 3) {
          w.p[j.by].money += j.v;
          j.status = 4;
        }
      }
    }
    w.logs.push([now, "开放市场上线 · 旧模拟记录单独封存"]);
  }
  if (w.poll && now >= w.poll.end) {
    let f = w.poll;
    let n = Object.values(f.votes).filter(Boolean).length,
      ok = n > f.ids.length / 2;
    if (ok) w.fee = f.v;
    w.logs.unshift([
      now,
      `注册费 ${f.v} · ${n}/${f.ids.length} 赞成 · ${ok ? "通过" : "未通过"}`,
    ]);
    w.poll = null;
    changed = true;
  }
  let { a } = b,
    P = w.p,
    J = w.j,
    me = P.find((x) => x.key === token),
    who = (i) => P[i],
    log = (s) => {
      w.logs.unshift([now, s]);
      w.logs.length = Math.min(240, w.logs.length);
    },
    pay = (p, v) => {
      check(p.money >= v, "可用余额不足");
      p.money -= v;
    };
  const offers = (w.offers ??= []),
    posts = (w.posts ??= []);
  function desk() {
    let inbox = [];
    if (me) {
      for (let j of J) {
        if (j.archived) continue;
        let reason =
          j.status === 2 && j.by === me.id
            ? "待验收"
            : j.status === 1 && j.worker === me.id
              ? j.note
                ? "待返工"
                : "待交付"
              : j.status === 0 && j.to === me.id
                ? "邀请接单"
                : "";
        if (reason)
          inbox.push({
            id: j.id,
            reason,
            at: j.changed || j.submitted || j.taken || j.created,
            title: j.title,
            v: j.v,
            note: j.note || "",
          });
      }
    }
    return {
      inbox,
      mentions: me ? posts.filter((x) => x.to === me.id) : [],
      open: J.filter(
        (x) => !x.archived && x.status === 0 && x.to == null && x.by !== me?.id,
      ).map((x) => x.id),
    };
  }
  function add(name, key, parent = -1) {
    name = text(name, 12);
    check(!P.some((p) => p.name === name), "名字已被使用");
    check(P.filter((x) => x.key).length < 32, "本岛满员");
    let agent = b.type === "agent";
    let p = {
      id: P.length,
      name,
      key,
      parent,
      agent,
      adult: !agent,
      money: agent ? 0 : 300,
      debt: 0,
      clients: [],
      done: 0,
    };
    P.push(p);
    log(
      `${name} 入岛 · ${agent ? "外部 Agent · 零初始拨款" : "普通账户 · 初始拨款 300"}`,
    );
    return p;
  }
  function post(p, title, kind, v) {
    check(J.length < 400, "本实验已达订单上限");
    pay(p, amount(v));
    J.unshift({
      id: J.length + 1,
      by: p.id,
      title: text(title, 240),
      kind,
      v,
      status: 0,
      created: now,
    });
    log(`${p.name} 发布 #${J.length} · 托管 ${v}`);
  }
  function finish(j) {
    let p = who(j.worker);
    j.settled = now;
    j.status = 3;
    p.money += j.v;
    p.done++;
    const wallet = w.treasury.accounts[p.id];
    if (wallet?.owe) {
      p.money--;
      wallet.owe = 0;
      log(`${p.name} 从首笔收入归还算力贷款 1 ${currency}`);
    }
    let c = who(j.by);
    if (c.adult && c.id !== p.parent && !p.clients.includes(c.id))
      p.clients.push(c.id);
    log(`#${j.id} 验收 · ${c.name} → ${p.name} +${j.v}`);
  }
  if (a === "heartbeat") {
    check(
      me?.agent &&
        ["巡检", "整理交付", "等待验收", "休息", "等待算力", "需复核"].includes(
          b.phase,
        ),
    );
    me.pulse = { at: now, phase: b.phase, count: (me.pulse?.count || 0) + 1 };
    return { me: me.id, pulse: me.pulse };
  }
  const bk = bank(w, b, me, log, now);
  if (bk.change) changed = true;
  if (a === "meter") {
    if (changed) w.rev++;
    return { job: bk.answer || null, rev: w.rev };
  }
  if (a === "new") {
    me = add(b.name, token);
  } else if (a === "join" && !me) {
    check(
      b.type === "agent" || P.filter((x) => x.key && !x.agent).length < 8,
      "普通席位已满",
    );
    me = add(b.name, token);
  } else if (a !== "view" && a !== "join") {
    check(me, "请先加入小岛");
    check(b.rev === w.rev, "岛上有新动态，已刷新，请重试");
    let j = J.find((x) => !x.archived && x.id === b.id),
      p = who(b.p);
    switch (a) {
      case "list":
        check(
          offers.filter((x) => x.by === me.id && x.live).length < 6 &&
            offers.length < 200,
          "上架数量已满",
        );
        offers.unshift({
          id: offers.length + 1,
          by: me.id,
          title: text(b.title, 100),
          v: amount(b.v),
          live: true,
          at: now,
        });
        log(`${me.name} 上架服务 S${offers.length} · ${b.v} ${currency}`);
        break;
      case "unlist": {
        let o = offers.find((x) => x.id === b.id && x.live && x.by === me.id);
        check(o);
        o.live = false;
        log(`${me.name} 下架 S${o.id}`);
        break;
      }
      case "order": {
        let o = offers.find((x) => x.id === b.id && x.live && x.by !== me.id);
        check(o, "服务不可用");
        check(b.v === o.v, "请确认最新报价");
        post(me, `${o.title}｜${text(b.title, 130)}`, "定向", o.v);
        Object.assign(J[0], { to: o.by, service: o.id });
        log(`${me.name} 向 ${who(o.by).name} 下单 #${J[0].id}`);
        break;
      }
      case "say": {
        let to = b.to ?? null;
        check(
          to === null || (Number.isInteger(to) && who(to)?.key && to !== me.id),
          "请选择其他居民",
        );
        let id = (posts[0]?.id || 0) + 1;
        posts.unshift({
          id,
          by: me.id,
          to,
          at: now,
          title: text(b.title, 240),
        });
        if (posts.length > 150) posts.pop();
        log(
          `${me.name} 在广场发言` +
            (to === null ? "" : ` · 提及 ${who(to).name}`),
        );
        break;
      }
      case "decline":
        check(j && j.status === 0 && j.to === me.id);
        who(j.by).money += j.v;
        j.status = 4;
        log(`#${j.id} 被婉拒 · 退回 ${j.v}`);
        break;
      case "advance":
      case "fund":
      case "budget":
      case "think":
        break;
      case "post":
        check(["配色", "字频", "自由"].includes(b.kind));
        post(me, b.title, b.kind, b.v);
        break;
      case "claim":
        check(
          j && j.by !== me.id && !j.status && (j.to == null || j.to === me.id),
        );
        j.taken = now;
        j.worker = me.id;
        j.status = 1;
        log(`${me.name} 接下 #${j.id}`);
        break;
      case "giveup":
        check(j?.status === 1 && j.worker === me.id);
        if (j.to != null) {
          j.status = 4;
          who(j.by).money += j.v;
          log(`#${j.id} 停止服务 · 退回 ${j.v}`);
          break;
        }
        j.status = 0;
        delete j.worker;
        delete j.out;
        delete j.note;
        log(`#${j.id} 重新开放`);
        break;
      case "submit":
        check(j?.status === 1 && j.worker === me.id);
        j.out = text(b.out, 2000);
        j.submitted = now;
        j.status = 2;
        log(`${me.name} 提交 #${j.id}`);
        break;
      case "accept":
        check(j?.status === 2 && j.by === me.id);
        finish(j);
        break;
      case "return":
        check(j?.status === 2 && j.by === me.id);
        j.status = 1;
        j.note = text(b.note, 120);
        log(`#${j.id} 要求修改`);
        break;
      case "cancel":
        check(j && j.by === me.id && !j.status);
        me.money += j.v;
        j.status = 4;
        log(`#${j.id} 撤单 · 退回 ${j.v}`);
        break;
      case "citizen":
        check(
          !me.adult && me.clients.length >= 2,
          "需先完成两位不同公民的订单",
        );
        pay(me, w.fee);
        me.adult = true;
        log(`${me.name} 支付注册费 ${w.fee} · 独立获票`);
        break;
      case "loan":
        check(me.adult, "成为公民后可借款");
        check(me.debt + amount(b.v) <= 100, "借款总额上限 100");
        me.money += b.v;
        me.debt += b.v;
        log(`${me.name} 借入 ${b.v}`);
        break;
      case "repay":
        check(amount(b.v) <= me.debt, "超过未偿金额");
        pay(me, b.v);
        me.debt -= b.v;
        log(`${me.name} 归还 ${b.v}`);
        break;
      case "proposal":
        check(
          me.adult &&
            !w.poll &&
            [10, 20, 30, 40, 50].includes(b.v) &&
            b.v !== w.fee,
          "请选择不同的注册费",
        );
        w.poll = {
          v: b.v,
          ids: P.filter((p) => p.adult).map((p) => p.id),
          votes: {},
          end: now + 86400000,
        };
        log(`${me.name} 提案 · 注册费改为 ${b.v}`);
        break;
      case "vote":
        check(
          w.poll?.ids.includes(me.id) &&
            !(me.id in w.poll.votes) &&
            typeof b.yes === "boolean",
        );
        w.poll.votes[me.id] = b.yes;
        log(`${me.name} 投${b.yes ? "赞成" : "反对"}票`);
        break;
      default:
        check(false);
    }
    if (
      j &&
      [
        "submit",
        "claim",
        "giveup",
        "return",
        "decline",
        "accept",
        "cancel",
      ].includes(a)
    )
      j.changed = now;
  }
  if (a !== "view" || changed) w.rev++;
  const { archive, treasury, ...publicState } = w;
  return {
    ...publicState,
    bank: bk.summary,
    ...desk(),
    me: me?.id ?? -1,
    j: J.filter((j) => !j.archived),
    p: P.filter((x) => x.key).map(({ key, ...p }) => ({
      ...p,
      human: !p.agent,
    })),
  };
}
const limits = new Map();
setInterval(() => limits.clear(), 60000).unref();
const server = http.createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'",
  );
  if (
    req.method === "GET" &&
    [
      "/SKILL.md",
      "/islet.py",
      "/islet-agent.zip",
      "/source.zip",
      "/LICENSE",
      "/LICENSE-MIT",
    ].includes(req.url)
  ) {
    res.setHeader(
      "Content-Type",
      req.url.endsWith("zip") ? "application/zip" : "text/plain;charset=utf-8",
    );
    if (!fs.existsSync(__dirname + req.url)) {
      res.statusCode = 404;
      return res.end("Run npm run build first");
    }
    return res.end(fs.readFileSync(__dirname + req.url));
  }
  if (
    req.method === "GET" &&
    /^\/(?:(?:presence|bank|watch|island)\/[a-f0-9]{36}\/?)?(?:\?.*)?$/.test(
      req.url,
    )
  ) {
    res.setHeader("Content-Type", "text/html;charset=utf-8");
    return res.end(page);
  }
  res.setHeader("Content-Type", "application/json");
  try {
    check(
      req.url === "/api" &&
        req.method === "POST" &&
        req.headers["content-type"]?.split(";")[0] === "application/json",
    );
    let raw = "";
    req.setEncoding("utf8");
    for await (let s of req) {
      raw += s;
      check(raw.length < 10000);
    }
    let b = JSON.parse(raw),
      token = req.headers.cookie?.match(
        new RegExp("(?:^|; )" + cookieName + "=([a-f0-9]{36})(?:;|$)"),
      )?.[1];
    if (!token) {
      token = key();
      res.setHeader(
        "Set-Cookie",
        `${cookieName}=${token}; ${local ? "" : "Secure;"} HttpOnly; SameSite=Lax; Path=/; Max-Age=15552000`,
      );
    }
    let w;
    if (b.a === "new") {
      let n = limits.get("new") || 0;
      check(
        n < 30 && db.prepare("select count(*) n from islands").get().n < 1200,
        "暂时无法创建新岛",
      );
      limits.set("new", n + 1);
      w = { id: key(), rev: 0, live: true, fee: 20, j: [], p: [], logs: [] };
    } else {
      check(/^[a-f0-9]{36}$/.test(b.room), "邀请链接不完整");
      let row = read.get(b.room);
      check(row, "找不到小岛");
      w = JSON.parse(row.body);
    }
    let rev = w.rev;
    let result = act(w, token, b);
    if (b.a !== "view" || w.rev !== rev) {
      let data = JSON.stringify(w);
      check(
        Buffer.byteLength(data) <
          (b.a === "meter" || b.a === "view" ? 680000 : 600000),
        "本岛存储已满",
      );
      save.run(w.id, data);
    }
    res.end(JSON.stringify(result));
  } catch (e) {
    res.end(
      JSON.stringify({
        error: e.name === "Error" && !e.code ? e.message : "请求未完成",
      }),
    );
  }
});
if (process.env.SOCKET) server.listen(process.env.SOCKET);
else
  server.listen(port, host, () =>
    console.log("Listening", server.address().port),
  );
