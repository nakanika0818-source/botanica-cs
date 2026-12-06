-- 案件4 BOTANICA：担当者の閲覧ポリシーに「匿名ユーザーでないこと」を明示する
-- case4-botanica-cs の Supabase SQL Editor で、BOTANICA_chat_setup.sql の後に一度実行します（何度実行しても同じ結果です）。
-- テーブル・権限・ほかのポリシーは変更しません。
--
-- 背景
-- - 既存の "registered operators can read conversations" は、operators に本人の行があるかだけを見ています。
--   今は operators 側のポリシーが匿名ユーザー（JWT の is_anonymous が 'false' でない）に行を見せないため、
--   匿名ユーザーが誤って operators に登録されても、他人の会話とメッセージは読めません（ローカルの Postgres で確認済み）。
-- - ただしこれは operators のポリシーに頼った間接的な防御です。operators のポリシーを広げる
--   （例: 担当者どうしで一覧を見られるようにする）と、匿名ユーザーにすべての会話とメッセージが見えてしまいます。
-- - そこで、会話の閲覧ポリシー自体にも is_anonymous の条件を入れます。messages のポリシーは
--   会話の閲覧ポリシーを経由するので、メッセージにも同じ条件がかかります。Realtime にも同じ RLS がかかります。
--
-- 変わらないこと
-- - 顧客本人は、自分の会話とメッセージを引き続き読めます（"customers can read their own conversations"）。
-- - 登録済みの担当者（匿名でない）は、引き続きすべての会話とメッセージを読めます。
-- - JWT に is_anonymous がないセッションは、担当者として扱いません（operators のポリシーと同じ）。

begin;

drop policy if exists "registered operators can read conversations" on public.conversations;

create policy "registered operators can read conversations"
on public.conversations for select to authenticated
using (
  (select auth.jwt() ->> 'is_anonymous') = 'false'
  and exists (
    select 1 from public.operators as o
    where o.user_id = (select auth.uid())
  )
);

commit;

-- 確認: ポリシーの条件に is_anonymous が入っていること
select policyname, qual
from pg_catalog.pg_policies
where schemaname = 'public'
  and tablename = 'conversations'
order by policyname;
