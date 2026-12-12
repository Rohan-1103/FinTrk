-- Apply after 001, 002 and 003. Preserve stated time uncertainty without inventing clock times.
begin;
alter table fintrk.transactions add column "timePrecision" text check("timePrecision" in ('day','morning','afternoon','evening','night'));
create or replace function fintrk.transaction_list() returns jsonb
language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(t)-'guest_id'-'sequence') order by sequence),'[]'::jsonb) from fintrk.transactions t where guest_id=fintrk.current_guest()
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
    for item in select value from jsonb_array_elements(p_payload->'records') loop
      tx := jsonb_populate_record(null::fintrk.transactions,item);
      select * into old_tx from fintrk.transactions where guest_id=g and id=tx.id;
      if found then
        if jsonb_strip_nulls(to_jsonb(old_tx)-'guest_id'-'sequence') is distinct from item then raise exception using errcode='PT409',message='Transaction conflict'; end if;
      else
        insert into fintrk.transactions(guest_id,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source,"timePrecision")
        values(g,tx.id,tx.type,tx."amountPaise",tx.description,tx.category,tx."paymentMethod",tx."dateTime",tx.source,tx."timePrecision");
      end if;
    end loop;
    insert into fintrk.transaction_requests(guest_id,key,payload) values(g,p_payload->>'key',p_payload->'records');
    return fintrk.transaction_list();
  elsif p_operation='update' then
    record_id := (p_payload->>'id')::uuid;
    select * into old_tx from fintrk.transactions where guest_id=g and id=record_id;
    if not found then raise exception using errcode='PT404',message='Transaction not found'; end if;
    tx := jsonb_populate_record(old_tx,p_payload->'patch');
    update fintrk.transactions set type=tx.type,"amountPaise"=tx."amountPaise",description=tx.description,category=tx.category,"paymentMethod"=tx."paymentMethod","dateTime"=tx."dateTime",source=tx.source,"timePrecision"=tx."timePrecision" where guest_id=g and id=record_id;
    return fintrk.transaction_list();
  elsif p_operation='remove' then
    delete from fintrk.transactions where guest_id=g and id=(p_payload->>'id')::uuid;
    if not found then raise exception using errcode='PT404',message='Transaction not found'; end if;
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
  select jsonb_strip_nulls(to_jsonb(t)-'guest_id'-'sequence') into existing from fintrk.transactions t where guest_id=g and id=(p_payload->>'id')::uuid for update;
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
  insert into fintrk.transactions(sequence,guest_id,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source,"timePrecision") overriding system value
    select sequence,destination,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source,"timePrecision" from fintrk.transactions where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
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
notify pgrst,'reload schema';
commit;
