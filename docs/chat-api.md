# BOTANICA カスタマーサポート チャットAPI仕様

3つのWorktreeで共通に使うAPIの約束ごとです。型は `src/lib/chat-types.ts` にまとめています。
テーブルと権限は、Supabase に作成済みのもの（`operators` / `conversations` / `messages`）に合わせています。

| Worktree | ブランチ | このAPIとの関係 |
| --- | --- | --- |
| botanica-cs-widget | feature/customer-widget | 顧客チャット画面から呼ぶ。Realtime で新着を受け取る |
| botanica-cs-operator | feature/operator-console | 担当者画面から呼ぶ。Realtime で新着を受け取る |
| botanica-cs-backend | feature/ai-backend | APIの中身（AI応答と引き継ぎ）を作る |

## 1. 共通ルール

- データはJSONでやり取りします。日時はISO 8601形式（UTC）で表します。
- プロパティ名はDBの列名と同じです。

### 1.1 既存テーブル（初回版）

| テーブル | 列 |
| --- | --- |
| `operators` | `user_id`（auth.users.id）, `created_at` |
| `conversations` | `id`, `customer_user_id`, `status`, `assigned_operator_id`（operators.user_id）, `category`, `created_at` |
| `messages` | `id`, `conversation_id`, `sender_type`, `sender_id`, `content`, `created_at` |

- `status`: `ai_handling` / `waiting_operator` / `operator_handling` / `closed`
- `sender_type`: `customer` / `ai` / `operator`
- `sender_id`: 顧客と担当者はそのユーザーID、AIは `null` です（DBの制約 `messages_sender_identity`）。
- `content`: 空白だけの文字列は保存できません。
- 引き継ぎの理由を保存する列、更新日時の列、完了日時の列はありません。初回版では、担当者待ちを `status = 'waiting_operator'` だけで表します。

### 1.2 ログインとセッション

- **顧客:** 顧客チャット画面で Supabase Auth の匿名ログイン（`signInAnonymously()`）をしてから、APIを呼びます。匿名ユーザーのユーザーIDが `conversations.customer_user_id` になります。
  - 会話の作成（3.1）だけは、有効なセッションがなければサーバーが匿名ログインし、発行したセッションを Cookie（`@supabase/ssr` と同じ形式）で返します。画面が先にログインしていなくても会話を始められます。
- **担当者:** Supabase Auth で通常のログイン（匿名ではない）をします。
- **同じセッションを使う:** ブラウザでは `@supabase/ssr` の `createBrowserClient` を使います。APIは Cookie に入ったそのセッションを、Realtime はそのクライアントをそのまま使います。APIのために別のトークンや Cookie を作ることはしません。
- サーバーは `createServerClient` で Cookie からセッションを読みます。本人の確認には `supabase.auth.getUser()` を使い、改ざんされていないことを Supabase に確かめます。
  - セッションを読むときの環境変数は、ブラウザと同じ `NEXT_PUBLIC_SUPABASE_URL` と `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` です。`NEXT_PUBLIC_SUPABASE_URL` がサーバー用の `SUPABASE_URL` と別のプロジェクトなら、エラーにします。

### 1.3 送信者と権限はサーバーが決める（重要）

**顧客か担当者かは、サーバー側で判定します。** 画面から送られた送信者種別やユーザーIDは、権限の判定に使いません。

- サーバーは `getUser()` で取り出したユーザーIDだけを信用します。
- **担当者と判定する条件:** 匿名ユーザーではないこと（`is_anonymous` が false）と、`operators` にそのユーザーIDが登録されていることの両方を、サーバー側で確認します。どちらかを満たさなければ、担当者用のAPIは `403 forbidden` を返します。
- **会話の顧客と判定する条件:** `conversations.customer_user_id` が本人のユーザーIDと一致することです。顧客が見たり送ったりできるのは、自分の会話だけです。
- `sender_type: "ai"` のメッセージは、サーバーの中だけで作ります。外部のAPIから AI の発言を作ることはできません。
- リクエストの本文やクエリに `sender_type`、`sender_id`、`customer_user_id`、`user_id`、`operator_id`、`role` などが入っていても、**すべて無視します**。メッセージの `sender_type` と `sender_id` は、サーバーが判定した結果で決めます。
- 同じ `/api/conversations/{id}/messages` を顧客も担当者も使います。どちらとして扱うかも、セッションと `operators` からサーバーが判定します。会話の顧客本人であれば、顧客として扱います。

### 1.4 DBへの書き込みと読み取り

- `authenticated`（ブラウザのセッション）に許されているのは読み取り（select）だけです。RLS によって、顧客は自分の会話とそのメッセージ、担当者はすべての会話とメッセージを読めます。
  - RLS での担当者は、JWT の `is_anonymous` が `'false'` で、`operators` に本人の行があるユーザーです。匿名ユーザーは、誤って `operators` に登録されていても、自分の会話以外は読めません。
  - 会話の閲覧ポリシー自体にもこの条件を明示するため、`supabase/operator_read_policy_hardening.sql` を `BOTANICA_chat_setup.sql` の後に実行します。
- 読み取りのAPI（3.2・3.3）は、リクエストした本人のセッションのクライアントで読み、RLS に従います。service_role は使いません。
- 書き込み（会話の作成と状態の変更、メッセージの追加）は、API の中で service_role のクライアントを使って行います。service_role は RLS を通らないので、**書き込む前に必ず 1.3 の判定と会話の状態の確認をコードで行います**。service_role のキーはサーバーだけで使い、ブラウザには渡しません。
- 削除と、メッセージの更新はできません（権限がありません）。

### 1.5 Realtime

- `conversations` と `messages` は `supabase_realtime` に登録済みです。画面はログイン中のクライアントで `postgres_changes` を購読します。
  - 顧客: `messages` の INSERT（`conversation_id=eq.{id}`）と、`conversations` の UPDATE（`id=eq.{id}`）を購読します。
  - 担当者: `conversations` の INSERT と UPDATE、開いている会話の `messages` の INSERT（`conversation_id=eq.{id}`）を購読します。会話を切り替えたら、前の会話の購読を解除します。
- 購読が有効になったとき（初回と、接続が切れたあとの再接続のたび）は、APIで読み直して、切れている間の変更を補います（顧客は会話履歴、担当者は一覧と開いている会話）。APIの応答と Realtime で同じメッセージが届くことがあるので、画面はメッセージIDで重複を除きます。
- Realtime にも RLS がかかります。そのため、顧客には自分の会話のイベントしか届きません。
- Realtime は表示を更新するためだけに使います。メッセージの送信や状態の変更は、必ずAPIを通します。

### 1.6 エラー

```json
{ "error": { "code": "forbidden", "message": "この会話にはアクセスできません" } }
```

| HTTP | code | どんなときか |
| --- | --- | --- |
| 400 | `invalid_request` | 入力が不正（本文が空、長すぎる など） |
| 401 | `unauthorized` | Supabase のセッションがない、または無効 |
| 403 | `forbidden` | 他人の会話に送信した（3.4）、ほかの担当者が対応中の会話に返信・対応完了しようとした、`operators` に登録されていない、匿名ユーザーが担当者用のAPIを呼んだ |
| 404 | `not_found` | 会話が存在しない。メッセージの取得（3.3）では、閲覧できない会話も 404 |
| 409 | `invalid_status` | 今の状態ではその操作ができない |
| 500 | `internal_error` | サーバー側のエラー |
| 503 | `ai_reply_failed` | 顧客メッセージは保存できたが、AIの返信を作成・保存できなかった（FAQ が取得できない・0件のときを含む。3.4） |

## 2. 状態の移り変わり

```
ai_handling ──(AIが引き継ぎを判断)──▶ waiting_operator ──(担当者が開始)──▶ operator_handling ──(担当者が完了)──▶ closed
```

- `ai_handling` から `waiting_operator` へ移すのは、AIバックエンドだけです。顧客がメッセージを送ったときに、サーバーの中で判断します（4.3）。引き継ぐことは、AIの返信メッセージで顧客に伝えます。担当者の対応時間外は、翌営業日に担当者が確認する旨を伝えます（4.4）。
- `waiting_operator` から `operator_handling` へ移すのは、担当者の「対応開始」です。
- `closed` へ移すのは、担当者の「対応完了」です。`ai_handling`、`waiting_operator`、`operator_handling` のどれからでも移せます。

## 3. エンドポイント

### 3.1 会話の作成（顧客）

`POST /api/conversations`

- 認証: 匿名ログインした顧客のセッションを使います。
  - 有効なセッションがなければ、サーバーが匿名ログインし、発行したセッションを `Set-Cookie` で返します。セッションがあれば、それをそのまま使います（新しいユーザーは作りません）。
  - 匿名ではないユーザー（担当者など）は `403` になり、会話は作りません。
  - 匿名ログインできなかったとき（匿名ログインが無効など）は `401`、Supabase Auth の障害のときは `500` です。どちらも会話は作りません。
- 入力（`CreateConversationRequest`）

```json
{ "first_message": "注文した鉢植えがまだ届きません" }
```

**初回版では `first_message` に対応していません。** 送られた場合は `400 invalid_request` を返し、ログインも会話の作成もしません。本文は空か `{}` で送り、最初のメッセージは会話を作ってから `POST /api/conversations/{id}/messages`（3.4）で送ってください。

- サーバーの動き
  - `customer_user_id` にセッションのユーザーIDを、`status` に `ai_handling` を入れて会話を作ります。本文に `customer_user_id`、`status`、`category` などが入っていても使いません。
  - 会話の保存に失敗したときは `500 internal_error` を返し、会話は返しません。匿名ログインはできているので、セッションの Cookie は返ります（再試行すると同じユーザーで作ります）。
- 出力: `201 Created`（`CreateConversationResponse`）。初回版では `messages` は常に空の配列です。

```json
{
  "conversation": {
    "id": "uuid", "customer_user_id": "anon-user-uuid", "status": "ai_handling",
    "assigned_operator_id": null, "category": null, "created_at": "…"
  },
  "messages": []
}
```

### 3.2 担当者向け会話一覧

`GET /api/operator/conversations`

- 認証: 担当者（匿名ではなく、`operators` に登録済み）のセッションが必要です。セッションがなければ `401`、担当者でなければ `403` です。
- クエリ
  - `status`（任意）: 状態で絞り込みます。カンマ区切りで複数指定できます。例: `?status=waiting_operator,operator_handling`。省略すると `closed` 以外を返します。知らない状態を指定すると `400 invalid_request` です。
- 出力: `200 OK`（`ListConversationsResponse`）。`created_at` の新しい順に並べます。

```json
{
  "conversations": [
    {
      "id": "uuid", "customer_user_id": "anon-user-uuid", "status": "waiting_operator",
      "assigned_operator_id": null, "category": null, "created_at": "…",
      "last_message": { "sender_type": "customer", "content": "返金できますか？", "created_at": "…" }
    }
  ]
}
```

### 3.3 メッセージの取得（顧客・担当者）

`GET /api/conversations/{id}/messages`

- 認証: その会話の顧客本人か、担当者（匿名ではなく、`operators` に登録済み）のセッションが必要です。
  - セッションがない・無効なら `401` です。
  - 閲覧できない会話（他人の会話）と存在しない会話は、区別せずどちらも `404 not_found` を返します。会話IDが存在するかどうかを、閲覧できない人には知らせません。
  - 読み取りは本人のセッションで行い、RLS に従います。存在の確認のためにも service_role は使いません。
  - 匿名ユーザーは、`operators` に登録されていても担当者として扱わず、自分の会話だけを読めます。
- クエリ
  - `after`（任意）: ISO 8601 の日時です。これより後のメッセージだけを返します。Realtime が切れたあとに、抜けたメッセージを取り直すときに使います。日時として読めなければ `400 invalid_request` です。
- 出力: `200 OK`（`ListMessagesResponse`）。`created_at`、`id` の古い順に並べます。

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

- 認証: その会話の顧客本人か、担当者（匿名ではなく、`operators` に登録済み）のセッションが必要です。セッションがなければ `401` です。
  - 会話の顧客本人なら顧客として、そうでなく担当者なら担当者として送ります。どちらでもなければ、他人の会話なので `403` です。
- 入力（`SendMessageRequest`）。`content` は前後の空白を除いて1〜2000文字です。

```json
{ "content": "注文番号は12345です" }
```

- サーバーの動き
  - `sender_type` と `sender_id` は、1.3 の判定結果で決めます（顧客なら `customer` と本人のユーザーID、担当者なら `operator` と本人のユーザーID）。
  - 会話が `closed` のときは `409 invalid_status` を返します。
  - 担当者が送れるのは、自分が `assigned_operator_id` になっている `operator_handling` の会話だけです。
    - `ai_handling` と `waiting_operator`（対応開始の前）は `409 invalid_status`、ほかの担当者が対応中の会話は `403 forbidden` です。
    - 担当者の送信では、AIの返信は作りません（`ai_reply` は `null`）。
  - 顧客が `ai_handling` の会話に送ったときは、AIの返信を作って `ai_reply` に入れます。AIが引き継ぎを判断したときは、会話を `waiting_operator` に変えます。
  - 顧客が `waiting_operator` か `operator_handling` の会話に送ったときは、保存だけします（`ai_reply` は `null`）。
  - 確認と保存は、DB関数の中で1つのトランザクションとして行います。どの関数も会話の行を `FOR UPDATE` でロックするので、同じ会話への操作（顧客の送信、AIの返信、担当者の対応開始・返信・対応完了）は順番に処理され、完了した会話には保存されません。
    - `chat_insert_customer_message`（`supabase/chat_message_functions.sql`）: 会話の所有者と状態の確認と、顧客メッセージの保存
    - `chat_save_ai_reply`（同上）: 会話がまだ `ai_handling` かの確認と、AIの返信の保存。引き継ぎのときは `waiting_operator` への変更も同時に行い、片方が失敗すれば両方取り消されます
    - `chat_insert_operator_message`（`supabase/operator_action_functions.sql`）: 担当者の登録、会話の状態と担当者の確認と、担当者のメッセージの保存
    - AIの返信の生成（Claude の呼び出し）は、顧客メッセージの保存とAIの返信の保存の間、トランザクションの外で行います。
    - どの関数も `service_role` だけが実行でき、ブラウザ（`anon`・`authenticated`）からは実行できません。
  - AIの返信を作っている間に、担当者の操作などで会話が `ai_handling` でなくなったときは、その状態を上書きせず、AIの返信も保存しません（`201`、`ai_reply` は `null`、`conversation` は最新の状態）。
  - `category` は、まだ `null` のときだけ、AIが判定した分類を入れます。
  - 途中で失敗したときに保存されているもの

    | 失敗した場所 | 保存されているもの | 応答 |
    | --- | --- | --- |
    | 顧客メッセージの保存 | なし | `500 internal_error` |
    | AIの返信の作成（FAQ が取得できない・0件、返信文が空 など） | 顧客メッセージだけ。会話は `ai_handling` のまま | `503 ai_reply_failed` |
    | AIの返信の保存（引き継ぎでの状態の変更を含む） | 顧客メッセージだけ。返信の保存と状態の変更は取り消され、会話は `ai_handling` のまま | `503 ai_reply_failed` |

    `ai_reply_failed` のときは、顧客メッセージは保存済みです（Realtime でも届きます）。エラーの `message` は「メッセージは受け付けましたが、自動応答を作成できませんでした。同じメッセージを送り直さず、しばらくお待ちください。」です。
    - 画面は同じ内容を**自動で送り直しません**。入力欄にも戻さず、保存済みの質問を表示に残して、エラーの `message` を表示します（顧客チャットの実装：`src/components/chat-widget/ChatWidget.tsx`）。
    - 送り直すと、同じ質問が2回保存されます。会話は `ai_handling` のままなので、顧客が次に送ったメッセージには、通常どおり AI が返信します。
- 出力: `201 Created`（`SendMessageResponse`）

```json
{
  "message": { "id": "uuid", "sender_type": "customer", "sender_id": "anon-user-uuid", "content": "注文番号は12345です", "…": "…" },
  "ai_reply": { "id": "uuid", "sender_type": "ai", "sender_id": null, "content": "担当者にお繋ぎします。少々お待ちください。", "…": "…" },
  "conversation": { "id": "uuid", "status": "waiting_operator", "…": "…" }
}
```

担当者が送ったとき:

```json
{
  "message": { "id": "uuid", "sender_type": "operator", "sender_id": "operator-user-uuid", "content": "担当の者です。確認いたします。", "…": "…" },
  "ai_reply": null,
  "conversation": { "id": "uuid", "status": "operator_handling", "assigned_operator_id": "operator-user-uuid", "…": "…" }
}
```

### 3.5 対応開始（担当者）

`POST /api/operator/conversations/{id}/start`

- 認証: 担当者（匿名ではなく、`operators` に登録済み）のセッションが必要です。セッションがなければ `401`、担当者でなければ `403` です。
- 入力: 本文はいりません。担当者IDは送りません。ログイン中の本人が担当になります。
- サーバーの動き: `waiting_operator` の会話だけを `operator_handling` に変え、`assigned_operator_id` に本人のユーザーIDを入れます。それ以外の状態なら `409 invalid_status` を返します。会話がなければ `404` です。
  - DB関数 `chat_operator_start`（`supabase/operator_action_functions.sql`）の中で、会話の行を `FOR UPDATE` でロックしてから状態を確かめ、更新します（更新の条件にも `status = 'waiting_operator'` を入れます）。
  - 2人が同時に押しても、先にロックを取った1人だけが担当になります。もう1人は更新後の状態を読むので `409` になり、担当者は書き換わりません。
- 出力: `200 OK`（`ConversationActionResponse`）

### 3.6 対応完了（担当者）

`POST /api/operator/conversations/{id}/close`

- 認証: 担当者（匿名ではなく、`operators` に登録済み）のセッションが必要です。セッションがなければ `401`、担当者でなければ `403` です。
- 入力: 本文はいりません。
- サーバーの動き: 会話の `status` を `closed` にします（完了日時の列はありません。`assigned_operator_id` はそのまま残します）。
  - `operator_handling` の会話を完了できるのは、`assigned_operator_id` の本人だけです。ほかの担当者は `403 forbidden` です。
  - `ai_handling` と `waiting_operator` の会話は、どの担当者でも完了できます。
  - すでに `closed` なら `409 invalid_status` を返します。会話がなければ `404` です。
  - DB関数 `chat_operator_close`（`supabase/operator_action_functions.sql`）の中で、会話の行をロックしてから確かめ、更新します。
  - 完了した会話には、担当者の返信も顧客のメッセージも保存されません（どちらも `409`）。AIの返信を作っている間に完了された場合も、AIの返信は保存されません。
- 出力: `200 OK`（`ConversationActionResponse`）

## 4. AIの返信と引き継ぎの判定

`src/lib/support/` にあります。判定は決まったルールで行い、料金のかかるAPIは呼びません（Claude は、設定があるときに文面を整えるためだけに使います。4.5）。

### 4.1 FAQ の取得

- FAQは案件4の Supabase の `public.faqs`（`faq_number`、`category`、`question`、`answer`）だけを根拠にします。サーバーが `faq_number` 順に読み取ります（`faq-source.ts`）。
  - `faqs` を読めるのは `service_role` だけです。サーバー専用の環境変数 `SUPABASE_URL` と `SUPABASE_SECRET_KEY` で接続します（`NEXT_PUBLIC_` は付けません）。`faqs` の RLS と権限は変えません。
- FAQが取得できないとき（接続の設定がない、読み取りに失敗した、0件、形の正しくない行がある）は、判定も返信もせずに `FaqUnavailableError` にします。推測では答えません。
  - API（3.4）は **`503 ai_reply_failed`** を返します。顧客メッセージは保存済みで、AIの返信は保存せず、会話は `ai_handling` のままです。
  - 画面は同じメッセージを自動で送り直しません（3.4 の「途中で失敗したときに保存されているもの」）。

### 4.2 `createAiReply`

`createAiReply(content, { faqs?, generator?, now? })` が `{ content, handoff, category, triage }` を返します（`ai-reply.ts`）。

- APIは `content` をAIのメッセージとして保存します。`handoff` が true なら会話を `waiting_operator` に変え、`category` が null でなければ `conversations.category` に入れます（まだ null のときだけ）。
- `now` は担当者の対応時間の判定に使う現在時刻です。省略するとサーバーの現在時刻を使います。テストでは時刻を固定して渡します。
- `category` は次のように決めます。
  - FAQで案内したとき：そのFAQ（複数なら最初のFAQ）のカテゴリ
  - 引き継ぎのとき：理由から決めます（個別の返品・商品トラブルは「返品」、在庫数は「在庫」、配送に関する個別の注文は「配送」）。決められなければ null

### 4.3 判定のルール

上から順に判定し、最初に当てはまったものに決めます（`triage.ts`）。

| 順 | 判定 | 当てはまるもの | 返信 | 会話の状態 |
| --- | --- | --- | --- | --- |
| 1 | 対象外 | 株価・投資・天気・ニュースなど、ボタニカのサポートと関係のない話題（サポートの語が混ざっていても対象外） | 対象外の定型文 | `ai_handling` のまま |
| 2 | FAQで案内（破損） | 届いた商品の破損（破損・壊れ・割れ・ひび・欠け・潰れ）で、下の「個別対応」に当たらないもの | 破損のFAQ | `ai_handling` のまま |
| 3 | 担当者へ引き継ぎ | 下の表のどれか | 引き継ぎの定型文（4.4） | `waiting_operator` |
| 4 | FAQで案内（複数質問） | 1つのメッセージの複数の質問が、それぞれ別のFAQに当たるもの | 当たったFAQすべての回答 | `ai_handling` のまま |
| 5 | FAQで案内 | FAQの質問文と語が重なるもの（最も近いFAQを1件） | そのFAQの回答 | `ai_handling` のまま |
| 6 | 担当者へ引き継ぎ | どのFAQにも当たらないが、サポートの質問（商品・注文・配送・返品など）であるもの | 引き継ぎの定型文 | `waiting_operator` |
| 7 | 対象外 | それ以外 | 対象外の定型文 | `ai_handling` のまま |

**担当者への引き継ぎ（3番）の理由**

| 理由 | 当てはまるもの |
| --- | --- |
| `human_requested` | 担当者・オペレーター・責任者・上司などとの対応を求めている（例：「責任者を出してください」） |
| `inventory_quantity` | 在庫の数（FAQからは答えられない） |
| `product_issue` | 破損のうち個別対応が必要なもの、漏れ・不良品・汚れ・誤配送・不足・肌トラブル |
| `return_request` | 個別の返品・交換・返金・キャンセルの依頼（例：「返品したいのですが」） |
| `order_specific` | 注文番号・個別の注文・配送状況（届かない など）、住所や注文内容などの変更 |
| `no_faq_match` | FAQで解決できないサポートの質問（6番） |

**破損のFAQ案内と、個別対応への引き継ぎ（2番）**

- 破損の申告には、質問文が破損についてのFAQ（案件4のFAQでは No.9「届いた商品が破損していました。」）の回答で答えます。回答には、お詫び、商品到着後8日以内の連絡、送料当社負担での交換・返金が含まれます。FAQ番号はコードに書いておらず、質問文で探します。該当するFAQがなければ引き継ぎにします。
- 次のどれかに当たるときは、FAQで案内せず、引き継ぎにします。
  - 担当者・責任者などとの対応を求めている（`human_requested`）
  - 到着から8日を過ぎている（「期限を過ぎた」「2週間前」「先月」、9日以上の日数など）
  - 賠償・補償・慰謝料・弁償など、FAQにない対応を求めている
  - 注文番号などで注文を特定している
  - 漏れ・誤配送・不足・肌トラブル・未着など、ほかの問題も重なっている
- 破損と一緒に交換や返金を頼まれた場合（例：「ボトルが割れて届きました。交換してほしいです」）は、FAQが交換・返金まで案内しているので、FAQで答えます。

**FAQ の選び方（4番・5番）**

- メッセージとFAQの質問文・回答文の両方で、重なる語を数えます。語は、漢字・英数字を2文字ずつ、カタカナを1語ずつ取り出したものです（ひらがなと記号は使いません）。質問文の一致は、回答文の一致の2倍に数えます。
- 順位は、語の重みを付けて決めます。多くのFAQに出てくる語（「商品」など）は軽く、少ないFAQにしか出てこない語（「送料」など）は重く数えます（重み＝log(1 + FAQ数 ÷ その語を含むFAQ数)）。「商品について、送料はいくらですか？」のような質問でも、具体的な意図（送料）に合うFAQを選びます。
- 候補にするのは、質問文と1語以上重なるFAQだけです。

**複数の質問への FAQ 回答（4番）**

- メッセージを、句点・疑問符・感嘆符・改行・読点と「それと」「それから」「および」で、質問ごとに区切ります。
- 区切った質問ごとに最も近いFAQを選び、出てきた順に並べます（同じFAQは1回だけ）。次の質問は使いません。
  - 一致が弱い（重なる語の数で、質問文1語＋回答文1語に届かない）
  - 2番目のFAQと同点であいまい
- 2つ以上の質問が別々のFAQに当たったときだけ、それらのFAQすべてで1つの返信を作ります（例：「定期購入の解約方法と、ポイントの有効期限を教えて」→ 定期購入の解約のFAQとポイントのFAQ）。当たったのが1つ以下なら、5番の判定（最も近いFAQを1件）になります。
- 個別対応が必要な質問が1つでも混ざっていれば、2番・3番の判定が先なので、メッセージ全体を引き継ぎにします。

在庫数や個別の配送状況は、FAQから推測して答えません。

### 4.4 担当者の対応時間外の案内

- 担当者の対応時間は、**日本時間の 10:00 以上 18:00 未満**です（`business-hours.ts`）。日本時間で判定し、サーバーのタイムゾーン設定には左右されません。土日・祝日は区別しません（毎日同じ時間です）。
- 判定（4.3）は時刻によって変わりません。時間外でも、FAQで答えられる質問には通常どおり自動で答え、対象外も同じです。
- 変わるのは、引き継ぎのときの返信文だけです。会話はどちらも `waiting_operator` として保存し、担当者は次の営業日に一覧から確認できます。

| 時刻 | 引き継ぎの返信文 |
| --- | --- |
| 対応時間内 | お問い合わせありがとうございます。こちらのご用件は担当者が確認いたしますので、担当者にお繋ぎします。少々お待ちください。 |
| 対応時間外 | お問い合わせありがとうございます。ただいま担当者の対応時間外（対応時間：日本時間 10:00〜18:00）のため、こちらのご用件は翌営業日に担当者が確認します。お手数ですが、担当者からのご連絡をお待ちください。 |

- 顧客チャットの状態表示（担当者待ちの「担当者の確認待ち／お問い合わせを受け付けました。担当者が順次確認します。」）は、対応時間内・時間外で共通です。

### 4.5 返信文の作り方

返信文を作る部分（`ReplyGenerator`）は差し替えられます。どれも判定の結果は変えず、選ばれたFAQの回答だけを根拠にします。

| 作り方 | 使うとき | FAQで案内 | 引き継ぎ・対象外 |
| --- | --- | --- | --- |
| 定型文（`TemplateReplyGenerator`） | `ANTHROPIC_API_KEY` か `CLAUDE_MODEL` がないとき | 選ばれたFAQの回答（複数なら質問の順に空行で区切ってすべて）＋「ほかにご不明な点があれば、お気軽にお尋ねください。」 | 定型文（4.4、対象外の文） |
| Claude（`ClaudeReplyGenerator`） | `ANTHROPIC_API_KEY` と `CLAUDE_MODEL` の両方があるとき | Claude で文面を整える | Claude を呼ばずに定型文 |
| FAQ原文（`FaqOriginalReplyGenerator`） | `AI_REPLY_MODE=faq_original` のとき | 選ばれたFAQの回答原文（複数ならすべて） | 定型文 |

**Claude を使うとき**

- Claude を呼ぶのは「FAQで案内」のときだけです。渡すのは、**選ばれたFAQの質問と回答だけ**です（複数の質問なら、選ばれたFAQすべて）。顧客の入力の原文や注文番号、ほかのFAQは送りません。
- 複数のFAQを渡すときは1件ずつ `<faq>` で囲み、どのFAQの案内も省かずに1つの返信にまとめるよう指示します。FAQが1件のときに送る内容は、従来と同じです。
- 次のときは整形の失敗とみなし、**選ばれたFAQの回答原文をすべて**返します（複数なら質問の順に空行で区切る）。
  - 通信エラー、拒否、途中で切れた、空の応答
  - FAQにない数字が入った
  - 複数のFAQのうち、どれかの案内が抜けた（回答に数字があるFAQは、その数字が返信に1つも出てこなければ抜けとみなす。数字のないFAQの抜けは検出できない）

**テスト用の設定 `AI_REPLY_MODE=faq_original`（サーバー専用の環境変数）**

- これを指定すると、APIキーがあっても Claude を呼ばず、「FAQで案内」のときはFAQの回答原文をそのまま返します。引き継ぎと対象外は、いつもの定型文です。
- 結合テストなど、Claude の料金をかけずに実際の保存まで確かめたいときに、そのテストで起動するサーバーにだけ指定します（例: `AI_REPLY_MODE=faq_original npx next start`）。`.env.local` や本番の環境変数には入れないでください。
- 指定しないとき（通常）は、`ANTHROPIC_API_KEY` と `CLAUDE_MODEL` があれば Claude で、なければ定型文で返信します。
