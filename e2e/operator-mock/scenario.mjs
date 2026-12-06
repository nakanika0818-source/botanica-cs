// 担当者画面の操作の流れを、ブラウザ（Chrome）で確かめる。
// ログイン → 一覧 → 対応開始 → 返信 → 対応完了、別の担当者が先に開始したときの 409、ログアウト、未登録ユーザー。
import { chromium } from "playwright-core";
import { conversationId, MOCK_USERS } from "./mock-supabase.mjs";

const C1 = conversationId(1);
const C3 = conversationId(3);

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
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/")) apiCalls.push(`${r.request().method()} ${u.pathname} → ${r.status()}`);
  });
  const storageCookie = `sb-${new URL(mock.url).hostname.split(".")[0]}-auth-token`;
  const hasSessionCookie = async () => (await context.cookies()).some((c) => c.name.startsWith(storageCookie));

  const list = page.getByRole("region", { name: "問い合わせ一覧" });
  const detail = page.getByRole("region", { name: "会話" });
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

    // 9. ログアウト
    await logout();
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

  // パスワード違い（400）と、401・403・409 を確かめた操作で出る読み込みエラーは想定どおり
  const unexpected = consoleErrors.filter(
    (t) => !/Failed to load resource: the server responded with a status of (400|401|403|409)/.test(t),
  );
  check("ブラウザのコンソールに想定外のエラーがない", unexpected.length === 0, unexpected.join(" / "));

  const failed = results.filter((ok) => !ok).length;
  return { passed: results.length - failed, failed };
}
