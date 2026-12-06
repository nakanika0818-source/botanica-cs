-- 案件4 BOTANICA：担当者の「対応開始」「返信」「対応完了」を行うDB関数
-- case4-botanica-cs の Supabase SQL Editor で、BOTANICA_chat_setup.sql と chat_message_functions.sql の後に一度実行します
-- （何度実行しても同じ結果です）。テーブル・RLS・テーブルの権限は変更しません。
--
-- 目的
-- - 状態の確認と書き込みを、1つのトランザクションの中で行う。
-- - 顧客メッセージの保存（chat_insert_customer_message）・AI返信の保存（chat_save_ai_reply）と同じく、
--   会話の行を FOR UPDATE でロックしてから確認する。同じ会話への操作は順番に処理され、結果が食い違わない。
--   - 2人が同時に対応開始しても、先にロックを取った1人だけが担当になる。後の1人はロックが外れてから
--     更新後の行（operator_handling）を読むので invalid_status になる。
--   - 対応完了と返信が重なっても、完了した会話には返信を保存しない。
--   - AIの返信を作っている間に対応完了されたら、chat_save_ai_reply が status_changed を返し、返信を保存しない。
--
-- 担当者の確認
-- - 匿名でないことと operators への登録は、API がセッション（getUser と RLS）で確かめてから呼ぶ。
-- - 関数の中でも、p_operator_id が operators に登録されているかを確かめる（未登録なら not_operator）。
--
-- 権限
-- - service_role だけが実行できる（サーバーの API から Secret key で呼ぶ）。anon・authenticated（ブラウザ）からは実行できない。
-- - SECURITY INVOKER（既定）なので、呼び出した service_role のテーブル権限の範囲でだけ動く。

begin;

-- 対応開始：waiting_operator の会話だけを operator_handling にし、本人を担当にする
-- 戻り値 result: ok / not_operator / not_found / invalid_status
create or replace function public.chat_operator_start(
  p_conversation_id uuid,
  p_operator_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_conversation public.conversations;
begin
  if not exists (select 1 from public.operators where user_id = p_operator_id) then
    return jsonb_build_object('result', 'not_operator');
  end if;

  select * into v_conversation
  from public.conversations
  where id = p_conversation_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v_conversation.status <> 'waiting_operator' then
    return jsonb_build_object('result', 'invalid_status', 'conversation', to_jsonb(v_conversation));
  end if;

  update public.conversations
  set status = 'operator_handling', assigned_operator_id = p_operator_id
  where id = p_conversation_id
    and status = 'waiting_operator'
  returning * into v_conversation;

  return jsonb_build_object('result', 'ok', 'conversation', to_jsonb(v_conversation));
end;
$$;

-- 担当者の返信：本人が担当している operator_handling の会話にだけ保存する
-- 戻り値 result: ok / not_operator / not_found / closed / invalid_status / forbidden
create or replace function public.chat_insert_operator_message(
  p_conversation_id uuid,
  p_operator_id uuid,
  p_content text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_conversation public.conversations;
  v_message public.messages;
begin
  if p_content is null or length(btrim(p_content)) = 0 or char_length(p_content) > 2000 then
    raise exception 'content must be 1-2000 characters' using errcode = '22023';
  end if;
  if not exists (select 1 from public.operators where user_id = p_operator_id) then
    return jsonb_build_object('result', 'not_operator');
  end if;

  select * into v_conversation
  from public.conversations
  where id = p_conversation_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v_conversation.status = 'closed' then
    return jsonb_build_object('result', 'closed', 'conversation', to_jsonb(v_conversation));
  end if;
  if v_conversation.status <> 'operator_handling' then
    return jsonb_build_object('result', 'invalid_status', 'conversation', to_jsonb(v_conversation));
  end if;
  if v_conversation.assigned_operator_id is distinct from p_operator_id then
    return jsonb_build_object('result', 'forbidden');
  end if;

  insert into public.messages (conversation_id, sender_type, sender_id, content)
  values (p_conversation_id, 'operator', p_operator_id, p_content)
  returning * into v_message;

  return jsonb_build_object(
    'result', 'ok',
    'message', to_jsonb(v_message),
    'conversation', to_jsonb(v_conversation)
  );
end;
$$;

-- 対応完了：closed にする
-- - operator_handling の会話は、担当している本人だけが完了できる
-- - ai_handling と waiting_operator の会話は、どの担当者でも完了できる
-- 戻り値 result: ok / not_operator / not_found / invalid_status（すでに closed） / forbidden
create or replace function public.chat_operator_close(
  p_conversation_id uuid,
  p_operator_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_conversation public.conversations;
begin
  if not exists (select 1 from public.operators where user_id = p_operator_id) then
    return jsonb_build_object('result', 'not_operator');
  end if;

  select * into v_conversation
  from public.conversations
  where id = p_conversation_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v_conversation.status = 'closed' then
    return jsonb_build_object('result', 'invalid_status', 'conversation', to_jsonb(v_conversation));
  end if;
  if v_conversation.status = 'operator_handling'
     and v_conversation.assigned_operator_id is distinct from p_operator_id then
    return jsonb_build_object('result', 'forbidden');
  end if;

  update public.conversations
  set status = 'closed'
  where id = p_conversation_id
  returning * into v_conversation;

  return jsonb_build_object('result', 'ok', 'conversation', to_jsonb(v_conversation));
end;
$$;

-- サーバー専用にする（chat_message_functions.sql と同じ理由で、PUBLIC・anon・authenticated から明示的に取り消す）
revoke all on function public.chat_operator_start(uuid, uuid) from public, anon, authenticated;
revoke all on function public.chat_insert_operator_message(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.chat_operator_close(uuid, uuid) from public, anon, authenticated;
grant execute on function public.chat_operator_start(uuid, uuid) to service_role;
grant execute on function public.chat_insert_operator_message(uuid, uuid, text) to service_role;
grant execute on function public.chat_operator_close(uuid, uuid) to service_role;

commit;

-- 確認：実行できるロール（service_role だけが true であること）
select
  p.proname as function_name,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('service_role', p.oid, 'execute') as service_role
from pg_catalog.pg_proc p
join pg_catalog.pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in ('chat_operator_start', 'chat_insert_operator_message', 'chat_operator_close')
order by p.proname;
