// 担当者画面の模擬テスト用：Supabase Auth / PostgREST / DB関数（supabase/operator_action_functions.sql）/
// Realtime（postgres_changes）の最小限の模擬サーバー。
// 実際の Supabase には接続しない。データはメモリだけに持ち、終了すると消える。
// ログイン情報・キーはすべて架空のもの（キーは起動のたびにランダムに作る）。
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:https";

/** 架空の担当者・ユーザー（実在しない。example.com はテスト用の予約ドメイン） */
export const MOCK_USERS = {
  operatorA: { id: "0a000000-0000-4000-8000-00000000000a", email: "mock-operator-a@example.com", password: "mock-pass-a" },
  operatorB: { id: "0b000000-0000-4000-8000-00000000000b", email: "mock-operator-b@example.com", password: "mock-pass-b" },
  /** operators に登録されていないユーザー */
  staff: { id: "0c000000-0000-4000-8000-00000000000c", email: "mock-staff@example.com", password: "mock-pass-s" },
};
const USERS = Object.values(MOCK_USERS);
const OPERATORS = new Set([MOCK_USERS.operatorA.id, MOCK_USERS.operatorB.id]);

export const conversationId = (n) => `c0000000-0000-4000-8000-00000000000${n}`;
const customerId = (n) => `cu000000-0000-4000-8000-00000000000${n}`;

function initialData() {
  const conv = (n, status, assigned, category, at) => ({
    id: conversationId(n), customer_user_id: customerId(n), status, assigned_operator_id: assigned, category, created_at: at,
  });
  let seq = 0;
  const msg = (n, sender_type, at, content) => ({
    id: `m0000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`, conversation_id: conversationId(n), sender_type,
    sender_id: sender_type === "customer" ? customerId(n) : sender_type === "operator" ? MOCK_USERS.operatorB.id : null,
    content, created_at: at,
  });
  const B = MOCK_USERS.operatorB.id;
  return {
    conversations: [
      conv(1, "waiting_operator", null, "返品・返金", "2026-12-06T02:40:00.000Z"),
      conv(2, "ai_handling", null, null, "2026-12-06T02:25:00.000Z"),
      conv(3, "waiting_operator", null, "配送", "2026-12-06T01:50:00.000Z"),
      conv(5, "operator_handling", B, "注文内容の変更", "2026-12-06T00:30:00.000Z"),
      conv(6, "closed", B, "ギフト", "2026-12-05T23:00:00.000Z"),
    ],
    messages: [
      msg(1, "customer", "2026-12-06T02:40:00.000Z", "届いたモンステラの葉が黄色くなっています。返金できますか？"),
      msg(1, "ai", "2026-12-06T02:40:05.000Z", "担当者にお繋ぎします。少々お待ちください。"),
      msg(2, "customer", "2026-12-06T02:25:00.000Z", "冬の水やりの頻度は？"),
      msg(2, "ai", "2026-12-06T02:25:05.000Z", "月1回程度を目安にしてください。"),
      msg(3, "customer", "2026-12-06T01:50:00.000Z", "注文した鉢植えがまだ届きません。"),
      msg(3, "ai", "2026-12-06T01:51:00.000Z", "担当者にお繋ぎします。"),
      msg(5, "customer", "2026-12-06T00:30:00.000Z", "メッセージカードの文面を変えたいです。"),
      msg(5, "operator", "2026-12-06T00:35:00.000Z", "担当の者です。"),
      msg(6, "customer", "2026-12-05T23:00:00.000Z", "ラッピングの色は選べますか？"),
    ],
  };
}

const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const publicUser = (u) => ({
  id: u.id, aud: "authenticated", role: "authenticated", email: u.email, is_anonymous: false,
  app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, identities: [],
  created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
});
const byTimeId = (a, b) =>
  a.created_at === b.created_at ? a.id.localeCompare(b.id) : a.created_at.localeCompare(b.created_at);

/** PostgREST のクエリ（eq / in / gt）だけを解釈する */
function filterRows(rows, params) {
  for (const [key, value] of params) {
    if (["select", "order", "limit", "offset"].includes(key) || key.includes(".")) continue;
    const [op, ...rest] = value.split(".");
    const arg = rest.join(".");
    if (op === "eq") rows = rows.filter((r) => String(r[key]) === arg);
    else if (op === "in") {
      const set = arg.replace(/^\(|\)$/g, "").split(",").map((v) => v.replace(/"/g, ""));
      rows = rows.filter((r) => set.includes(r[key]));
    } else if (op === "gt") rows = rows.filter((r) => r[key] > arg);
  }
  return rows;
}

/**
 * 模擬サーバーを起動する。tls は { key, cert }（PEM）。
 * 戻り値の url・publishableKey・secretKey をアプリの環境変数に渡す。
 */
export async function startMockSupabase({ port, tls }) {
  const publishableKey = `sb_publishable_mock_${randomBytes(12).toString("hex")}`;
  const secretKey = `sb_secret_mock_${randomBytes(12).toString("hex")}`;
  let data = initialData();
  const sessions = new Map(); // access_token -> { userId, refresh_token }
  /** 受けたリクエストの記録（メモリだけ。ファイルには書かない） */
  const requests = [];

  function issueSession(user) {
    const now = Math.floor(Date.now() / 1000);
    const access_token = `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u({
      sub: user.id, email: user.email, role: "authenticated", aud: "authenticated", is_anonymous: false,
      exp: now + 3600, iat: now, session_id: randomUUID(),
    })}.mock-signature`;
    const refresh_token = randomUUID();
    sessions.set(access_token, { userId: user.id, refresh_token });
    return { access_token, refresh_token, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, user: publicUser(user) };
  }

  function caller(req) {
    const auth = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
    if (auth === secretKey || req.headers.apikey === secretKey) return { kind: "service" };
    const s = sessions.get(auth);
    return s ? { kind: "user", userId: s.userId } : { kind: "anon" };
  }
  const canReadAll = (c) => c.kind === "service" || (c.kind === "user" && OPERATORS.has(c.userId));
  const findConv = (id) => data.conversations.find((c) => c.id === id);

  // ---- Realtime（Phoenix の WebSocket。realtime-js の vsn 2.0.0 の JSON 形式だけ）----
  // RLS の模擬：担当者はすべての行、それ以外は自分の会話とそのメッセージだけを受け取る。
  const realtime = {
    paused: false,
    /** 開いている WebSocket の接続 */
    sockets: new Set(),
    /** 接続の記録（メモリだけ）。apikey の種類と、購読したユーザー */
    log: [],
    nextBindingId: 1,
  };
  const userFromToken = (token) => sessions.get(token)?.userId ?? null;
  function canSeeRow(userId, table, row) {
    if (!userId) return false;
    if (OPERATORS.has(userId)) return true;
    const conv = findConv(table === "messages" ? row.conversation_id : row.id);
    return conv?.customer_user_id === userId;
  }
  /** postgres_changes の filter（"列=eq.値" だけ）に合うか */
  function matchesFilter(filter, row) {
    if (!filter) return true;
    const m = /^([a-z_]+)=eq\.(.+)$/.exec(filter);
    return Boolean(m) && String(row[m[1]]) === m[2];
  }
  /** 行の変更を、購読していて読める接続にだけ届ける（Realtime の代わり） */
  function notify(table, type, record) {
    if (realtime.paused) return;
    const columns = Object.keys(record).map((name) => ({ name, type: "text" }));
    for (const ws of realtime.sockets) {
      for (const ch of ws.channels.values()) {
        if (!canSeeRow(ch.userId, table, record)) continue;
        const ids = ch.bindings
          .filter((b) => b.table === table && (b.event === "*" || b.event === type) && matchesFilter(b.filter, record))
          .map((b) => b.id);
        if (ids.length === 0) continue;
        ws.send([null, null, ch.topic, "postgres_changes", {
          ids,
          data: { schema: "public", table, commit_timestamp: new Date().toISOString(), type, record, old_record: null, columns, errors: null },
        }]);
      }
    }
  }
  const notifyConversation = (c, type = "UPDATE") => notify("conversations", type, { ...c });

  // supabase/operator_action_functions.sql と同じ判定
  const rpc = {
    chat_operator_start({ p_conversation_id, p_operator_id }, { silent = false } = {}) {
      if (!OPERATORS.has(p_operator_id)) return { result: "not_operator" };
      const c = findConv(p_conversation_id);
      if (!c) return { result: "not_found" };
      if (c.status !== "waiting_operator") return { result: "invalid_status", conversation: { ...c } };
      c.status = "operator_handling";
      c.assigned_operator_id = p_operator_id;
      if (!silent) notifyConversation(c);
      return { result: "ok", conversation: { ...c } };
    },
    chat_insert_operator_message({ p_conversation_id, p_operator_id, p_content }) {
      if (!OPERATORS.has(p_operator_id)) return { result: "not_operator" };
      const c = findConv(p_conversation_id);
      if (!c) return { result: "not_found" };
      if (c.status === "closed") return { result: "closed", conversation: { ...c } };
      if (c.status !== "operator_handling") return { result: "invalid_status", conversation: { ...c } };
      if (c.assigned_operator_id !== p_operator_id) return { result: "forbidden" };
      const message = {
        id: randomUUID(), conversation_id: c.id, sender_type: "operator", sender_id: p_operator_id,
        content: p_content, created_at: new Date().toISOString(),
      };
      data.messages.push(message);
      notify("messages", "INSERT", message);
      return { result: "ok", message, conversation: { ...c } };
    },
    chat_operator_close({ p_conversation_id, p_operator_id }) {
      if (!OPERATORS.has(p_operator_id)) return { result: "not_operator" };
      const c = findConv(p_conversation_id);
      if (!c) return { result: "not_found" };
      if (c.status === "closed") return { result: "invalid_status", conversation: { ...c } };
      if (c.status === "operator_handling" && c.assigned_operator_id !== p_operator_id) return { result: "forbidden" };
      c.status = "closed";
      notifyConversation(c);
      return { result: "ok", conversation: { ...c } };
    },
  };

  const readBody = (req) =>
    new Promise((resolve) => {
      let d = "";
      req.on("data", (c) => (d += c));
      req.on("end", () => {
        try { resolve(d ? JSON.parse(d) : {}); } catch { resolve({}); }
      });
    });

  const server = createServer(tls, async (req, res) => {
    const url = new URL(req.url, `https://localhost:${port}`);
    const cors = req.headers.origin
      ? {
          "Access-Control-Allow-Origin": req.headers.origin, "Access-Control-Allow-Headers": "*",
          "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS", "Access-Control-Allow-Credentials": "true",
        }
      : {};
    const reply = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json", ...cors });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    if (req.method === "OPTIONS") return reply(204);

    const who = caller(req);
    requests.push({
      method: req.method, path: url.pathname, caller: who.kind,
      fromBrowser: Boolean(req.headers.origin),
      usedSecret: [req.headers.authorization, req.headers.apikey].some((v) => v?.includes(secretKey)),
    });

    // ---- Auth ----
    if (url.pathname === "/auth/v1/token" && req.method === "POST") {
      const body = await readBody(req);
      const grant = url.searchParams.get("grant_type");
      if (grant === "password") {
        const u = USERS.find((x) => x.email === body.email && x.password === body.password);
        if (!u) return reply(400, { code: "invalid_credentials", error_code: "invalid_credentials", msg: "Invalid login credentials" });
        return reply(200, issueSession(u));
      }
      if (grant === "refresh_token") {
        const entry = [...sessions.entries()].find(([, v]) => v.refresh_token === body.refresh_token);
        if (!entry) return reply(400, { code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
        sessions.delete(entry[0]);
        return reply(200, issueSession(USERS.find((u) => u.id === entry[1].userId)));
      }
    }
    if (url.pathname === "/auth/v1/user" && req.method === "GET") {
      if (who.kind !== "user") return reply(403, { code: "bad_jwt", msg: "invalid JWT" });
      return reply(200, publicUser(USERS.find((u) => u.id === who.userId)));
    }
    if (url.pathname === "/auth/v1/logout") {
      sessions.delete(req.headers.authorization?.replace(/^Bearer /, ""));
      return reply(204);
    }

    // ---- PostgREST（RLS の模擬：担当者はすべて読める。それ以外は読めない。operators は本人の行だけ）----
    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      // DB関数は service_role だけが実行できる
      if (who.kind !== "service") return reply(403, { code: "42501", message: "permission denied for function" });
      const fn = rpc[url.pathname.slice("/rest/v1/rpc/".length)];
      if (!fn) return reply(404, { message: "function not found" });
      return reply(200, fn(await readBody(req)));
    }
    if (req.method === "GET" && url.pathname === "/rest/v1/operators") {
      const rows = who.kind === "user" && OPERATORS.has(who.userId) ? [{ user_id: who.userId }] : [];
      return reply(200, filterRows(rows, url.searchParams));
    }
    if (req.method === "GET" && url.pathname === "/rest/v1/conversations") {
      if (!canReadAll(who)) return reply(200, []);
      let rows = filterRows(data.conversations.map((c) => ({ ...c })), url.searchParams).sort((a, b) => byTimeId(b, a));
      if ((url.searchParams.get("select") ?? "").includes("messages(")) {
        rows = rows.map((c) => {
          const last = data.messages.filter((m) => m.conversation_id === c.id).sort(byTimeId).at(-1);
          return { ...c, messages: last ? [{ sender_type: last.sender_type, content: last.content, created_at: last.created_at }] : [] };
        });
      }
      return reply(200, rows);
    }
    if (req.method === "GET" && url.pathname === "/rest/v1/messages") {
      if (!canReadAll(who)) return reply(200, []);
      return reply(200, filterRows(data.messages, url.searchParams).sort(byTimeId));
    }
    reply(404, { message: `mock: not implemented ${req.method} ${url.pathname}` });
  });

  server.on("upgrade", (req, socket) => {
    const url = new URL(req.url, `https://localhost:${port}`);
    const apikey = url.searchParams.get("apikey") ?? "";
    realtime.log.push({
      path: url.pathname,
      apikey: apikey === publishableKey ? "publishable" : apikey === secretKey ? "secret" : "other",
      refused: realtime.paused,
    });
    requests.push({ method: "WS", path: url.pathname, caller: "anon", fromBrowser: Boolean(req.headers.origin), usedSecret: apikey === secretKey });
    // 接続が切れている間（pauseRealtime）と、Publishable key 以外は受け付けない
    if (realtime.paused || url.pathname !== "/realtime/v1/websocket" || apikey !== publishableKey) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const ws = createRealtimeConnection(socket);
    realtime.sockets.add(ws);
    socket.on("close", () => realtime.sockets.delete(ws));
    socket.on("error", () => realtime.sockets.delete(ws));
  });

  /** 1本の WebSocket 接続。Phoenix のメッセージ [join_ref, ref, topic, event, payload] をやりとりする */
  function createRealtimeConnection(socket) {
    const ws = {
      channels: new Map(), // topic -> { topic, joinRef, userId, bindings }
      send(message) {
        if (!socket.destroyed) socket.write(encodeFrame(Buffer.from(JSON.stringify(message)), 0x1));
      },
      /** 前触れなく切る（ブラウザからは異常な切断に見え、自動で再接続を試みる） */
      close() {
        realtime.sockets.delete(ws);
        socket.destroy();
      },
    };
    const reply = (joinRef, ref, topic, response = {}, status = "ok") =>
      ws.send([joinRef, ref, topic, "phx_reply", { status, response }]);

    function handle([joinRef, ref, topic, event, payload]) {
      if (topic === "phoenix" && event === "heartbeat") return reply(null, ref, topic);
      if (event === "phx_join") {
        const bindings = (payload?.config?.postgres_changes ?? []).map((b) => ({
          id: realtime.nextBindingId++, event: b.event, schema: b.schema, table: b.table, ...(b.filter ? { filter: b.filter } : {}),
        }));
        const userId = userFromToken(payload?.access_token);
        ws.channels.set(topic, { topic, joinRef, userId, bindings });
        realtime.log.push({ joined: topic, userId, bindings: bindings.length });
        return reply(joinRef, ref, topic, { postgres_changes: bindings });
      }
      if (event === "access_token") {
        const ch = ws.channels.get(topic);
        if (ch) ch.userId = userFromToken(payload?.access_token);
        return reply(joinRef, ref, topic);
      }
      if (event === "phx_leave") {
        ws.channels.delete(topic);
        realtime.log.push({ left: topic });
        return reply(joinRef, ref, topic);
      }
      return reply(joinRef, ref, topic);
    }

    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const frame = decodeFrame(buffer);
        if (!frame) break;
        buffer = buffer.subarray(frame.length);
        if (frame.opcode === 0x8) {
          socket.end(encodeFrame(Buffer.alloc(0), 0x8));
          return;
        }
        if (frame.opcode === 0x9) socket.write(encodeFrame(frame.payload, 0xa));
        if (frame.opcode === 0x1) {
          try { handle(JSON.parse(frame.payload.toString("utf8"))); } catch { /* 形の違うメッセージは無視する */ }
        }
      }
    });
    return ws;
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });

  return {
    url: `https://localhost:${port}`,
    publishableKey,
    secretKey,
    /**
     * 画面の外で、担当者Bが先に対応開始する（409 の確認用）。
     * Realtime の通知が画面に届く前に「対応開始」を押した場合を再現するため、通知はしない
     */
    startAsOtherOperator: (id) =>
      rpc.chat_operator_start({ p_conversation_id: id, p_operator_id: MOCK_USERS.operatorB.id }, { silent: true }),

    // ---- 顧客側・AIバックエンド側の変更の再現（本番では顧客チャットの API で行われる）----
    /** 顧客が新しい会話を作り、最初の質問を送る。silent なら Realtime で通知しない */
    customerStartsConversation(n, content, { silent = false } = {}) {
      const c = {
        id: conversationId(n), customer_user_id: customerId(n), status: "ai_handling",
        assigned_operator_id: null, category: null, created_at: new Date().toISOString(),
      };
      data.conversations.push(c);
      if (!silent) notifyConversation(c, "INSERT");
      this.customerSends(c.id, content, { silent });
      return c;
    },
    /** 顧客がメッセージを送る */
    customerSends(id, content, { silent = false } = {}) {
      const c = findConv(id);
      const m = {
        id: randomUUID(), conversation_id: id, sender_type: "customer", sender_id: c.customer_user_id,
        content, created_at: new Date().toISOString(),
      };
      data.messages.push(m);
      if (!silent) notify("messages", "INSERT", m);
      return m;
    },
    /** AIが引き継ぎを判断し、担当者待ちにする（AIの返信の保存と状態の変更） */
    aiHandsOff(id, { silent = false } = {}) {
      const c = findConv(id);
      const m = {
        id: randomUUID(), conversation_id: id, sender_type: "ai", sender_id: null,
        content: "担当者にお繋ぎします。少々お待ちください。", created_at: new Date().toISOString(),
      };
      data.messages.push(m);
      c.status = "waiting_operator";
      c.category = c.category ?? "その他";
      if (!silent) {
        notify("messages", "INSERT", m);
        notifyConversation(c);
      }
    },

    // ---- Realtime の接続の模擬 ----
    /** 接続を切る。再開するまで、新しい接続は断り、変更も届けない（本物と同じく、あとから再送しない） */
    pauseRealtime() {
      realtime.paused = true;
      for (const ws of [...realtime.sockets]) ws.close();
    },
    resumeRealtime() {
      realtime.paused = false;
    },
    /** 今の購読の状況（開いている接続と、参加中のチャンネル） */
    realtimeInfo: () => ({
      sockets: realtime.sockets.size,
      channels: [...realtime.sockets].flatMap((ws) =>
        [...ws.channels.values()].map((c) => ({
          topic: c.topic,
          userId: c.userId,
          /** "テーブル:イベント:filter" の一覧 */
          bindings: c.bindings.map((x) => `${x.table}:${x.event}:${x.filter ?? ""}`),
        })),
      ),
      log: structuredClone(realtime.log),
    }),

    snapshot: () => structuredClone({ ...data, requests }),
    reset: () => { data = initialData(); sessions.clear(); requests.length = 0; },
    close: () =>
      new Promise((resolve) => {
        for (const ws of [...realtime.sockets]) ws.close();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

// ---- WebSocket のフレーム（RFC 6455 の、このテストで使う範囲だけ）----

/** サーバーから送るフレーム（マスクなし・分割なし） */
function encodeFrame(payload, opcode) {
  const len = payload.length;
  let header;
  if (len < 126) header = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** ブラウザから届いたフレームを1つ読む。まだ全部届いていなければ null */
function decodeFrame(buf) {
  if (buf.length < 2) return null;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = Number(buf.readBigUInt64BE(2));
    offset = 10;
  }
  const maskLength = masked ? 4 : 0;
  if (buf.length < offset + maskLength + len) return null;
  const mask = masked ? buf.subarray(offset, offset + 4) : null;
  offset += maskLength;
  const payload = Buffer.from(buf.subarray(offset, offset + len));
  if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
  return { opcode, payload, length: offset + len };
}
