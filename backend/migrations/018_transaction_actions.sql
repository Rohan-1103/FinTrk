-- Android 06. Existing transactions and receipts remain under their original owner.
begin;

-- The trigger sees each owner's ledger calendar, including ledgers managed only by Android.
create or replace function fintrk.validate_refunds() returns trigger
language plpgsql security definer set search_path='' as $$
declare zone text;
begin
  if tg_op='DELETE' then new:=old; end if;
  select coalesce(settings.reporting_time_zone,'Asia/Kolkata') into zone
    from fintrk.guest_sessions owner left join fintrk.ledger_settings settings using(user_id)
    where owner.id=new.guest_id for update of owner;
  if new.management->>'refundOf' is not null and new.type<>'expense' then raise check_violation; end if;
  if length(coalesce(new.management->>'merchant',''))>120 or length(coalesce(new.management->>'notes',''))>2000 then raise check_violation; end if;
  if new.management ? 'tags' then
    if jsonb_typeof(new.management->'tags')<>'array' or jsonb_array_length(new.management->'tags')>20 then raise check_violation; end if;
    if exists(select 1 from jsonb_array_elements(new.management->'tags') value where jsonb_typeof(value)<>'string' or length(btrim(value#>>'{}')) not between 1 and 40) then raise check_violation; end if;
  end if;
  if exists (
    select 1 from fintrk.transactions r left join fintrk.transactions o
      on o.guest_id=r.guest_id and o.id::text=r.management->>'refundOf'
    where r.guest_id=new.guest_id and r.management->>'deletedAt' is null and r.management->>'refundOf' is not null
      and (o.id is null or o.management->>'deletedAt' is not null or o.type<>'expense' or o.management->>'refundOf' is not null
        or r.type<>'expense' or r.category<>o.category
        or (r."dateTime"::timestamptz at time zone zone)::date < (o."dateTime"::timestamptz at time zone zone)::date)
  ) then raise exception using errcode='PT409',message='Refund needs an active original expense with matching category and valid date'; end if;
  if exists (
    select 1 from fintrk.transactions r join fintrk.transactions o
      on o.guest_id=r.guest_id and o.id::text=r.management->>'refundOf'
    where r.guest_id=new.guest_id and r.management->>'deletedAt' is null
    group by o.id,o."amountPaise" having sum(r."amountPaise")>o."amountPaise"
  ) then raise exception using errcode='PT409',message='Cumulative refunds exceed original expense'; end if;
  return new;
end $$;

create function fintrk.transaction_action_state(g text, moment timestamptz) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'active',coalesce(jsonb_agg(row order by sequence) filter (where deleted_at is null),'[]'::jsonb),
    'deleted',coalesce(jsonb_agg(row order by sequence) filter (where deleted_at > moment-interval '720 hours'),'[]'::jsonb)
  ) from (
    select t.sequence,
      (t.management->>'deletedAt')::timestamptz as deleted_at,
      jsonb_strip_nulls((to_jsonb(t)-'guest_id'-'sequence'-'management') || t.management) as row
    from fintrk.transactions t where t.guest_id=g
  ) rows
$$;

create function fintrk.apply_transaction_action(g text, input jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  operation text := input->>'kind';
  group_id uuid := (input->>'requestId')::uuid;
  receipt_key text := 'management:' || group_id::text;
  receipt jsonb;
  moment timestamptz;
  record_id uuid;
  target fintrk.transactions;
  proposed fintrk.transactions;
  items jsonb;
  item jsonb;
  fields jsonb;
  linked jsonb;
  reviewed jsonb;
  removed_at text;
  base_fields constant text[] := array['id','type','description','amountPaise','category','paymentMethod','dateTime','timePrecision'];
  draft_fields constant text[] := array['id','type','description','amountPaise','category','paymentMethod','dateTime','timePrecision','merchant','notes','tags'];
begin
  if input is null then return fintrk.transaction_action_state(g,clock_timestamp()); end if;
  if group_id is null or operation is null or operation not in ('split','refund','edit','delete','restore') then raise check_violation; end if;
  perform id from fintrk.guest_sessions where id=g for update;
  if not found then raise exception using errcode='PT404',message='Ledger owner not found'; end if;
  moment := clock_timestamp();
  select payload into receipt from fintrk.transaction_requests where guest_id=g and key=receipt_key;
  if found then
    if receipt is distinct from jsonb_build_array(input) then raise exception using errcode='PT409',message='Transaction action retry conflicts'; end if;
    return fintrk.transaction_action_state(g,moment);
  end if;

  if operation <> 'split' then
    record_id := (input->'expected'->>'id')::uuid;
    select * into target from fintrk.transactions where guest_id=g and id=record_id;
    if not found or jsonb_strip_nulls((to_jsonb(target)-'guest_id'-'sequence'-'management') || target.management)
        is distinct from jsonb_strip_nulls(input->'expected') then
      raise exception using errcode='PT409',message='The reviewed transaction changed';
    end if;
    if operation='restore' then
      if target.management->>'deletedAt' is null or (target.management->>'deletedAt')::timestamptz <= moment-interval '720 hours' then
        raise exception using errcode='PT409',message='Transaction is outside the recovery window or already active';
      end if;
      update fintrk.transactions set management=management-'deletedAt' where guest_id=g and id=record_id;
    elsif target.management->>'deletedAt' is not null then
      raise exception using errcode='PT409',message='The transaction is no longer active';
    end if;
  end if;

  if operation='delete' then
    if jsonb_typeof(input->'refunds') is distinct from 'array' then raise check_violation; end if;
    select coalesce(jsonb_agg(jsonb_strip_nulls((to_jsonb(r)-'guest_id'-'sequence'-'management') || r.management) order by r.id::text),'[]'::jsonb)
      into linked from fintrk.transactions r where r.guest_id=g and r.management->>'refundOf'=record_id::text and r.management->>'deletedAt' is null;
    select coalesce(jsonb_agg(jsonb_strip_nulls(value) order by value->>'id'),'[]'::jsonb)
      into reviewed from jsonb_array_elements(input->'refunds');
    if linked is distinct from reviewed then raise exception using errcode='PT409',message='Linked refunds changed after review'; end if;
    removed_at := to_char(moment at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    update fintrk.transactions set management=management || jsonb_build_object('deletedAt',removed_at)
      where guest_id=g and management->>'refundOf'=record_id::text and management->>'deletedAt' is null;
    update fintrk.transactions set management=management || jsonb_build_object('deletedAt',removed_at) where guest_id=g and id=record_id;
  elsif operation in ('split','refund') then
    items := case when operation='split' then input->'components' else jsonb_build_array(input->'record') end;
    if jsonb_typeof(items) is distinct from 'array' then raise check_violation; end if;
    if operation='split' then
      if jsonb_array_length(items) not between 2 and 10 or
         (select sum((value->>'amountPaise')::bigint) from jsonb_array_elements(items)) is distinct from (input->>'total')::numeric or
         exists(select 1 from fintrk.transactions where guest_id=g and management->>'splitGroupId'=group_id::text) then raise check_violation; end if;
    elsif target.type<>'expense' or target.management->>'refundOf' is not null then raise check_violation;
    end if;
    for item in select value from jsonb_array_elements(items) loop
      if jsonb_typeof(item) is distinct from 'object' or item-draft_fields <> '{}'::jsonb then raise check_violation; end if;
      proposed := jsonb_populate_record(null::fintrk.transactions,item);
      if proposed.type is distinct from 'expense' then raise check_violation; end if;
      if operation='split' and (
        proposed.description is distinct from items->0->>'description' or proposed.category is distinct from items->0->>'category' or
        proposed."dateTime" is distinct from items->0->>'dateTime' or proposed."timePrecision" is distinct from items->0->>'timePrecision'
      ) then raise check_violation; end if;
      fields := item-base_fields;
      fields := fields || case when operation='split' then jsonb_build_object('splitGroupId',group_id)
        else jsonb_build_object('refundOf',record_id) end;
      insert into fintrk.transactions(guest_id,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source,"timePrecision",management)
        values(g,proposed.id,proposed.type,proposed."amountPaise",proposed.description,proposed.category,proposed."paymentMethod",
          proposed."dateTime",'manual',proposed."timePrecision",fields);
    end loop;
  elsif operation='edit' then
    item := input->'record';
    if jsonb_typeof(item) is distinct from 'object' or item-draft_fields <> '{}'::jsonb then raise check_violation; end if;
    proposed := jsonb_populate_record(null::fintrk.transactions,item);
    if proposed.id is distinct from record_id or
      (target.management->>'splitGroupId' is not null and proposed.type is distinct from target.type) then raise check_violation; end if;
    fields := target.management || (item-base_fields);
    update fintrk.transactions set type=proposed.type,"amountPaise"=proposed."amountPaise",description=proposed.description,
      category=proposed.category,"paymentMethod"=proposed."paymentMethod","dateTime"=proposed."dateTime",
      "timePrecision"=proposed."timePrecision",management=fields where guest_id=g and id=record_id;
  end if;
  insert into fintrk.transaction_requests(guest_id,key,payload) values(g,receipt_key,jsonb_build_array(input));
  return fintrk.transaction_action_state(g,moment);
end $$;

create function public.fintrk_transaction_actions(p_operation text,p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
begin
  if p_operation not in ('read','apply') or (p_operation='apply' and p_payload->>'kind' is null) then raise check_violation; end if;
  return fintrk.apply_transaction_action(fintrk.current_guest(),case when p_operation='apply' then p_payload else null end);
end $$;
revoke all on function public.fintrk_transaction_actions(text,jsonb) from public,anon,authenticated;
grant execute on function public.fintrk_transaction_actions(text,jsonb) to authenticated;
revoke all on function fintrk.apply_transaction_action(text,jsonb),fintrk.transaction_action_state(text,timestamptz) from public,anon;
grant execute on function fintrk.apply_transaction_action(text,jsonb),fintrk.transaction_action_state(text,timestamptz) to authenticated;

create function public.fintrk_native_transaction_actions(p_user uuid,p_session uuid,p_input jsonb default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare g text := fintrk.account_id(p_user);
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise insufficient_privilege; end if;
  perform id from auth.users where id=p_user and email_confirmed_at is not null for key share;
  if not found then raise exception using errcode='PT401',message='Verified account required'; end if;
  perform id from auth.sessions where id=p_session and user_id=p_user and (not_after is null or not_after>now()) for key share;
  if not found then raise exception using errcode='PT401',message='Active account session required'; end if;
  if not exists(select 1 from fintrk.ledger_settings where user_id=p_user
    and (currency,minor_unit_digits,reporting_time_zone) <> ('INR',2,'Asia/Kolkata')) then raise check_violation; end if;
  if p_input is not null then
    insert into fintrk.guest_sessions(id,user_id) values(g,p_user) on conflict(id) do nothing;
    if not exists(select 1 from fintrk.guest_sessions where id=g and user_id=p_user) then raise insufficient_privilege; end if;
  end if;
  return fintrk.apply_transaction_action(g,p_input);
end $$;
revoke all on function public.fintrk_native_transaction_actions(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.fintrk_native_transaction_actions(uuid,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
