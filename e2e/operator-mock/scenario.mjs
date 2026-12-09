// 担当者画面の操作の流れを、ブラウザ（Chrome）で確かめる。
// ログイン → 一覧 → 対応開始 → 返信 → 対応完了、別の担当者が先に開始したときの 409、
// Realtime（新着・引き継ぎ・履歴の更新・重複なし・再接続・「最新の状態に更新」・購読の解除）、ログアウト、未登録ユーザー。
import { chromium } from "playwright-core";
import { conversationId, MOCK_USERS } from "./mock-supabase.mjs";

const C1 = conversationId(1);
const C3 = conversationId(3);
const C7 = conversationId(7);
const C8 = conversationId(8);

/** Chrome を起動する。E2E_CHROME_PATH があればそのパス、なければインストール済みの Chrome、次に Edge */
async function launchBrowser() {
  const headless = process.env.E2E_HEADED !== "1";
  if (process.env.E2E_CHROME_PATH) return chromium.launch({ executablePath: process.env.E2E_CHROME_PATH, headless });
  try {
    return await chromium.launch({ channel: "chrome", headless });
  } catch {
    return chromium.launch({ channel: "msedge", headless });
  }
}

/**
 * @param {{ appUrl: string, mock: Awaited<ReturnType<import("./mock-supabase.mjs").startMockSupabase>> }} options
 * @returns {Promise<{ passed: number, failed: number }>}
 */
export async function runScenario({ appUrl, mock }) {
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push(ok);
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  };

  const browser = await launchBrowser();
  const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: "ja-JP" });
  const page = await context.newPage();
  page.on("dialog", (d) => d.accept()); // 対応完了の確認ダイアログ
  const consoleErrors = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  const apiCalls = [];
  /** 400番台以上で返ったリクエスト（想定外のエラーの原因を表示するため） */
  const failedRequests = [];
  page.on("response", (r) => {
    if (r.status() >= 400) failedRequests.push(`${r.request().method()} ${new URL(r.url()).pathname} → ${r.status()}`);
  });
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/")) apiCalls.push(`${r.request().method()} ${u.pathname} → ${r.status()}`);
  });
  const storageCookie = `sb-${new URL(mock.url).hostname.split(".")[0]}-auth-token`;
  const hasSessionCookie = async () => (await context.cookies()).some((c) => c.name.startsWith(storageCookie));

  const list = page.getByRole("region", { name: "問い合わせ一覧" });
  const detail = page.getByRole("region", { name: "会話" });
  const history = detail.getByRole("list", { name: "会話履歴" });
  const itemOf = (suffix) => list.locator("li").filter({ hasText: `顧客 …${suffix}` });
  const inHistory = (text) => history.locator("li").filter({ hasText: text });
  const realtimeState = page.getByTestId("realtime-state");
  const rtChannels = () => mock.realtimeInfo().channels;
  const listChannels = () => rtChannels().filter((c) => c.bindings.some((b) => b.startsWith("conversations:")));
  /** 開いている会話の購読（messages の INSERT）の filter */
  const messageFilters = () =>
    rtChannels().flatMap((c) => c.bindings.filter((b) => b.startsWith("messages:")).map((b) => b.split(":").slice(2).join(":")));
  /** 条件が満たされるまで待つ（模擬 Supabase 側の状態の確認用） */
  async function until(pred, timeout = 10000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (pred()) return true;
      await page.waitForTimeout(100);
    }
    return pred();
  }
  async function login(user) {
    await page.getByLabel("メールアドレス").fill(user.email);
    await page.getByLabel("パスワード").fill(user.password);
    await page.getByRole("button", { name: "ログイン", exact: true }).click();
  }
  async function logout() {
    await page.getByRole("button", { name: "ログアウト" }).click();
    await page.waitForURL("**/operator/login", { timeout: 15000 });
  }

  try {
    // 1. 未ログインで /operator → ログイン画面へ
    await page.goto(`${appUrl}/operator`);
    await page.waitForURL("**/operator/login", { timeout: 15000 });
    check("未ログインで /operator を開くとログイン画面に移る", true);

    // 2. パスワード違い
    await login({ ...MOCK_USERS.operatorA, password: "wrong-password" });
    const err = await page.locator("form").getByRole("alert").textContent({ timeout: 10000 });
    check("パスワード違いはエラー表示", err.includes("正しくありません"), err);

    // 3. ログイン → 一覧
    await login(MOCK_USERS.operatorA);
    await page.waitForURL("**/operator", { timeout: 15000 });
    await page.getByText(`ログイン中：${MOCK_USERS.operatorA.email}`).waitFor({ timeout: 15000 });
    check("ログイン後に担当者コンソールを表示", true);
    check("セッションは @supabase/ssr の Cookie に保存", await hasSessionCookie());

    await list.getByText("顧客 …000001").waitFor({ timeout: 15000 });
    const items = await list.locator("li button").count();
    check("一覧をAPIから表示（未完了4件）", items === 4, `${items}件`);
    const allButton = await page.getByRole("button", { name: /すべて/ }).textContent();
    check("「すべて」（完了含む）の件数は5件", allButton.includes("5"), allButton);

    // 4. 先頭（会話1）の履歴
    await detail.getByText("返金できますか").waitFor({ timeout: 15000 });
    check("会話履歴をAPIから表示", true);

    // 5. 対応開始
    await detail.getByRole("button", { name: "対応開始" }).click();
    await page.getByText("対応を開始しました").waitFor({ timeout: 15000 });
    const header1 = await detail.locator("header").textContent();
    check("対応開始後、APIの状態（担当者対応中・担当：あなた）を表示", header1.includes("担当者対応中") && header1.includes("あなた"));
    await list.locator("li").first().getByText("自分の担当").waitFor({ timeout: 10000 });
    check("一覧も「自分の担当」に更新", true);

    // 6. 返信
    await detail.getByLabel("返信").fill("担当の者です。お写真を拝見して確認いたします。");
    await detail.getByRole("button", { name: "送信" }).click();
    await page.getByText("返信を送信しました").waitFor({ timeout: 15000 });
    await detail.getByRole("list", { name: "会話履歴" }).getByText("お写真を拝見して").waitFor();
    check("返信がAPI経由で保存され、履歴に表示", true);
    check("送信後に入力欄が空になる", (await detail.getByLabel("返信").inputValue()) === "");
    check("一覧の最新メッセージも更新", (await list.locator("li").first().textContent()).includes("お写真を拝見して"));

    // 7. 対応完了
    await detail.getByRole("button", { name: "対応完了" }).click();
    await page.getByText("対応完了にしました").waitFor({ timeout: 15000 });
    const header2 = await detail.locator("header").textContent();
    check(
      "対応完了後、状態「対応完了」を表示",
      header2.includes("対応完了") && (await detail.getByRole("button", { name: "対応完了" }).count()) === 0,
    );
    check("返信欄が無効になる", await detail.getByLabel("返信").isDisabled());
    await list.getByText("顧客 …000001").waitFor({ state: "detached", timeout: 15000 });
    check("未完了の一覧から会話1が消える（一覧を再取得）", true);

    // 8. 409：別の担当者が先に対応開始
    await list.getByText("顧客 …000003").click();
    await detail.getByText("まだ届きません").waitFor({ timeout: 15000 });
    mock.startAsOtherOperator(C3); // 画面はまだ「担当者待ち」のまま
    await detail.getByRole("button", { name: "対応開始" }).click();
    const info = page.getByRole("status").filter({ hasText: "最新の担当状況" });
    await info.waitFor({ timeout: 15000 });
    check("409 で案内を表示", (await info.textContent()).includes("ほかの担当者が先に対応を開始しました"));
    const header3 = await detail.locator("header").textContent();
    check("読み直した最新の担当状況（担当者対応中・ほかの担当者）を表示", header3.includes("担当者対応中") && header3.includes("ほかの担当者"));
    check(
      "対応開始ボタンが消え、返信も無効",
      (await detail.getByRole("button", { name: "対応開始" }).count()) === 0 && (await detail.getByLabel("返信").isDisabled()),
    );
    check("対応開始APIが 409 を返していた", apiCalls.some((c) => c.includes(`/${C3}/start`) && c.endsWith("409")));

    // R. Realtime（模擬 Supabase の WebSocket から postgres_changes を受け取る）
    await realtimeState.filter({ hasText: "自動更新：オン" }).waitFor({ timeout: 15000 });
    const rt = mock.realtimeInfo();
    check(
      "Realtime は Publishable key と担当者Aのセッションで購読",
      rt.log.some((l) => l.apikey === "publishable") &&
        !rt.log.some((l) => l.apikey === "secret") &&
        rt.channels.length > 0 &&
        rt.channels.every((c) => c.userId === MOCK_USERS.operatorA.id),
      JSON.stringify(rt.channels.map((c) => c.userId)),
    );
    check(
      "購読は一覧（会話の追加・変更）と、開いている会話（会話3）のメッセージだけ",
      listChannels().length === 1 &&
        listChannels()[0].bindings.join(",") === "conversations:INSERT:,conversations:UPDATE:" &&
        messageFilters().join(",") === `conversation_id=eq.${C3}`,
      JSON.stringify(rtChannels().map((c) => c.bindings)),
    );

    // R1. 新しい会話
    mock.customerStartsConversation(7, "観葉植物の植え替え時期を知りたいです。");
    await itemOf("000007").waitFor({ timeout: 10000 });
    check("新しい会話が再読み込みなしで一覧に追加される", true);
    await itemOf("000007").filter({ hasText: "植え替え時期" }).waitFor({ timeout: 10000 });
    check("新しい会話の最新メッセージ（顧客の質問）も一覧に表示", true);

    // R2. 担当者待ちへの引き継ぎ
    mock.aiHandsOff(C7);
    await itemOf("000007").getByText("担当者待ち").waitFor({ timeout: 10000 });
    check("「担当者待ち」への変更が一覧に自動で反映される", true);
    const waitingFilter = await page.getByRole("group", { name: "状態で絞り込み" }).getByRole("button", { name: /担当者待ち/ }).textContent();
    check("担当者待ちの件数も更新（1件）", waitingFilter.includes("1"), waitingFilter);
    await itemOf("000007").filter({ hasText: "担当者にお繋ぎします" }).waitFor({ timeout: 10000 });
    check("引き継ぎの案内（AI）が一覧の最新メッセージに表示", true);

    // R3. 開いている会話の履歴の更新
    await itemOf("000007").click();
    await inHistory("植え替え時期").waitFor({ timeout: 10000 });
    check(
      "会話を切り替えると、前の会話（会話3）の購読を解除し、会話7だけを購読",
      await until(() => messageFilters().join(",") === `conversation_id=eq.${C7}`),
      JSON.stringify(messageFilters()),
    );
    await detail.getByRole("button", { name: "対応開始" }).click();
    await page.getByText("対応を開始しました").waitFor({ timeout: 15000 });
    await detail.getByLabel("返信").fill("下書き：植え替えの時期について");
    mock.customerSends(C7, "鉢のサイズも相談したいです。");
    await inHistory("鉢のサイズも相談したいです").waitFor({ timeout: 10000 });
    check("開いている会話に顧客のメッセージが自動で追加される", true);
    check("履歴が更新されても入力中の返信が残る", (await detail.getByLabel("返信").inputValue()) === "下書き：植え替えの時期について");
    check("一覧の最新メッセージも自動で更新", (await itemOf("000007").textContent()).includes("鉢のサイズ"));

    // R4. APIの応答と Realtime の両方で届く返信
    await detail.getByLabel("返信").fill("担当の者です。植え替えは春がおすすめです。");
    await detail.getByRole("button", { name: "送信" }).click();
    await page.getByText("返信を送信しました").waitFor({ timeout: 15000 });
    await page.waitForTimeout(800);
    check("APIの応答とRealtimeで同じ返信が届いても1件だけ表示", (await inHistory("植え替えは春がおすすめ").count()) === 1);

    // R5. 再接続：切れている間の変更を、つながったときの読み直しで補う
    await detail.getByLabel("返信").fill("入力途中の返信です");
    mock.pauseRealtime();
    await page.getByText("リアルタイム更新が切れました").waitFor({ timeout: 15000 });
    check("接続が切れたことを表示", (await realtimeState.textContent()).includes("再接続中"));
    mock.customerSends(C7, "切断中に送った質問です。");
    mock.customerStartsConversation(8, "切断中に始まった相談です。");
    mock.aiHandsOff(C8);
    await page.waitForTimeout(800);
    check(
      "切れている間の変更はまだ届かない",
      (await inHistory("切断中に送った質問").count()) === 0 && (await itemOf("000008").count()) === 0,
    );
    mock.resumeRealtime();
    await realtimeState.filter({ hasText: "自動更新：オン" }).waitFor({ timeout: 30000 });
    await inHistory("切断中に送った質問").waitFor({ timeout: 10000 });
    check("再接続後に開いている会話を読み直し、切れている間のメッセージを表示", true);
    await itemOf("000008").waitFor({ timeout: 10000 });
    check("再接続後に一覧を読み直し、切れている間の新しい会話（担当者待ち）を表示", (await itemOf("000008").textContent()).includes("担当者待ち"));
    check("再接続後も入力中の返信が残る", (await detail.getByLabel("返信").inputValue()) === "入力途中の返信です");
    check(
      "読み直し後もメッセージが重複しない",
      (await inHistory("鉢のサイズも相談したいです").count()) === 1 &&
        (await inHistory("植え替えは春がおすすめ").count()) === 1 &&
        (await inHistory("切断中に送った質問").count()) === 1,
    );
    check("再接続後は切断の表示が消える", (await page.getByText("リアルタイム更新が切れました").count()) === 0);
    check(
      "再接続後の購読も一覧と会話7の2件だけ",
      rtChannels().length === 2 && listChannels().length === 1 && messageFilters().join(",") === `conversation_id=eq.${C7}`,
      JSON.stringify(rtChannels().map((c) => c.bindings)),
    );

    // R6. 「最新の状態に更新」ボタン（Realtime で通知されなかった変更を読み直す）
    mock.customerSends(C7, "通知が届かなかった質問です。", { silent: true });
    await page.waitForTimeout(500);
    check("通知されない変更は自動では表示されない", (await inHistory("通知が届かなかった質問").count()) === 0);
    await page.getByRole("button", { name: "最新の状態に更新" }).click();
    await inHistory("通知が届かなかった質問").waitFor({ timeout: 10000 });
    check("「最新の状態に更新」で会話を読み直せる", true);
    check("更新後も入力中の返信が残る", (await detail.getByLabel("返信").inputValue()) === "入力途中の返信です");

    // 9. ログアウト
    await logout();
    check("ログアウトで Realtime の購読を解除", await until(() => mock.realtimeInfo().channels.length === 0));
    check("ログアウトで Cookie のセッションが消える", !(await hasSessionCookie()));
    const res401 = await page.request.get(`${appUrl}/api/operator/conversations`);
    check("ログアウト後の一覧APIは 401", res401.status() === 401, String(res401.status()));

    // 10. operators 未登録のユーザー
    await login(MOCK_USERS.staff);
    await page.getByText("担当者として登録されていません").first().waitFor({ timeout: 15000 });
    check("未登録ユーザーはサーバー側の確認で拒否（コンソールを出さない）", (await page.getByText("問い合わせ一覧").count()) === 0);
    const res403 = await page.request.get(`${appUrl}/api/operator/conversations`);
    check("未登録ユーザーの一覧APIは 403", res403.status() === 403, String(res403.status()));
    await logout();

    // 11. 別の担当者Bで再ログイン → 前の担当者の表示を引き継がない
    await login(MOCK_USERS.operatorB);
    await page.getByText(`ログイン中：${MOCK_USERS.operatorB.email}`).waitFor({ timeout: 15000 });
    await list.getByText("顧客 …000003").click();
    await detail.getByText("担当：あなた").waitFor({ timeout: 15000 });
    check("担当者Bで再ログインすると、Bの担当状況で表示", await detail.getByLabel("返信").isEnabled());
    await realtimeState.filter({ hasText: "自動更新：オン" }).waitFor({ timeout: 15000 });
    check(
      "担当者Bは自分のセッションで購読し直す（Aの購読は残らない）",
      (await until(() => rtChannels().length === 2)) && rtChannels().every((c) => c.userId === MOCK_USERS.operatorB.id),
    );
    // 画面を離れる → 購読が残らない
    await page.goto("about:blank");
    check("担当者画面を離れると購読が残らない", await until(() => mock.realtimeInfo().channels.length === 0));
    await page.goto(`${appUrl}/operator`);
    await page.getByText(`ログイン中：${MOCK_USERS.operatorB.email}`).waitFor({ timeout: 15000 });
    // 開き直すと未完了の先頭の会話を自動で開く。その読み込みの途中でログアウトしないよう、通信が落ち着くのを待つ
    await realtimeState.filter({ hasText: "自動更新：オン" }).waitFor({ timeout: 15000 });
    await page.waitForLoadState("networkidle");
    await logout();

    // 12. 模擬 Supabase 側の記録
    const s = mock.snapshot();
    check("ブラウザからの通信に Secret key が使われていない", !s.requests.some((r) => r.fromBrowser && r.usedSecret));
    check(
      "ブラウザから DB関数を直接呼んでいない（書き込みはAPI経由）",
      !s.requests.some((r) => r.fromBrowser && r.path.startsWith("/rest/v1/rpc/")),
    );
    const c1 = s.conversations.find((c) => c.id === C1);
    check("模擬DB：会話1は closed・担当はA", c1.status === "closed" && c1.assigned_operator_id === MOCK_USERS.operatorA.id);
    const c3 = s.conversations.find((c) => c.id === C3);
    check("模擬DB：会話3の担当はBのまま（上書きされない）", c3.assigned_operator_id === MOCK_USERS.operatorB.id);
    const replies = s.messages.filter((m) => m.conversation_id === C1 && m.sender_type === "operator");
    check(
      "模擬DB：返信は sender_type=operator / sender_id=A で保存",
      replies.length === 1 && replies[0].sender_id === MOCK_USERS.operatorA.id,
    );
  } catch (e) {
    check("シナリオが最後まで進む", false, String(e?.message ?? e).split("\n")[0]);
  } finally {
    await browser.close();
  }

  // パスワード違い（400）と、401・403・409 を確かめた操作で出る読み込みエラーは想定どおり。
  // Realtime の接続を切っている間（R5）に、再接続を断られて出る WebSocket のエラーも想定どおり
  const unexpected = consoleErrors.filter(
    (t) =>
      !/Failed to load resource: the server responded with a status of (400|401|403|409)/.test(t) &&
      !/WebSocket connection to 'wss:\/\/localhost:\d+\/realtime\/v1\/websocket\?.*' failed/.test(t),
  );
  check(
    "ブラウザのコンソールに想定外のエラーがない",
    unexpected.length === 0,
    [...unexpected, ...(unexpected.length ? [`失敗したリクエスト: ${failedRequests.join(", ")}`] : [])].join(" / "),
  );

  const failed = results.filter((ok) => !ok).length;
  return { passed: results.length - failed, failed };
}
