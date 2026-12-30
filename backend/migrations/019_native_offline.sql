-- Android 07. Extend the existing owner-scoped offline receipt contract to non-legacy ledgers.
begin;

create function public.fintrk_native_offline(p_user uuid,p_session uuid,p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  g text := fintrk.account_id(p_user);
  request_id uuid := (p_input->>'operationId')::uuid;
  receipt_key text := 'offline:' || request_id::text;
  operation text := p_input->>'kind';
  received jsonb := jsonb_build_array(p_input);
  previous jsonb;
  record_id uuid;
  snapshot jsonb;
  patch jsonb;
  result jsonb;
begin
  -- Reuse the Android ledger gate, including live session and reporting settings checks.
  perform public.fintrk_native_transaction_actions(p_user,p_session);
  if request_id is null or operation is null or operation not in ('create','update','delete') then raise check_violation; end if;
  insert into fintrk.guest_sessions(id,user_id) values(g,p_user) on conflict(id) do nothing;
  perform id from fintrk.guest_sessions where id=g and user_id=p_user for update;
  if not found then raise insufficient_privilege; end if;

  select payload into previous from fintrk.transaction_requests where guest_id=g and key=receipt_key;
  if found then
    if previous is distinct from received then raise exception using errcode='PT409',message='Operation ID reused'; end if;
    return fintrk.transaction_action_state(g,clock_timestamp())->'active';
  end if;

  if operation='create' then
    if p_input->'transaction'->>'source' is distinct from 'manual' or
       (p_input->'transaction') ?| array['refundOf','splitGroupId','deletedAt'] then raise check_violation; end if;
    result := public.fintrk_manual_ledger_transactions(p_user,p_session,jsonb_build_object('create',p_input->'transaction'));
  elsif operation='update' then
    record_id := (p_input->>'id')::uuid;
    patch := p_input->'patch';
    if jsonb_typeof(patch) is distinct from 'object' or patch='{}'::jsonb or
       patch ?| array['id','source','refundOf','splitGroupId','deletedAt'] then raise check_violation; end if;
    select jsonb_strip_nulls((to_jsonb(t)-'guest_id'-'sequence'-'management') || t.management)
      into snapshot from fintrk.transactions t where t.guest_id=g and t.id=record_id and t.management->>'deletedAt' is null;
    if not found then raise exception using errcode='PT404',message='The transaction is no longer active'; end if;
    result := fintrk.apply_transaction_action(g,jsonb_build_object(
      'kind','edit','requestId',request_id,'expected',snapshot,
      'record',(snapshot - array['source','refundOf','splitGroupId','deletedAt']) || patch
    ))->'active';
  else
    if p_input->>'id' is distinct from p_input->'expected'->>'id' then raise check_violation; end if;
    result := fintrk.apply_transaction_action(g,jsonb_build_object(
      'kind','delete','requestId',request_id,'expected',p_input->'expected',
      'refunds',case when p_input->>'resolveRefunds'='true' then coalesce(p_input->'expectedRefunds','[]'::jsonb) else '[]'::jsonb end
    ))->'active';
  end if;
  insert into fintrk.transaction_requests(guest_id,key,payload) values(g,receipt_key,received);
  return result;
end $$;

revoke all on function public.fintrk_native_offline(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.fintrk_native_offline(uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
