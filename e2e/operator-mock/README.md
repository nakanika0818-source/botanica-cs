# 担当者画面の模擬テスト（operator-mock）

担当者画面（`/operator`）を、**実際の Supabase につながずに**ブラウザで通しで確かめるテストです。
模擬の Supabase（Auth・PostgREST・担当者用のDB関数・Realtime）を起動し、そこを向くように設定したアプリを Chrome で操作します。

## 実行手順

```sh
npm install                  # 初回だけ（playwright-core が devDependencies に入っています）
npm run test:operator-mock
```

成功すると最後に `NN/NN passed` と表示され、終了コードは 0 です。1件でも失敗すると 1 になり、アプリのログの末尾が表示されます。

### 必要なもの

| もの | 説明 |
| --- | --- |
| Node.js | `package.json` と同じ版（v24 で確認） |
| Chrome（なければ Edge） | インストール済みのブラウザを使います（Playwright のブラウザのダウンロードは不要）。別の場所にある場合は `E2E_CHROME_PATH` で指定します |
| openssl | テスト用の証明書を作るために使います。PATH にないときは Git for Windows 同梱のものを探します。`OPENSSL` でパスを指定することもできます |
| 空いているポート | アプリ `3100`、模擬 Supabase `54443`。使用中ならエラーで止まります |

### 環境変数（任意）

| 名前 | 既定値 | 説明 |
| --- | --- | --- |
| `E2E_APP_PORT` | `3100` | テストで起動するアプリのポート |
| `E2E_MOCK_PORT` | `54443` | 模擬 Supabase のポート |
| `E2E_CHROME_PATH` | なし | Chrome（Chromium系ブラウザ）の実行ファイルのパス |
| `E2E_HEADED` | なし | `1` にすると、ブラウザの画面を表示して実行します |
| `OPENSSL` | なし | openssl の実行ファイルのパス |

`next dev`（例：ポート 3002）を動かしたままでも実行できます。

## 何をするか

1. OS の一時フォルダに、localhost 用の自己署名証明書を作ります（終了時に削除）。
2. 模擬 Supabase を `https://localhost:54443` で起動します。Publishable key と Secret key は、実行のたびにランダムに作る架空の値です。
3. 模擬 Supabase を向く環境変数で `next build` し、`next start` で起動します。
   - 実行した人の環境にある `SUPABASE_URL`・`SUPABASE_SECRET_KEY`・`NEXT_PUBLIC_SUPABASE_*`・`ANTHROPIC_API_KEY`・`CLAUDE_MODEL` は、アプリに渡しません。
   - サーバーには `NODE_EXTRA_CA_CERTS` でテスト用の証明書だけを信頼させます（TLS の検証は無効にしません）。
4. Chrome で次の流れを操作し、結果を確かめます（`scenario.mjs`）。
   - 未ログインで `/operator` → ログイン画面へ。パスワード違いのエラー表示
   - ログイン → 一覧・会話履歴の表示 → 対応開始 → 返信 → 対応完了（毎回 API が返した状態の表示と、一覧の更新）
   - 別の担当者が先に対応開始していた場合の `409` → 最新の担当状況を読み直して案内を表示
     （Realtime の通知が画面に届く前に押した場合を再現するため、この変更だけは通知しません）
   - Realtime（模擬 Supabase の WebSocket から `postgres_changes` を受け取る）
     - Publishable key と担当者のセッションで購読し、購読は「一覧（会話の INSERT・UPDATE）」と「開いている会話の messages の INSERT」だけ
     - 新しい会話と「担当者待ち」への引き継ぎが、再読み込みなしで一覧に反映される
     - 開いている会話に顧客のメッセージが届くと履歴が更新され、入力中の返信は残る。会話を切り替えると前の会話の購読を解除する
     - 返信を送ったとき、APIの応答と Realtime の両方で届いても1件だけ表示する
     - 接続を切ると「再接続中」を表示し、切れている間の変更は届かない。つながると一覧と開いている会話を読み直し、取りこぼしを補う（入力中の返信は残る）
     - Realtime で通知されなかった変更も「最新の状態に更新」で読み直せる
     - ログアウトしたとき・画面を離れたときに購読が残らない
   - ログアウト（Cookie のセッションが消え、API は `401`）
   - `operators` に登録されていないユーザーは、サーバー側の確認で拒否（API は `403`）
   - 別の担当者で再ログインしたときに、前の担当者の表示が残らない
   - ブラウザからの通信に Secret key が使われず、DB関数を直接呼んでいない
5. アプリと模擬 Supabase を止め、一時フォルダを削除します。

## 注意

- **`.next` はテスト用の設定で作ったビルドで上書きされます。** 終了後に通常のビルドが必要なら `npm run build` で作り直してください（`next dev` が使う `.next/dev` には影響しません）。
- ログや結果はファイルに保存しません（画面に表示するだけです）。
- 実際の Supabase の URL・キーや、実在する担当者のログイン情報は使いません。ファイル内のログイン情報（`mock-operator-a@example.com` など）は、模擬 Supabase の中だけにある架空のものです。
- 模擬 Supabase が対応しているのは、担当者画面が使う範囲だけです（顧客の会話作成・顧客メッセージ・AIの返信は、テストの中から直接データを変えて再現します）。RLS は「担当者はすべて読める、それ以外は読めない、`operators` は本人の行だけ」という単純化した模擬です。
- 模擬 Realtime は、realtime-js が使う Phoenix の WebSocket（`vsn=2.0.0` の JSON 形式）のうち、`postgres_changes` の購読に必要な範囲だけを再現しています。接続を切っている間は再接続を断るため、ブラウザのコンソールに WebSocket の接続エラーが出ますが、想定どおりのものとして扱います。

## ファイル

| ファイル | 内容 |
| --- | --- |
| `run.mjs` | 実行の入口。証明書の作成、模擬 Supabase とアプリの起動・停止、後片付け |
| `mock-supabase.mjs` | 模擬 Supabase（Auth、PostgREST の読み取り、`chat_operator_start` などのDB関数、Realtime の WebSocket） |
| `scenario.mjs` | ブラウザでの操作と確認の内容 |
