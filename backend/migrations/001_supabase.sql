-- Apply once with the Supabase SQL Editor or psql as the project database owner.
-- No Auth users are created. Guest JWTs are minted only by the FinTrk backend.
begin;
create schema fintrk;
revoke all on schema fintrk from public, anon;
grant usage on schema fintrk to authenticated;

create function fintrk.current_guest() returns text
language plpgsql stable security invoker set search_path = '' as $$
declare g text := auth.jwt()->>'fintrk_guest';
begin
  if g is null or g !~ '^[a-f0-9]{64}$' then
    raise exception using errcode='42501', message='A signed FinTrk guest identity is required';
  end if;
  return g;
end $$;

create table fintrk.guest_sessions (
  id text primary key check(id ~ '^[a-f0-9]{64}$')
);
create table fintrk.transactions (
  sequence bigint generated always as identity,
  guest_id text not null references fintrk.guest_sessions(id),
  id uuid not null,
  type text not null check(type in ('income','expense')),
  "amountPaise" bigint not null check("amountPaise" between 1 and 9007199254740991),
  description text not null check(length(btrim(description)) between 1 and 200),
  category text not null check(category in ('Food & Drink','Groceries','Transport','Shopping','Bills & Utilities','Health','Entertainment','Salary','Business','Gifts','Other')),
  "paymentMethod" text not null check("paymentMethod" in ('Cash','UPI','Debit Card','Credit Card','Bank Transfer','Wallet','Other','Unspecified')),
  "dateTime" text not null check("dateTime" ~ '^\d{4}-\d{2}-\d{2}T' and isfinite("dateTime"::timestamptz)),
  source text not null check(source in ('manual','voice')),
  primary key(guest_id,id)
);
create index transactions_guest_sequence on fintrk.transactions(guest_id,sequence);
create index transactions_guest_date on fintrk.transactions(guest_id,("dateTime"));
create table fintrk.transaction_requests (
  guest_id text not null references fintrk.guest_sessions(id),
  key text not null check(length(key) between 1 and 100),
  payload jsonb not null check(jsonb_typeof(payload)='array'),
  primary key(guest_id,key)
);
create table fintrk.goals (
  sequence bigint generated always as identity,
  guest_id text not null references fintrk.guest_sessions(id), id uuid not null,
  name text not null check(length(btrim(name)) between 1 and 80),
  type text not null check(type in ('savings','spending')),
  "targetPaise" bigint not null check("targetPaise" between 1 and 9007199254740991),
  period text not null check(period in ('monthly','yearly','custom')),
  "startDate" date not null check(isfinite("startDate")),
  "endDate" date not null check(isfinite("endDate") and "endDate">="startDate"),
  category text check(category in ('Food & Drink','Groceries','Transport','Shopping','Bills & Utilities','Health','Entertainment','Salary','Business','Gifts','Other')),
  check(type='spending' or category is null),
  check(period<>'monthly' or ("startDate"=date_trunc('month',"startDate")::date and "endDate"=("startDate"+interval '1 month'-interval '1 day')::date)),
  check(period<>'yearly' or ("startDate"=date_trunc('year',"startDate")::date and "endDate"=("startDate"+interval '1 year'-interval '1 day')::date)),
  primary key(guest_id,id)
);
create index goals_guest_sequence on fintrk.goals(guest_id,sequence);
create table fintrk.goal_contributions (
  sequence bigint generated always as identity,
  guest_id text not null, id uuid not null, "goalId" uuid not null,
  "amountPaise" bigint not null check("amountPaise" between 1 and 9007199254740991),
  date date not null check(isfinite(date)),
  primary key(guest_id,id),
  foreign key(guest_id,"goalId") references fintrk.goals(guest_id,id) on delete cascade
);
create index contributions_guest_goal on fintrk.goal_contributions(guest_id,"goalId",sequence);
create table fintrk.profiles (
  guest_id text primary key references fintrk.guest_sessions(id),
  "displayName" text not null default '' check(length("displayName")<=80),
  "voiceLanguage" text not null default 'Automatic' check("voiceLanguage" in ('Automatic','English','Hindi','Hinglish','Marathi','Gujarati','Bengali'))
);

-- FORCE RLS also protects ordinary table owners. The application never uses a
-- service-role token or a security-definer function that bypasses these policies.
do $$
declare tab text;
begin
  foreach tab in array array['guest_sessions','transactions','transaction_requests','goals','goal_contributions','profiles'] loop
    execute format('alter table fintrk.%I enable row level security',tab);
    execute format('alter table fintrk.%I force row level security',tab);
    if tab='guest_sessions' then
      execute format('create policy guest_owner on fintrk.%I for all to authenticated using (id=(select fintrk.current_guest())) with check (id=(select fintrk.current_guest()))',tab);
    else
      execute format('create policy guest_owner on fintrk.%I for all to authenticated using (guest_id=(select fintrk.current_guest())) with check (guest_id=(select fintrk.current_guest()))',tab);
    end if;
  end loop;
end $$;
revoke all on all tables in schema fintrk from public, anon;
grant select,insert,update on fintrk.guest_sessions to authenticated;
grant select,insert,update,delete on fintrk.transactions,fintrk.transaction_requests,fintrk.goals,fintrk.goal_contributions,fintrk.profiles to authenticated;
grant usage,select on all sequences in schema fintrk to authenticated;

create function fintrk.transaction_list() returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(t)-'guest_id'-'sequence' order by sequence),'[]'::jsonb)
  from fintrk.transactions t where guest_id=fintrk.current_guest()
$$;
create function fintrk.goal_state() returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'goals',(select coalesce(jsonb_agg(to_jsonb(g)-'guest_id'-'sequence' order by sequence),'[]'::jsonb) from fintrk.goals g where guest_id=fintrk.current_guest()),
    'contributions',(select coalesce(jsonb_agg(to_jsonb(c)-'guest_id'-'sequence' order by sequence),'[]'::jsonb) from fintrk.goal_contributions c where guest_id=fintrk.current_guest())
  )
$$;
create function fintrk.profile() returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce((select to_jsonb(p)-'guest_id' from fintrk.profiles p where guest_id=fintrk.current_guest()),'{"displayName":"","voiceLanguage":"Automatic"}'::jsonb)
$$;

-- Each RPC is one PostgreSQL transaction. A guest-row lock serializes writes,
-- retries, contribution totals and reset for that guest without locking others.
create function public.fintrk_execute(p_operation text,p_payload jsonb default '{}'::jsonb) returns jsonb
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
        if to_jsonb(old_tx)-'guest_id'-'sequence' is distinct from item then raise exception using errcode='PT409',message='Transaction conflict'; end if;
      else
        insert into fintrk.transactions(guest_id,id,type,"amountPaise",description,category,"paymentMethod","dateTime",source)
        values(g,tx.id,tx.type,tx."amountPaise",tx.description,tx.category,tx."paymentMethod",tx."dateTime",tx.source);
      end if;
    end loop;
    insert into fintrk.transaction_requests(guest_id,key,payload) values(g,p_payload->>'key',p_payload->'records');
    return fintrk.transaction_list();
  elsif p_operation='update' then
    record_id := (p_payload->>'id')::uuid;
    select * into old_tx from fintrk.transactions where guest_id=g and id=record_id;
    if not found then raise exception using errcode='PT404',message='Transaction not found'; end if;
    tx := jsonb_populate_record(old_tx,p_payload->'patch');
    update fintrk.transactions set type=tx.type,"amountPaise"=tx."amountPaise",description=tx.description,category=tx.category,"paymentMethod"=tx."paymentMethod","dateTime"=tx."dateTime",source=tx.source where guest_id=g and id=record_id;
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

revoke all on all functions in schema fintrk from public, anon;
grant execute on all functions in schema fintrk to authenticated;
revoke all on function public.fintrk_execute(text,jsonb) from public, anon;
grant execute on function public.fintrk_execute(text,jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
