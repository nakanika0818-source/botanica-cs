// 担当者画面の模擬テスト用：Supabase Auth / PostgREST / DB関数（supabase/operator_action_functions.sql）の最小限の模擬サーバー。
// 実際の Supabase には接続しない。データはメモリだけに持ち、終了すると消える。
// ログイン情報・キーはすべて架空のもの（キーは起動のたびにランダムに作る）。
import { randomBytes, randomUUID } from "node:crypto";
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

  // supabase/operator_action_functions.sql と同じ判定
  const rpc = {
    chat_operator_start({ p_conversation_id, p_operator_id }) {
      if (!OPERATORS.has(p_operator_id)) return { result: "not_operator" };
      const c = findConv(p_conversation_id);
      if (!c) return { result: "not_found" };
      if (c.status !== "waiting_operator") return { result: "invalid_status", conversation: { ...c } };
      c.status = "operator_handling";
      c.assigned_operator_id = p_operator_id;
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
      return { result: "ok", message, conversation: { ...c } };
    },
    chat_operator_close({ p_conversation_id, p_operator_id }) {
      if (!OPERATORS.has(p_operator_id)) return { result: "not_operator" };
      const c = findConv(p_conversation_id);
      if (!c) return { result: "not_found" };
      if (c.status === "closed") return { result: "invalid_status", conversation: { ...c } };
      if (c.status === "operator_handling" && c.assigned_operator_id !== p_operator_id) return { result: "forbidden" };
      c.status = "closed";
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

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });

  return {
    url: `https://localhost:${port}`,
    publishableKey,
    secretKey,
    /** 画面の外で、担当者Bが先に対応開始する（409 の確認用） */
    startAsOtherOperator: (id) => rpc.chat_operator_start({ p_conversation_id: id, p_operator_id: MOCK_USERS.operatorB.id }),
    snapshot: () => structuredClone({ ...data, requests }),
    reset: () => { data = initialData(); sessions.clear(); requests.length = 0; },
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}
