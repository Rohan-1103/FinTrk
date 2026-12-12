-- Apply after 001_supabase.sql and 002_auth.sql. Atomic snapshot checks and retry receipts.
begin;
create function public.fintrk_confirm_mutation(p_operation text,p_payload jsonb) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare
  g text := fintrk.current_guest();
  receipt_key text := 'mutation:' || ((p_payload->>'requestId')::uuid)::text;
  receipt jsonb := jsonb_build_array(jsonb_build_object('operation',p_operation,'payload',p_payload-'requestId'));
  previous jsonb;
  existing jsonb;
  result jsonb;
begin
  if p_operation not in ('update','remove') or receipt_key is null or jsonb_typeof(p_payload->'expected') is distinct from 'object' or p_payload->'expected'->>'id' is distinct from p_payload->>'id' then
    raise exception using errcode='23514',message='Invalid confirmation';
  end if;
  -- Same per-owner lock used by every existing mutation, reset and retry.
  perform id from fintrk.guest_sessions where id=g for update;
  if not found then raise exception using errcode='PT404',message='Owner not found'; end if;
  select payload into previous from fintrk.transaction_requests where guest_id=g and key=receipt_key;
  if found then
    if previous is distinct from receipt then raise exception using errcode='PT409',message='Confirmation retry conflict'; end if;
    return fintrk.transaction_list();
  end if;
  select to_jsonb(t)-'guest_id'-'sequence' into existing from fintrk.transactions t where guest_id=g and id=(p_payload->>'id')::uuid for update;
  if not found then raise exception using errcode='PT404',message='Transaction was deleted'; end if;
  if existing is distinct from p_payload->'expected' then raise exception using errcode='PT409',message='Transaction has changed'; end if;
  result := public.fintrk_execute(p_operation,p_payload);
  insert into fintrk.transaction_requests(guest_id,key,payload) values(g,receipt_key,receipt);
  return result;
end $$;
revoke all on function public.fintrk_confirm_mutation(text,jsonb) from public,anon;
grant execute on function public.fintrk_confirm_mutation(text,jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
