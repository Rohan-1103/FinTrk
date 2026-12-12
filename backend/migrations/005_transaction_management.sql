-- SPEC 24. Apply once after 001–004. Existing IDs, records and retry receipts are preserved.
begin;
alter table fintrk.transactions add column management jsonb not null default '{}'::jsonb check(jsonb_typeof(management)='object');
create or replace function fintrk.transaction_list() returns jsonb
language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_strip_nulls((to_jsonb(t)-'guest_id'-'sequence'-'management') || t.management) order by sequence),'[]'::jsonb) from fintrk.transactions t where guest_id=fintrk.current_guest() and management->>'deletedAt' is null
$$;
create or replace function public.fintrk_execute(p_operation text,p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare
  g text := fintrk.current_guest();
  item jsonb; old_payload jsonb;
  tx fintrk.transactions; old_tx fintrk.transactions;
  goal fintrk.goals; old_goal fintrk.goals;
  contribution fintrk.goal_contributions; old_contribution fintrk.goal_contributions;
  profile_value fintrk.profiles;
  record_id uuid;
begin
  if p_operation='hasGuest' then
    return to_jsonb(exists(select 1 from fintrk.guest_sessions where id=g));
  elsif p_operation='createGuest' then
    insert into fintrk.guest_sessions(id) values(g) on conflict(id) do nothing;
    return 'true'::jsonb;
  end if;
  perform id from fintrk.guest_sessions where id=g for update;
  if not found then raise exception using errcode='PT404',message='Guest not found'; end if;

  if p_operation='list' then return fintrk.transaction_list();
  elsif p_operation='insertBatch' then
    if jsonb_typeof(p_payload->'records') is distinct from 'array' or jsonb_array_length(p_payload->'records') not between 1 and 500 then
      raise exception using errcode='23514',message='Invalid batch';
    end if;
    if (select count(*)<>count(distinct value->>'id') from jsonb_array_elements(p_payload->'records')) then
      raise exception using errcode='23514',message='Duplicate IDs';
    end if;
    select payload into old_payload from fintrk.transaction_requests where guest_id=g and key=p_payload->>'key';
    if found then
      if old_payload is distinct from p_payload->'records' then raise exception using errcode='PT409',message='Retry conflict'; end if;
      return fintrk.transaction_list();
    end if;
    for item in select value from jsonb_array_elements(p_payload->'records') order by value->>'refundOf' nulls first loop
      if item->>'deletedAt' is not null then raise exception using errcode='PT409',message='Use restoration'; end if;
      tx := jsonb_populate_record(null::fintrk.transactions,item);
      tx.management := jsonb_strip_nulls(item - array['id','type','amountPaise','description','category','paymentMethod','dateTime','source','timePrecision']);
      select * into old_tx from fintrk.transactions where guest_id=g and id=tx.id;
      if found then
        if jsonb_strip_nulls((to_jsonb(old_tx)-'guest_id'-'sequence'-'management') || old_tx.management) is distinct from item then raise exception using errcode='PT409',message='Transaction conflict'; end if;
      else
        insert into fintrk.transactions(guest_id,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source,"timePrecision",management)
        values(g,tx.id,tx.type,tx."amountPaise",tx.description,tx.category,tx."paymentMethod",tx."dateTime",tx.source,tx."timePrecision",tx.management);
      end if;
    end loop;
    insert into fintrk.transaction_requests(guest_id,key,payload) values(g,p_payload->>'key',p_payload->'records');
    return fintrk.transaction_list();
  elsif p_operation='update' then
    record_id := (p_payload->>'id')::uuid;
    select * into old_tx from fintrk.transactions where guest_id=g and id=record_id;
    if not found then raise exception using errcode='PT404',message='Transaction not found'; end if;
    if old_tx.management->>'deletedAt' is not null then raise exception using errcode='PT404',message='Transaction deleted'; end if;
    if (p_payload->'patch') ? 'deletedAt' then raise exception using errcode='PT409',message='Use deletion or restoration'; end if;
    if (p_payload->'patch') ? 'refundOf' and p_payload->'patch'->>'refundOf' is distinct from old_tx.management->>'refundOf' then raise exception using errcode='PT409',message='Refund link cannot change'; end if;
    tx := jsonb_populate_record(old_tx,p_payload->'patch');
    tx.management := jsonb_strip_nulls(old_tx.management || ((p_payload->'patch') - array['id','type','amountPaise','description','category','paymentMethod','dateTime','source','timePrecision']));
    update fintrk.transactions set type=tx.type,"amountPaise"=tx."amountPaise",description=tx.description,category=tx.category,"paymentMethod"=tx."paymentMethod","dateTime"=tx."dateTime",source=tx.source,"timePrecision"=tx."timePrecision",management=tx.management where guest_id=g and id=record_id;
    return fintrk.transaction_list();
  elsif p_operation='listDeleted' then
    return (select coalesce(jsonb_agg(jsonb_strip_nulls((to_jsonb(t)-'guest_id'-'sequence'-'management') || t.management) order by sequence),'[]'::jsonb) from fintrk.transactions t where guest_id=g and (management->>'deletedAt')::timestamptz > now()-interval '30 days');
  elsif p_operation='restore' then
    select * into old_tx from fintrk.transactions where guest_id=g and id=(p_payload->>'id')::uuid;
    if not found or old_tx.management->>'deletedAt' is null then raise exception using errcode='PT404',message='Deleted transaction not found'; end if;
    if (old_tx.management->>'deletedAt')::timestamptz <= now()-interval '30 days' then raise exception using errcode='PT409',message='Recovery expired'; end if;
    update fintrk.transactions set management=management-'deletedAt' where guest_id=g and id=old_tx.id;
    return fintrk.transaction_list();
  elsif p_operation='remove' then
    select * into old_tx from fintrk.transactions where guest_id=g and id=(p_payload->>'id')::uuid and management->>'deletedAt' is null;
    if not found then raise exception using errcode='PT404',message='Transaction not found'; end if;
    if exists(select 1 from fintrk.transactions where guest_id=g and management->>'refundOf'=old_tx.id::text and management->>'deletedAt' is null) and coalesce(p_payload->>'resolveRefunds','false')<>'true' then raise exception using errcode='PT409',message='Resolve linked refunds explicitly'; end if;
    -- Delete dependent refunds first so the invariant is maintained by every row trigger.
    if p_payload->>'resolveRefunds'='true' then
      update fintrk.transactions set management=management || jsonb_build_object('deletedAt',to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) where guest_id=g and management->>'refundOf'=old_tx.id::text and management->>'deletedAt' is null;
    end if;
    update fintrk.transactions set management=management || jsonb_build_object('deletedAt',to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) where guest_id=g and id=old_tx.id;
    return fintrk.transaction_list();
  elsif p_operation='goalState' then return fintrk.goal_state();
  elsif p_operation='getGoal' then
    select * into goal from fintrk.goals where guest_id=g and id=(p_payload->>'id')::uuid;
    if not found then raise exception using errcode='PT404',message='Goal not found'; end if;
    return to_jsonb(goal)-'guest_id'-'sequence';
  elsif p_operation='createGoal' then
    goal := jsonb_populate_record(null::fintrk.goals,p_payload->'goal');
    select * into old_goal from fintrk.goals where guest_id=g and id=goal.id;
    if found then
      if to_jsonb(old_goal)-'guest_id'-'sequence' is distinct from p_payload->'goal' then raise exception using errcode='PT409',message='Goal conflict'; end if;
    else
      insert into fintrk.goals(guest_id,id,name,type,"targetPaise",period,"startDate","endDate",category)
      values(g,goal.id,goal.name,goal.type,goal."targetPaise",goal.period,goal."startDate",goal."endDate",goal.category);
    end if;
    return fintrk.goal_state();
  elsif p_operation='updateGoal' then
    record_id := (p_payload->>'id')::uuid;
    select * into old_goal from fintrk.goals where guest_id=g and id=record_id;
    if not found then raise exception using errcode='PT404',message='Goal not found'; end if;
    goal := jsonb_populate_record(old_goal,p_payload->'patch');
    if goal.type<>'savings' and exists(select 1 from fintrk.goal_contributions where guest_id=g and "goalId"=record_id) then
      raise exception using errcode='PT409',message='Contributed goal must remain savings';
    end if;
    update fintrk.goals set name=goal.name,type=goal.type,"targetPaise"=goal."targetPaise",period=goal.period,"startDate"=goal."startDate","endDate"=goal."endDate",category=goal.category where guest_id=g and id=record_id;
    return fintrk.goal_state();
  elsif p_operation='deleteGoal' then
    delete from fintrk.goals where guest_id=g and id=(p_payload->>'id')::uuid;
    if not found then raise exception using errcode='PT404',message='Goal not found'; end if;
    return fintrk.goal_state();
  elsif p_operation='contribute' then
    contribution := jsonb_populate_record(null::fintrk.goal_contributions,p_payload->'contribution');
    select * into goal from fintrk.goals where guest_id=g and id=contribution."goalId";
    if not found then raise exception using errcode='PT404',message='Goal not found'; end if;
    if goal.type<>'savings' then raise exception using errcode='PT409',message='Contributions require savings'; end if;
    select * into old_contribution from fintrk.goal_contributions where guest_id=g and id=contribution.id;
    if found then
      if to_jsonb(old_contribution)-'guest_id'-'sequence' is distinct from p_payload->'contribution' then raise exception using errcode='PT409',message='Contribution retry conflict'; end if;
      return fintrk.goal_state();
    end if;
    if contribution.date not between goal."startDate" and goal."endDate" then raise exception using errcode='PT409',message='Contribution outside goal period'; end if;
    if (select coalesce(sum("amountPaise"),0)+contribution."amountPaise" from fintrk.goal_contributions where guest_id=g and "goalId"=goal.id)>9007199254740991 then
      raise exception using errcode='PT409',message='Contribution total too large';
    end if;
    insert into fintrk.goal_contributions(guest_id,id,"goalId","amountPaise",date) values(g,contribution.id,contribution."goalId",contribution."amountPaise",contribution.date);
    return fintrk.goal_state();
  elsif p_operation='getProfile' then return fintrk.profile();
  elsif p_operation='updateProfile' then
    profile_value := jsonb_populate_record(null::fintrk.profiles,fintrk.profile() || (p_payload->'patch'));
    insert into fintrk.profiles(guest_id,"displayName","voiceLanguage") values(g,profile_value."displayName",profile_value."voiceLanguage")
    on conflict(guest_id) do update set "displayName"=excluded."displayName","voiceLanguage"=excluded."voiceLanguage";
    return fintrk.profile();
  elsif p_operation='resetGuest' then
    delete from fintrk.goal_contributions where guest_id=g;
    delete from fintrk.goals where guest_id=g;
    delete from fintrk.profiles where guest_id=g;
    delete from fintrk.transactions where guest_id=g;
    delete from fintrk.transaction_requests where guest_id=g;
    return 'true'::jsonb;
  end if;
  raise exception using errcode='23514',message='Unsupported storage operation';
end $$;
create or replace function public.fintrk_confirm_mutation(p_operation text,p_payload jsonb) returns jsonb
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
  select jsonb_strip_nulls((to_jsonb(t)-'guest_id'-'sequence'-'management') || t.management) into existing from fintrk.transactions t where guest_id=g and id=(p_payload->>'id')::uuid and t.management->>'deletedAt' is null for update;
  if not found then raise exception using errcode='PT404',message='Transaction was deleted'; end if;
  if existing is distinct from p_payload->'expected' then raise exception using errcode='PT409',message='Transaction has changed'; end if;
  result := public.fintrk_execute(p_operation,p_payload);
  insert into fintrk.transaction_requests(guest_id,key,payload) values(g,receipt_key,receipt);
  return result;
end $$;
create or replace function public.fintrk_migrate_guest(p_guest text,p_user uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare destination text := fintrk.account_id(p_user); previous uuid; tab text; conflict boolean;
begin
  if p_guest !~ '^[a-f0-9]{64}$' or not exists(select 1 from auth.users where id=p_user and email_confirmed_at is not null) then
    raise exception using errcode='PT409',message='Invalid migration';
  end if;
  -- Lock the source first, including repeat requests racing the first transfer.
  perform id from fintrk.guest_sessions where id=p_guest and user_id is null for update;
  select user_id into previous from fintrk.guest_migrations where guest_id=p_guest;
  if found then
    if previous<>p_user then raise exception using errcode='PT409',message='Guest already migrated'; end if;
    return true;
  end if;
  if not exists(select 1 from fintrk.guest_sessions where id=p_guest and user_id is null) then
    raise exception using errcode='PT404',message='Guest not found';
  end if;
  insert into fintrk.guest_sessions(id,user_id) values(destination,p_user) on conflict(id) do nothing;
  perform id from fintrk.guest_sessions where id=destination for update;
  -- Conflicting UUIDs abort the entire transfer; identical records are skipped.
  foreach tab in array array['transactions','goals','goal_contributions'] loop
    execute format('select exists(select 1 from fintrk.%I s join fintrk.%I d on s.id=d.id where s.guest_id=$1 and d.guest_id=$2 and (to_jsonb(s)-''guest_id''-''sequence'')<>(to_jsonb(d)-''guest_id''-''sequence''))',tab,tab) into conflict using p_guest,destination;
    if conflict then raise exception using errcode='PT409',message='Conflicting record IDs'; end if;
  end loop;
  if exists(select 1 from fintrk.transaction_requests s join fintrk.transaction_requests d on s.key=d.key where s.guest_id=p_guest and d.guest_id=destination and s.payload<>d.payload) then
    raise exception using errcode='PT409',message='Conflicting retry keys';
  end if;
  insert into fintrk.transactions(sequence,guest_id,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source,"timePrecision",management) overriding system value
    select sequence,destination,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source,"timePrecision",management from fintrk.transactions where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
  insert into fintrk.goals(sequence,guest_id,id,name,type,"targetPaise",period,"startDate","endDate",category) overriding system value
    select sequence,destination,id,name,type,"targetPaise",period,"startDate","endDate",category from fintrk.goals where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
  insert into fintrk.goal_contributions(sequence,guest_id,id,"goalId","amountPaise",date) overriding system value
    select sequence,destination,id,"goalId","amountPaise",date from fintrk.goal_contributions where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
  if exists(select 1 from fintrk.goal_contributions where guest_id=destination group by "goalId" having sum("amountPaise")>9007199254740991) then
    raise exception using errcode='PT409',message='Contribution total too large';
  end if;
  insert into fintrk.profiles(guest_id,"displayName","voiceLanguage") select destination,"displayName","voiceLanguage" from fintrk.profiles where guest_id=p_guest on conflict(guest_id) do nothing;
  insert into fintrk.transaction_requests(guest_id,key,payload) select destination,key,payload from fintrk.transaction_requests where guest_id=p_guest on conflict(guest_id,key) do nothing;
  insert into fintrk.guest_migrations(guest_id,user_id) values(p_guest,p_user);
  delete from fintrk.guest_sessions where id=p_guest and user_id is null;
  return true;
end $$;

-- Serialize owner writes and validate against the complete owner-scoped state.
-- RPC writes already take the same owner lock; this also protects direct RLS writes.
create function fintrk.validate_refunds() returns trigger
language plpgsql security invoker set search_path='' as $$
declare bad boolean;
begin
  if tg_op='DELETE' then new:=old; end if;
  perform id from fintrk.guest_sessions where id=new.guest_id for update;
  if new.management ? 'refundOf' and new.management->>'refundOf' is not null and new.type<>'expense' then raise exception using errcode='23514',message='Refund is an expense reversal'; end if;
  if length(coalesce(new.management->>'merchant',''))>120 or length(coalesce(new.management->>'notes',''))>2000 then raise exception using errcode='23514',message='Metadata too long'; end if;
  if new.management ? 'tags' then
    if jsonb_typeof(new.management->'tags')<>'array' or jsonb_array_length(new.management->'tags')>20 then raise exception using errcode='23514',message='Invalid tags'; end if;
    if exists(select 1 from jsonb_array_elements(new.management->'tags') value where jsonb_typeof(value)<>'string' or length(btrim(value#>>'{}')) not between 1 and 40) then raise exception using errcode='23514',message='Invalid tag'; end if;
  end if;
  select exists(
    select 1 from fintrk.transactions r left join fintrk.transactions o on o.guest_id=r.guest_id and o.id::text=r.management->>'refundOf'
    where r.guest_id=new.guest_id and r.management->>'deletedAt' is null and r.management->>'refundOf' is not null
    and (o.id is null or o.management->>'deletedAt' is not null or o.type<>'expense' or o.management->>'refundOf' is not null or r.type<>'expense' or r.category<>o.category or (r."dateTime"::timestamptz at time zone 'Asia/Kolkata')::date<(o."dateTime"::timestamptz at time zone 'Asia/Kolkata')::date)
  ) into bad;
  if bad then raise exception using errcode='PT409',message='Refund needs an active original expense with matching category and valid date'; end if;
  if exists(select 1 from fintrk.transactions r join fintrk.transactions o on o.guest_id=r.guest_id and o.id::text=r.management->>'refundOf' where r.guest_id=new.guest_id and r.management->>'deletedAt' is null group by o.id,o."amountPaise" having sum(r."amountPaise")>o."amountPaise") then raise exception using errcode='PT409',message='Cumulative refunds exceed original expense'; end if;
  return new;
end $$;
create trigger transaction_refunds after insert or update or delete on fintrk.transactions for each row execute function fintrk.validate_refunds();

notify pgrst,'reload schema';
commit;
