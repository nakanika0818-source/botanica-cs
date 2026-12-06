# BOTANICA カスタマーサポート チャットAPI仕様

3つのWorktreeで共通に使うAPIの約束ごとです。型は `src/lib/chat-types.ts` にまとめています。

| Worktree | ブランチ | このAPIとの関係 |
| --- | --- | --- |
| botanica-cs-widget | feature/customer-widget | 顧客チャット画面から呼ぶ |
| botanica-cs-operator | feature/operator-console | 担当者画面から呼ぶ |
| botanica-cs-backend | feature/ai-backend | APIの中身（AI応答と引き継ぎ）を作る |

## 1. 共通ルール

- データはJSONでやり取りします。日時はISO 8601形式（UTC）で表します。
- プロパティ名はDBの列名に合わせて snake_case にしています。
- 会話の状態（`status`）: `ai_handling` / `waiting_operator` / `operator_handling` / `closed`
- 送信者の種別（`sender_type`）: `customer` / `ai` / `operator`

### 1.1 送信者と権限はサーバーが決める（重要）

**顧客か担当者かは、サーバー側で判定します。** 画面から送られた送信者種別やユーザーIDは、権限の判定に使いません。

- **顧客:** 会話を作るときに、サーバーがその会話専用のトークンを発行します。トークンは httpOnly・Secure・SameSite=Lax の Cookie に入れます。以降は、この Cookie で会話の持ち主かどうかを確認します。顧客が見たり送ったりできるのは、自分の会話だけです。
- **担当者:** Supabase Auth のログイン情報（セッション）から、サーバーが本人のユーザーIDを取り出します。そのうえで、担当者の権限があるかを確認します。
- **AI:** `sender_type: "ai"` のメッセージは、サーバーの中だけで作ります。外部のAPIから AI の発言を作ることはできません。
- リクエストの本文やクエリに `sender_type`、`sender_id`、`user_id`、`operator_id`、`role` などが入っていても、**すべて無視します**。メッセージの `sender_type` と `sender_id` は、サーバーが判定した結果で決めます。
- 同じ `/api/conversations/{id}/messages` を顧客も担当者も使います。どちらとして扱うかも、Cookie かログイン情報でサーバーが判定します。

### 1.2 エラー

```json
{ "error": { "code": "forbidden", "message": "この会話にはアクセスできません" } }
```

| HTTP | code | どんなときか |
| --- | --- | --- |
| 400 | `invalid_request` | 入力が不正（本文が空、長すぎる など） |
| 401 | `unauthorized` | 顧客の Cookie も担当者のログインもない |
| 403 | `forbidden` | 他人の会話にアクセスした、担当者の権限がない |
| 404 | `not_found` | 会話が存在しない |
| 409 | `invalid_status` | 今の状態ではその操作ができない |
| 500 | `internal_error` | サーバー側のエラー |

## 2. 状態の移り変わり

```
ai_handling ──(AIが引き継ぎを判断)──▶ waiting_operator ──(担当者が開始)──▶ operator_handling ──(担当者が完了)──▶ closed
     │                                                                                              ▲
     └──────────────────────────────(担当者が完了)─────────────────────────────────────────────────┘
```

- `ai_handling` から `waiting_operator` へ移すのは、AIバックエンドだけです。顧客がメッセージを送ったときに、サーバーの中で判断します。理由は `handoff_reason` に保存します。
- `waiting_operator` から `operator_handling` へ移すのは、担当者の「対応開始」です。
- `closed` へ移すのは、担当者の「対応完了」です。`ai_handling`、`waiting_operator`、`operator_handling` のどれからでも移せます。

## 3. エンドポイント

### 3.1 会話の作成（顧客）

`POST /api/conversations`

- 認証: いりません。
- 入力（`CreateConversationRequest`）

```json
{ "first_message": "注文した鉢植えがまだ届きません" }
```

`first_message` は省略できます。

- 出力: `201 Created`（`CreateConversationResponse`）
  - レスポンスと一緒に、顧客用トークンの Cookie を設定します。
  - `first_message` があるときは、そのメッセージを保存してからAIの返信を作ります。両方を `messages` に入れて返します。

```json
{
  "conversation": {
    "id": "uuid", "status": "ai_handling", "assigned_operator_id": null,
    "handoff_reason": null, "created_at": "…", "updated_at": "…", "closed_at": null
  },
  "messages": [
    { "id": "uuid", "conversation_id": "uuid", "sender_type": "customer", "sender_id": null, "content": "注文した鉢植えがまだ届きません", "created_at": "…" },
    { "id": "uuid", "conversation_id": "uuid", "sender_type": "ai", "sender_id": null, "content": "ご不便をおかけしております…", "created_at": "…" }
  ]
}
```

### 3.2 担当者向け会話一覧

`GET /api/operator/conversations`

- 認証: 担当者のログインが必要です。
- クエリ
  - `status`（任意）: 状態で絞り込みます。カンマ区切りで複数指定できます。例: `?status=waiting_operator,operator_handling`。省略すると `closed` 以外を返します。
- 出力: `200 OK`（`ListConversationsResponse`）。`updated_at` の新しい順に並べます。

```json
{
  "conversations": [
    {
      "id": "uuid", "status": "waiting_operator", "assigned_operator_id": null,
      "handoff_reason": "返金の相談のため", "created_at": "…", "updated_at": "…", "closed_at": null,
      "last_message": { "sender_type": "customer", "content": "返金できますか？", "created_at": "…" }
    }
  ]
}
```

### 3.3 メッセージの取得（顧客・担当者）

`GET /api/conversations/{id}/messages`

- 認証: その会話の顧客 Cookie か、担当者のログインが必要です。
- クエリ
  - `after`（任意）: ISO 8601 の日時です。これより後のメッセージだけを返します。定期的に新着を確認するときに使います。
- 出力: `200 OK`（`ListMessagesResponse`）。`created_at` の古い順に並べます。

```json
{
  "conversation": { "id": "uuid", "status": "operator_handling", "…": "…" },
  "messages": [
    { "id": "uuid", "conversation_id": "uuid", "sender_type": "operator", "sender_id": "operator-user-uuid", "content": "担当の者です。確認いたします。", "created_at": "…" }
  ]
}
```

### 3.4 メッセージの送信（顧客・担当者）

`POST /api/conversations/{id}/messages`

- 認証: その会話の顧客 Cookie か、担当者のログインが必要です。
- 入力（`SendMessageRequest`）。`content` は1〜2000文字です。

```json
{ "content": "注文番号は12345です" }
```

- サーバーの動き
  - `sender_type` と `sender_id` は、1.1 の判定結果で決めます（顧客なら `customer` と `null`、担当者なら `operator` と本人のユーザーID）。
  - 会話が `closed` のときは `409 invalid_status` を返します。
  - 担当者が送れるのは、自分が `assigned_operator_id` になっている `operator_handling` の会話だけです。それ以外は `409` か `403` を返します。
  - 顧客が `ai_handling` の会話に送ったときは、AIの返信を作って `ai_reply` に入れます。AIが引き継ぎを判断したときは、会話を `waiting_operator` に変え、`handoff_reason` を保存します。
  - 顧客が `waiting_operator` か `operator_handling` の会話に送ったときは、保存だけします（`ai_reply` は `null`）。
- 出力: `201 Created`（`SendMessageResponse`）

```json
{
  "message": { "id": "uuid", "sender_type": "customer", "content": "注文番号は12345です", "…": "…" },
  "ai_reply": { "id": "uuid", "sender_type": "ai", "content": "担当者にお繋ぎします。少々お待ちください。", "…": "…" },
  "conversation": { "id": "uuid", "status": "waiting_operator", "handoff_reason": "配送状況の個別確認が必要", "…": "…" }
}
```

### 3.5 対応開始（担当者）

`POST /api/operator/conversations/{id}/start`

- 認証: 担当者のログインが必要です。
- 入力: 本文はいりません。担当者IDは送りません。ログイン中の本人が担当になります。
- サーバーの動き: `waiting_operator` の会話だけを `operator_handling` に変え、`assigned_operator_id` に本人のユーザーIDを入れます。2人が同時に押しても1人だけが担当になるよう、状態を確認しながら更新します（`WHERE status = 'waiting_operator'`）。それ以外の状態なら `409 invalid_status` を返します。
- 出力: `200 OK`（`ConversationActionResponse`）

### 3.6 対応完了（担当者）

`POST /api/operator/conversations/{id}/close`

- 認証: 担当者のログインが必要です。
- 入力: 本文はいりません。
- サーバーの動き: 会話を `closed` にして、`closed_at` に今の日時を入れます。
  - `operator_handling` の会話を完了できるのは、`assigned_operator_id` の本人だけです。
  - `ai_handling` と `waiting_operator` の会話は、どの担当者でも完了できます。
  - すでに `closed` なら `409 invalid_status` を返します。
- 出力: `200 OK`（`ConversationActionResponse`）
