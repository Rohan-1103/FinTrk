-- Android 05. Preserve the existing owner, transaction IDs and deletion cascade.
begin;

create or replace function fintrk.lock_legacy_owner_settings() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.user_id is not null and (
    coalesce(auth.jwt()->>'role','') <> 'service_role' or fintrk.ledger_settings_json(new.user_id) is null
  ) then
    perform fintrk.require_legacy_ledger(new.user_id);
  end if;
  return new;
end $$;

-- Express validates the active account and transaction schema before calling this
-- service-role-only RPC. Legacy ledger operations keep their existing RLS gate.
create function public.fintrk_manual_ledger_transactions(p_user uuid,p_session uuid,p_change jsonb default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  owner_id text := fintrk.account_id(p_user);
  settings jsonb;
  record_id uuid;
  fields jsonb;
  previous jsonb;
  receipt_key text;
  entry fintrk.transactions;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise insufficient_privilege; end if;
  perform id from auth.users where id=p_user and email_confirmed_at is not null for key share;
  if not found then raise exception using errcode='PT401',message='Verified account not found'; end if;
  perform id from auth.sessions where id=p_session and user_id=p_user and (not_after is null or not_after>now()) for key share;
  if not found then raise exception using errcode='PT401',message='Active account session required'; end if;
  settings := fintrk.ledger_settings_json(p_user);
  if settings is null or settings = '{"currency":"INR","minorUnitDigits":2,"reportingTimeZone":"Asia/Kolkata"}'::jsonb then
    raise exception using errcode='PT409',message='This path requires a configured non-legacy ledger';
  end if;

  if p_change is not null then
    insert into fintrk.guest_sessions(id,user_id) values(owner_id,p_user) on conflict(id) do nothing;
    perform id from fintrk.guest_sessions where id=owner_id and user_id=p_user for update;
    if not found then raise insufficient_privilege; end if;

    if p_change ? 'create' then
      fields := p_change->'create';
      entry := jsonb_populate_record(null::fintrk.transactions,fields);
      receipt_key := 'single:' || entry.id::text;
      select payload into previous from fintrk.transaction_requests where guest_id=owner_id and key=receipt_key;
      if found then
        if previous is distinct from jsonb_build_array(fields) then
          raise exception using errcode='PT409',message='Transaction retry conflicts';
        end if;
      else
        insert into fintrk.transactions(guest_id,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source,"timePrecision",management)
          values(owner_id,entry.id,entry.type,entry."amountPaise",entry.description,entry.category,
            entry."paymentMethod",entry."dateTime",'manual',entry."timePrecision",
            fields - array['id','type','amountPaise','description','category','paymentMethod','dateTime','source','timePrecision']);
        insert into fintrk.transaction_requests(guest_id,key,payload)
          values(owner_id,receipt_key,jsonb_build_array(fields));
      end if;
    else
      record_id := (p_change->>'id')::uuid;
      fields := p_change->'patch';
      select * into entry from fintrk.transactions where guest_id=owner_id and id=record_id
        and management->>'deletedAt' is null and management->>'refundOf' is null and management->>'splitGroupId' is null;
      if not found then raise exception using errcode='PT404',message='Manual transaction not found'; end if;
      entry := jsonb_populate_record(entry,fields);
      update fintrk.transactions set type=entry.type,"amountPaise"=entry."amountPaise",description=entry.description,
        category=entry.category,"paymentMethod"=entry."paymentMethod","dateTime"=entry."dateTime","timePrecision"=entry."timePrecision",
        management=entry.management || (fields - array['type','amountPaise','description','category','paymentMethod','dateTime','timePrecision'])
        where guest_id=owner_id and id=record_id;
    end if;
  end if;
  return (select coalesce(jsonb_agg(jsonb_strip_nulls((to_jsonb(t)-'guest_id'-'sequence'-'management') || t.management)
    order by t.sequence),'[]'::jsonb)
    from fintrk.transactions t where t.guest_id=owner_id and t.management->>'deletedAt' is null);
end $$;

revoke all on function public.fintrk_manual_ledger_transactions(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.fintrk_manual_ledger_transactions(uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
