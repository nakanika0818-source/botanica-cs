// 顧客チャットの Realtime を模擬通信で確かめる（実行手順は README.md）。
//   1. NEXT_PUBLIC_CHAT_CLIENT=mock-api でビルドし、next start で起動する（API・Supabase には接続しない）
//   2. Chrome で、担当者の返信と状態の反映、重複の防止、再接続後の同期、購読の解除を確かめる
// ログや結果はファイルに保存せず、画面にだけ出す。
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const NEXT_BIN = join(ROOT, "node_modules", "next", "dist", "bin", "next");
const PORT = Number(process.env.E2E_APP_PORT ?? 3100);
const APP = `http://localhost:${PORT}`;

/** アプリに渡さない環境変数（実際の Supabase・Claude の設定が混ざらないようにする） */
const STRIPPED_ENV = [
  "SUPABASE_URL",
  "SUPABASE_SECRET_KEY",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "ANTHROPIC_API_KEY",
  "CLAUDE_MODEL",
];

const log = (m) => console.log(`[customer-realtime-mock] ${m}`);

function appEnv() {
  const env = { ...process.env };
  for (const k of STRIPPED_ENV) delete env[k];
  return { ...env, NEXT_PUBLIC_CHAT_CLIENT: "mock-api", NEXT_TELEMETRY_DISABLED: "1" };
}

function startNext(args) {
  const child = spawn(process.execPath, [NEXT_BIN, ...args], { cwd: ROOT, env: appEnv(), stdio: ["ignore", "pipe", "pipe"] });
  const output = [];
  child.stdout.on("data", (c) => output.push(c.toString()));
  child.stderr.on("data", (c) => output.push(c.toString()));
  return { child, output, exited: new Promise((r) => child.once("exit", r)) };
}
function stop(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGTERM");
}
const tail = (output, n = 40) => output.join("").split("\n").slice(-n).join("\n");

async function assertPortFree(port) {
  await new Promise((ok, ng) => {
    const s = createServer()
      .once("error", () => ng(new Error(`ポート ${port} は使用中です（E2E_APP_PORT で変えられます）`)))
      .once("listening", () => s.close(ok))
      .listen(port, "127.0.0.1");
  });
}

async function launchBrowser() {
  const headless = process.env.E2E_HEADED !== "1";
  if (process.env.E2E_CHROME_PATH) return chromium.launch({ executablePath: process.env.E2E_CHROME_PATH, headless });
  try {
    return await chromium.launch({ channel: "chrome", headless });
  } catch {
    return chromium.launch({ channel: "msedge", headless });
  }
}

async function scenario() {
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push(ok);
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  };

  const browser = await launchBrowser();
  const page = await (await browser.newContext({ locale: "ja-JP" })).newPage();
  const consoleErrors = [];
  page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));

  const dialog = page.getByRole("dialog", { name: "BOTANICA チャットサポート" });
  const list = dialog.getByRole("list", { name: "メッセージ一覧" });
  const bubbles = (text) => list.locator("li").filter({ hasText: text });
  const statusBar = dialog.getByRole("status").first();
  const info = () => page.evaluate(() => globalThis.__botanicaMockRealtime ?? { subscriptions: 0, subscribedIds: [] });
  const panel = (name) => dialog.getByRole("button", { name, exact: true });
  const settle = (ms = 600) => page.waitForTimeout(ms);
  async function waitInfo(pred, timeout = 5000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (pred(await info())) return true;
      await settle(100);
    }
    return false;
  }

  try {
    await page.goto(APP);
    await page.getByRole("button", { name: "チャットで相談" }).click();
    await dialog.locator("summary", { hasText: "模擬通信中" }).click();
    check("会話を始める前は購読しない", (await info()).subscriptions === 0);

    // 1. 担当者待ちにする（送信APIの応答と、Realtime の INSERT の両方で同じメッセージが届く）
    await dialog.getByLabel("質問を入力").fill("担当者と話したい");
    await dialog.getByRole("button", { name: "送信" }).click();
    await bubbles("担当者にお繋ぎします").first().waitFor({ timeout: 10000 });
    await settle();
    {
      const text = await statusBar.textContent();
      check("状態の見出し「担当者の確認待ち」を表示", text.includes("担当者の確認待ち"), text);
      check(
        "状態の説明「お問い合わせを受け付けました。担当者が順次確認します。」を表示",
        text.includes("お問い合わせを受け付けました。担当者が順次確認します。"),
        text,
      );
    }
    check(
      "応答とRealtimeの両方で届いた顧客・AIのメッセージを1件ずつ表示（重複なし）",
      (await bubbles("担当者と話したい").count()) === 1 && (await bubbles("担当者にお繋ぎします").count()) === 1,
    );
    const first = await info();
    check("表示中の会話だけを1件購読", first.subscriptions === 1, JSON.stringify(first.subscribedIds.map((x) => x.slice(-4))));
    const firstConversationId = first.subscribedIds[0];

    // 2. 担当者の対応開始と返信（Realtime の conversations UPDATE / messages INSERT）
    await panel("担当者が対応開始").click();
    await dialog.getByText("担当者が対応中").first().waitFor({ timeout: 5000 });
    check("Realtimeの状態変更で「担当者が対応中」を表示", true);
    await panel("担当者が返信").click();
    await bubbles("担当者からの返信 1").first().waitFor({ timeout: 5000 });
    check("Realtimeで担当者の返信を表示", (await bubbles("担当者からの返信 1").count()) === 1);
    check("担当者の返信に「担当者」の表示", (await bubbles("担当者からの返信 1").textContent()).includes("担当者"));

    // 3. 同じメッセージが重複して届く
    await panel("最新メッセージを再送（重複）").click();
    await settle();
    check("同じメッセージIDが2回届いても1件だけ表示", (await bubbles("担当者からの返信 1").count()) === 1);

    // 4. 切断中の返信と状態変更を、再接続後の同期で取り戻す
    await panel("接続を切る").click();
    await dialog.getByText("接続が切れました").waitFor({ timeout: 5000 });
    check("切断を表示", true);
    await panel("担当者が返信").click();
    await settle();
    check("切断中の返信はまだ届かない", (await bubbles("担当者からの返信 2").count()) === 0);
    await panel("再接続").click();
    await bubbles("担当者からの返信 2").first().waitFor({ timeout: 5000 });
    await settle();
    check("再接続後の履歴の同期で、切断中の返信を表示", (await bubbles("担当者からの返信 2").count()) === 1);
    check("再接続後に切断の表示が消える", (await dialog.getByText("接続が切れました").count()) === 0);
    check(
      "同期後も既存のメッセージが重複しない",
      (await bubbles("担当者と話したい").count()) === 1 && (await bubbles("担当者からの返信 1").count()) === 1,
    );

    await panel("接続を切る").click();
    await panel("担当者が対応完了").click();
    await settle();
    check("切断中の対応完了はまだ反映されない", (await statusBar.textContent()).includes("担当者が対応中"));
    await panel("再接続").click();
    await dialog.getByText("このご相談は対応完了となりました。").waitFor({ timeout: 5000 });
    check("再接続後の同期で「対応完了」を反映", (await statusBar.textContent()).includes("対応完了"));

    // 5. チャットを閉じると購読を解除し、開き直すと購読し直す
    await dialog.getByRole("button", { name: "チャットを閉じる" }).click();
    check("チャットを閉じると購読を解除", await waitInfo((i) => i.subscriptions === 0));
    await page.getByRole("button", { name: "チャットで相談" }).click();
    check("開き直すと同じ会話を1件だけ購読", await waitInfo((i) => i.subscriptions === 1 && i.subscribedIds[0] === firstConversationId));
    await settle();
    check("開き直しても履歴が重複しない", (await bubbles("担当者からの返信 2").count()) === 1);

    // 6. 別の会話に切り替えると、前の購読を解除する
    await dialog.getByRole("button", { name: "新しく相談する" }).click();
    check("新しい相談に切り替えると前の購読を解除", await waitInfo((i) => i.subscriptions === 0));
    await dialog.getByLabel("質問を入力").fill("送料を教えてください");
    await dialog.getByRole("button", { name: "送信" }).click();
    await bubbles("FAQに沿ったAIの返信").first().waitFor({ timeout: 10000 });
    const second = await info();
    check(
      "新しい会話だけを購読（前の会話IDは購読していない）",
      second.subscriptions === 1 && second.subscribedIds[0] !== firstConversationId,
    );
    check("前の会話のメッセージは表示しない", (await bubbles("担当者からの返信").count()) === 0);
    check("状態は新しい会話の「AIが回答中」", (await statusBar.textContent()).includes("AIが回答中"));

    // 7. 自動応答の失敗（503）：質問は保存済み。Realtime と仮表示で同じ質問を2回出さない
    await dialog.getByLabel("質問を入力").fill("失敗するときの確認");
    await dialog.getByRole("button", { name: "送信" }).click();
    await dialog.getByText("ご質問は保存済みです").waitFor({ timeout: 10000 });
    await settle();
    check("自動応答の失敗でも、保存済みの質問は1件だけ表示", (await bubbles("失敗するときの確認").count()) === 1);
    // チャットを開き直したので、模擬操作の欄をもう一度開く
    const mockPanel = dialog.locator("details", { hasText: "模擬通信中" });
    if (!(await mockPanel.evaluate((d) => d.open))) await mockPanel.locator("summary").click();
    await panel("接続を切る").click();
    await panel("再接続").click();
    await settle(800);
    check("再接続の同期後も、保存済みの質問は1件だけ", (await bubbles("失敗するときの確認").count()) === 1);

    // 8. 画面を離れる
    await page.goto("about:blank");
  } catch (e) {
    check("シナリオが最後まで進む", false, String(e?.message ?? e).split("\n").slice(0, 12).join(" | "));
  } finally {
    await browser.close();
  }
  check("ブラウザのエラーがない", consoleErrors.length === 0 && pageErrors.length === 0, [...consoleErrors, ...pageErrors].join(" / "));
  const failed = results.filter((ok) => !ok).length;
  return { passed: results.length - failed, failed };
}

async function main() {
  if (!existsSync(NEXT_BIN)) throw new Error("node_modules がありません。先に npm install を実行してください");
  await assertPortFree(PORT);
  let app;
  let failed = 1;
  try {
    log("模擬通信（NEXT_PUBLIC_CHAT_CLIENT=mock-api）でビルドしています…");
    const build = startNext(["build"]);
    if ((await build.exited) !== 0) {
      console.log(tail(build.output));
      throw new Error("ビルドに失敗しました");
    }
    log(`アプリを起動しています: ${APP}`);
    app = startNext(["start", "-p", String(PORT)]);
    const end = Date.now() + 60000;
    for (;;) {
      if (app.child.exitCode !== null) throw new Error("アプリが起動中に終了しました");
      if (await fetch(APP).then((r) => r.ok, () => false)) break;
      if (Date.now() > end) throw new Error("アプリが時間内に起動しませんでした");
      await new Promise((r) => setTimeout(r, 500));
    }
    log("ブラウザで確認しています…\n");
    const result = await scenario();
    failed = result.failed;
    console.log(`\n${result.passed}/${result.passed + result.failed} passed`);
    if (failed) console.log(`\n----- next start の出力 -----\n${tail(app.output)}`);
  } finally {
    stop(app?.child);
    log(".next には模擬通信の設定で作ったビルドが残っています。通常のビルドは npm run build で作り直してください");
  }
  return failed;
}

main().then(
  (failed) => process.exit(failed ? 1 : 0),
  (e) => {
    console.error(`[customer-realtime-mock] ${e.message}`);
    process.exit(1);
  },
);
