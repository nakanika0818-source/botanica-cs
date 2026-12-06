// 担当者画面の模擬テストを1コマンドで実行する（実行手順は README.md）。
//   1. 一時フォルダにテスト用の自己署名証明書を作る（終了時に削除）
//   2. 模擬 Supabase（HTTPS）を起動する。キーは毎回ランダムな架空の値
//   3. 模擬 Supabase を向く環境変数でアプリをビルドし、next start で起動する
//   4. Chrome で操作の流れを確かめる（scenario.mjs）
// 実際の Supabase には接続しない。ログや結果はファイルに保存せず、画面にだけ出す。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startMockSupabase } from "./mock-supabase.mjs";
import { runScenario } from "./scenario.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const NEXT_BIN = join(ROOT, "node_modules", "next", "dist", "bin", "next");
const APP_PORT = Number(process.env.E2E_APP_PORT ?? 3100);
const MOCK_PORT = Number(process.env.E2E_MOCK_PORT ?? 54443);

/** アプリに渡さない環境変数（実際の Supabase・Claude の設定が混ざらないようにする） */
const STRIPPED_ENV = [
  "SUPABASE_URL",
  "SUPABASE_SECRET_KEY",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "ANTHROPIC_API_KEY",
  "CLAUDE_MODEL",
];

function log(message) {
  console.log(`[operator-mock] ${message}`);
}

function assertPortFree(port) {
  return new Promise((resolvePort, reject) => {
    const probe = createServer()
      .once("error", () => reject(new Error(`ポート ${port} は使用中です（E2E_APP_PORT / E2E_MOCK_PORT で変えられます）`)))
      .once("listening", () => probe.close(() => resolvePort()))
      .listen(port, "127.0.0.1");
  });
}

/** openssl を探す。OPENSSL で指定、PATH、Git for Windows の同梱の順 */
function findOpenssl() {
  const candidates = [
    process.env.OPENSSL,
    "openssl",
    "C:/Program Files/Git/usr/bin/openssl.exe",
    "C:/Program Files/Git/mingw64/bin/openssl.exe",
  ].filter(Boolean);
  for (const c of candidates) {
    if (spawnSync(c, ["version"], { stdio: "ignore" }).status === 0) return c;
  }
  throw new Error("openssl が見つかりません。インストールするか、環境変数 OPENSSL にパスを指定してください");
}

/** テスト用の自己署名証明書（localhost 用、有効期限1日）を一時フォルダに作る */
function createCertificate(dir) {
  const keyPath = join(dir, "key.pem");
  const certPath = join(dir, "cert.pem");
  const r = spawnSync(
    findOpenssl(),
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-days", "1",
      "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"],
    { encoding: "utf8", env: { ...process.env, MSYS_NO_PATHCONV: "1" } },
  );
  if (r.status !== 0 || !existsSync(certPath)) throw new Error(`証明書を作れませんでした: ${r.stderr}`);
  return { keyPath, certPath };
}

function appEnv(mock, certPath) {
  const env = { ...process.env };
  for (const key of STRIPPED_ENV) delete env[key];
  return {
    ...env,
    SUPABASE_URL: mock.url,
    SUPABASE_SECRET_KEY: mock.secretKey,
    NEXT_PUBLIC_SUPABASE_URL: mock.url,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: mock.publishableKey,
    // サーバー（Node）がテスト用の証明書を信頼するようにする（TLS の検証は無効にしない）
    NODE_EXTRA_CA_CERTS: certPath,
    // AIの返信が呼ばれても Claude には接続しない
    AI_REPLY_MODE: "faq_original",
    NEXT_TELEMETRY_DISABLED: "1",
  };
}

/** 子プロセスを起動し、出力はメモリにだけためる（失敗したときに表示する） */
function startProcess(args, env) {
  const child = spawn(process.execPath, [NEXT_BIN, ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  const output = [];
  const collect = (chunk) => output.push(chunk.toString());
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  const exited = new Promise((r) => child.once("exit", (code) => r(code)));
  return { child, output, exited };
}

function stopProcess(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGTERM");
}

async function waitForApp(url, proc, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.child.exitCode !== null) throw new Error("アプリが起動中に終了しました");
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // まだ起動していない
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("アプリが時間内に起動しませんでした");
}

function printTail(title, output, lines = 40) {
  console.log(`\n----- ${title}（最後の${lines}行） -----`);
  console.log(output.join("").split("\n").slice(-lines).join("\n"));
}

async function main() {
  if (!existsSync(NEXT_BIN)) throw new Error("node_modules がありません。先に npm install を実行してください");
  await assertPortFree(APP_PORT);
  await assertPortFree(MOCK_PORT);

  const tmp = mkdtempSync(join(tmpdir(), "botanica-operator-mock-"));
  let mock;
  let app;
  let failed = 1;
  try {
    const { keyPath, certPath } = createCertificate(tmp);
    mock = await startMockSupabase({ port: MOCK_PORT, tls: { key: readFileSync(keyPath), cert: readFileSync(certPath) } });
    log(`模擬 Supabase を起動しました: ${mock.url}`);
    const env = appEnv(mock, certPath);

    // ブラウザ用の値（NEXT_PUBLIC_）はビルド時に埋め込まれ、キーは実行のたびに変わるので、毎回ビルドする
    log("テスト用の環境変数でビルドしています（数十秒かかります）…");
    const build = startProcess(["build"], env);
    if ((await build.exited) !== 0) {
      printTail("next build の出力", build.output);
      throw new Error("ビルドに失敗しました");
    }

    log(`アプリを起動しています: http://localhost:${APP_PORT}`);
    app = startProcess(["start", "-p", String(APP_PORT)], env);
    await waitForApp(`http://localhost:${APP_PORT}/operator/login`, app);

    log("ブラウザで確認しています…\n");
    const result = await runScenario({ appUrl: `http://localhost:${APP_PORT}`, mock });
    failed = result.failed;
    console.log(`\n${result.passed}/${result.passed + result.failed} passed`);
    if (failed) printTail("next start の出力", app.output);
  } finally {
    stopProcess(app?.child);
    await mock?.close();
    rmSync(tmp, { recursive: true, force: true });
    log(".next にはテスト用の設定で作ったビルドが残っています。通常のビルドは npm run build で作り直してください");
  }
  return failed;
}

main().then(
  (failed) => process.exit(failed ? 1 : 0),
  (error) => {
    console.error(`[operator-mock] ${error.message}`);
    process.exit(1);
  },
);
