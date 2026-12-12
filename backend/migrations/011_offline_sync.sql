-- SPEC 32: committed database order wins ordinary updates; retries never reapply.
begin;
create function public.fintrk_offline(p_operation text,p_payload jsonb) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare
 g text := fintrk.current_guest();
 receipt_key text := 'offline:' || ((p_payload->>'operationId')::uuid)::text;
 receipt jsonb := jsonb_build_array(p_payload);
 previous jsonb;
 result jsonb;
 existing jsonb;
begin
 if not public.fintrk_auth_session() then raise exception using errcode='42501',message='Account required'; end if;
 if p_operation <> 'apply' or receipt_key is null or p_payload->>'kind' not in ('create','update','delete') then
   raise exception using errcode='23514',message='Invalid operation';
 end if;
 perform id from fintrk.guest_sessions where id=g for update;
 if not found then raise exception using errcode='PT404',message='Owner not found'; end if;
 select payload into previous from fintrk.transaction_requests where guest_id=g and key=receipt_key;
 if found then
   if previous is distinct from receipt then raise exception using errcode='PT409',message='Operation ID reused'; end if;
   return fintrk.transaction_list();
 end if;
 if p_payload->>'kind'='create' then
   result := public.fintrk_execute('insertBatch',jsonb_build_object('records',jsonb_build_array(p_payload->'transaction'),'key','single:' || (p_payload->'transaction'->>'id')));
 elsif p_payload->>'kind'='update' then
   result := public.fintrk_execute('update',jsonb_build_object('id',p_payload->>'id','patch',p_payload->'patch'));
 else
   select jsonb_strip_nulls((to_jsonb(t)-'guest_id'-'sequence'-'management') || t.management) into existing
     from fintrk.transactions t where guest_id=g and id=(p_payload->>'id')::uuid and management->>'deletedAt' is null;
   if not found then raise exception using errcode='PT404',message='Transaction deleted'; end if;
   if existing is distinct from p_payload->'expected' then raise exception using errcode='PT409',message='Review changed transaction before deleting'; end if;
   if coalesce((p_payload->>'resolveRefunds')::boolean,false) and
     (select coalesce(jsonb_agg(value order by value->>'id'),'[]'::jsonb) from jsonb_array_elements(fintrk.transaction_list()) where value->>'refundOf'=p_payload->>'id') is distinct from
     (select coalesce(jsonb_agg(value order by value->>'id'),'[]'::jsonb) from jsonb_array_elements(coalesce(p_payload->'expectedRefunds','[]'::jsonb))) then
     raise exception using errcode='PT409',message='Linked refunds changed';
   end if;
   result := public.fintrk_execute('remove',jsonb_build_object('id',p_payload->>'id','resolveRefunds',coalesce((p_payload->>'resolveRefunds')::boolean,false)));
 end if;
 insert into fintrk.transaction_requests(guest_id,key,payload) values(g,receipt_key,receipt);
 return result;
end $$;
revoke all on function public.fintrk_offline(text,jsonb) from public,anon;
grant execute on function public.fintrk_offline(text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
