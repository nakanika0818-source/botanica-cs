-- 案件4 BOTANICA：顧客メッセージとAI返信を保存するDB関数
-- case4-botanica-cs の Supabase SQL Editor で、BOTANICA_chat_setup.sql の後に一度実行します。
-- テーブル・RLS・テーブルの権限は変更しません。
--
-- 目的
-- - 会話の所有者と状態の確認から保存までを、1つのトランザクションの中で行う。
--   会話の行を FOR UPDATE でロックするので、担当者の「対応完了」（同じ行の UPDATE）とは順番に処理される。
-- - AIの返信は、生成が終わってから別の呼び出しで保存する（Claude の呼び出し中にトランザクションを開いたままにしない）。
-- - 引き継ぎでは、AI返信の保存と waiting_operator への変更を同じトランザクションで行う。どちらかが失敗すれば両方取り消される。
--
-- 権限
-- - service_role だけが実行できる（サーバーの API から Secret key で呼ぶ）。anon・authenticated（ブラウザ）からは実行できない。
-- - SECURITY INVOKER（既定）なので、呼び出した service_role のテーブル権限の範囲でだけ動く。

begin;

-- 顧客メッセージの保存
-- 戻り値 result: ok / not_found / forbidden / closed
create or replace function public.chat_insert_customer_message(
  p_conversation_id uuid,
  p_customer_user_id uuid,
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

  -- 会話の行をロックしてから確認する（確認と保存の間に状態が変わらない）
  select * into v_conversation
  from public.conversations
  where id = p_conversation_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;
  if v_conversation.customer_user_id is distinct from p_customer_user_id then
    return jsonb_build_object('result', 'forbidden');
  end if;
  if v_conversation.status = 'closed' then
    return jsonb_build_object('result', 'closed');
  end if;

  insert into public.messages (conversation_id, sender_type, sender_id, content)
  values (p_conversation_id, 'customer', p_customer_user_id, p_content)
  returning * into v_message;

  return jsonb_build_object(
    'result', 'ok',
    'message', to_jsonb(v_message),
    'conversation', to_jsonb(v_conversation)
  );
end;
$$;

-- AI返信の保存（引き継ぎなら waiting_operator への変更も同時に行う）
-- 戻り値 result: ok / status_changed（会話がもう ai_handling でないので何もしなかった） / not_found
create or replace function public.chat_save_ai_reply(
  p_conversation_id uuid,
  p_content text,
  p_handoff boolean,
  p_category text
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
  select * into v_conversation
  from public.conversations
  where id = p_conversation_id
  for update;

  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;
  -- 生成中に担当者などが状態を変えていたら、上書きせず、返信も保存しない
  if v_conversation.status <> 'ai_handling' then
    return jsonb_build_object('result', 'status_changed', 'conversation', to_jsonb(v_conversation));
  end if;

  insert into public.messages (conversation_id, sender_type, sender_id, content)
  values (p_conversation_id, 'ai', null, p_content)
  returning * into v_message;

  update public.conversations
  set
    status = case when p_handoff then 'waiting_operator' else status end,
    -- 分類は、まだ決まっていないときだけ入れる
    category = coalesce(category, nullif(btrim(p_category), ''))
  where id = p_conversation_id
  returning * into v_conversation;

  return jsonb_build_object(
    'result', 'ok',
    'message', to_jsonb(v_message),
    'conversation', to_jsonb(v_conversation)
  );
end;
$$;

-- サーバー専用にする。Postgres は関数の実行権限を既定で PUBLIC に与え、
-- Supabase は public スキーマの新しい関数に anon・authenticated の実行権限を与えるため、明示的に取り消す。
revoke all on function public.chat_insert_customer_message(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.chat_save_ai_reply(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.chat_insert_customer_message(uuid, uuid, text) to service_role;
grant execute on function public.chat_save_ai_reply(uuid, text, boolean, text) to service_role;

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
  and p.proname in ('chat_insert_customer_message', 'chat_save_ai_reply')
order by p.proname;
