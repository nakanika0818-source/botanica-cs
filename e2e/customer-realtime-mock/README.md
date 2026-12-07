# 顧客チャットの Realtime の模擬テスト（customer-realtime-mock）

顧客チャット（`/`）の Realtime の動きを、**API・Supabase につながずに**ブラウザで確かめるテストです。
`NEXT_PUBLIC_CHAT_CLIENT=mock-api` でビルドし、画面の中の模擬サーバー（`src/components/chat-widget/mock-api-fetch.ts`）と
模擬 Realtime（`mock-realtime.ts`）で動かします。

## 実行手順

```sh
npm install                        # 初回だけ
npm run test:customer-realtime-mock
```

成功すると最後に `NN/NN passed` と表示され、終了コードは 0 です。

- ブラウザはインストール済みの Chrome（なければ Edge）を使います。`E2E_CHROME_PATH` で場所を指定できます。
- アプリはポート `3100` で起動します（`E2E_APP_PORT` で変更）。`E2E_HEADED=1` でブラウザの画面を表示します。
- 実行した人の環境の Supabase・Claude の設定（`SUPABASE_*`、`NEXT_PUBLIC_SUPABASE_*`、`ANTHROPIC_API_KEY`、`CLAUDE_MODEL`）はアプリに渡しません。

## 確かめること

- 担当者の対応開始・返信（Realtime の conversations UPDATE と messages INSERT）が画面に反映される
- 送信APIの応答と Realtime の両方で同じメッセージが届いても、メッセージIDで1件だけ表示する
- 同じメッセージが重複して届いても1件だけ表示する
- 接続が切れている間の返信や対応完了は、再接続時の履歴の同期（`GET /api/conversations/{id}/messages`）で取り戻す
- チャットを閉じたとき・新しい相談に切り替えたときは前の購読を解除し、表示中の会話だけを購読する
- 自動応答の失敗（503）で保存済みの質問が、Realtime と仮表示で2回出ない

## 注意

- **`.next` は模擬通信の設定で作ったビルドで上書きされます。** 終了後は `npm run build` で作り直してください。
- ログや結果はファイルに保存しません。
- 実際の Supabase Realtime（`src/components/chat-widget/supabase-realtime.ts`）の接続は、このテストでは確かめません。
