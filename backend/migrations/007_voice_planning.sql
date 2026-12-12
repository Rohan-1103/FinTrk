-- SPEC 26: theoretical allocation reversals on existing contributions; no money transfers.
begin;
alter table fintrk.goal_contributions add column direction text check(direction='withdrawal');
create or replace function fintrk.goal_state() returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
 'goals',coalesce((select jsonb_agg(fintrk.goal_json(g) order by sequence) from fintrk.goals g where guest_id=fintrk.current_guest()),'[]'::jsonb),
 'contributions',coalesce((select jsonb_agg(jsonb_strip_nulls(to_jsonb(c)-'guest_id'-'sequence') order by sequence) from fintrk.goal_contributions c where guest_id=fintrk.current_guest()),'[]'::jsonb))
$$;

create function fintrk.validate_allocations() returns trigger language plpgsql security invoker set search_path='' as $$
declare plan fintrk.goals;
begin
 perform id from fintrk.guest_sessions where id=new.guest_id for update;
 select * into plan from fintrk.goals where guest_id=new.guest_id and id=new."goalId";
 if plan.type<>'savings' then raise exception using errcode='PT409',message='Allocation requires a savings goal'; end if;
 if exists(select 1 from (select sum(sum(case when direction='withdrawal' then -"amountPaise" else "amountPaise" end)) over(order by date) balance from fintrk.goal_contributions where guest_id=new.guest_id and "goalId"=new."goalId" group by date) balances where balance<0 or balance>9007199254740991) then raise exception using errcode='PT409',message='Invalid theoretical allocation balance'; end if;
 return new;
end $$;
create trigger savings_allocations after insert or update on fintrk.goal_contributions for each row execute function fintrk.validate_allocations();

create function public.fintrk_plan(p_operation text,p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare g text:=fintrk.current_guest(); m jsonb; previous jsonb; existing jsonb; contributions jsonb; receipt_key text; result jsonb; c jsonb; selected_id uuid;
begin
 perform id from fintrk.guest_sessions where id=g for update;
 if not found then raise exception using errcode='PT404',message='Owner not found'; end if;
 if p_operation='contribute' then
   c:=p_payload->'contribution';
 elsif p_operation='confirm' then
   m:=p_payload->'mutation';receipt_key:='plan:'||((p_payload->>'requestId')::uuid)::text;
   select payload into previous from fintrk.transaction_requests where guest_id=g and fintrk.transaction_requests.key=receipt_key;
   if found then
     if previous is distinct from jsonb_build_array(coalesce(p_payload->'reviewed',m)) then raise exception using errcode='PT409',message='Conflicting confirmation retry'; end if;
     return fintrk.goal_state();
   end if;
   selected_id:=coalesce(m->'before'->>'id',m->'after'->>'id')::uuid;
   select fintrk.goal_json(t) into existing from fintrk.goals t where guest_id=g and id=selected_id;
   if coalesce(existing,'null'::jsonb) is distinct from m->'before' then raise exception using errcode='PT409',message='Plan changed'; end if;
   select coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(t)-'guest_id'-'sequence') order by sequence),'[]'::jsonb) into contributions from fintrk.goal_contributions t where guest_id=g and "goalId"=selected_id;
   if contributions is distinct from m->'expectedContributions' then raise exception using errcode='PT409',message='Allocations changed'; end if;
   if m->>'operation'='create' then
     if existing is not null then raise exception using errcode='PT409',message='Plan exists'; end if;
     result:=public.fintrk_budget('createGoal',jsonb_build_object('goal',m->'after'));
   elsif m->>'operation' in ('update','archive') then
     result:=public.fintrk_budget('updateGoal',jsonb_build_object('id',selected_id,'expected',m->'before','goal',m->'after'));
     if exists(select 1 from fintrk.goal_contributions t where guest_id=g and "goalId"=selected_id and (date<(m->'after'->>'startDate')::date or date>(m->'after'->>'endDate')::date)) then raise exception using errcode='PT409',message='Keep allocation dates within the goal'; end if;
   elsif m->>'operation' in ('allocate','withdraw') then
     c:=m->'contribution';
     if (c->>'goalId')::uuid<>selected_id or ((m->>'operation'='withdraw') is distinct from (coalesce(c->>'direction','')='withdrawal')) then raise exception using errcode='23514',message='Invalid allocation direction'; end if;
   else raise exception using errcode='23514',message='Invalid planning operation'; end if;
 else raise exception using errcode='23514',message='Invalid planning operation'; end if;
 if c is not null then
   if not exists(select 1 from fintrk.goals where guest_id=g and id=(c->>'goalId')::uuid) then raise exception using errcode='PT404',message='Goal not found'; end if;
   select jsonb_strip_nulls(to_jsonb(t)-'guest_id'-'sequence') into previous from fintrk.goal_contributions t where guest_id=g and id=(c->>'id')::uuid;
   if found then
     if previous is distinct from c then raise exception using errcode='PT409',message='Contribution retry conflict'; end if;
   else
     if exists(select 1 from fintrk.goals where guest_id=g and id=(c->>'goalId')::uuid and (type<>'savings' or management ? 'archivedOn' or (c->>'date')::date<"startDate" or (c->>'date')::date>"endDate")) then raise exception using errcode='PT409',message='Choose a valid date on an active savings goal'; end if;
     insert into fintrk.goal_contributions(guest_id,id,"goalId","amountPaise",date,direction) values(g,(c->>'id')::uuid,(c->>'goalId')::uuid,(c->>'amountPaise')::bigint,(c->>'date')::date,c->>'direction');
   end if;
 end if;
 if receipt_key is not null then insert into fintrk.transaction_requests(guest_id,key,payload) values(g,receipt_key,jsonb_build_array(coalesce(p_payload->'reviewed',m))); end if;
 return fintrk.goal_state();
end $$;
revoke all on function public.fintrk_plan(text,jsonb) from public,anon;
grant execute on function public.fintrk_plan(text,jsonb) to authenticated;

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
  insert into fintrk.goals(sequence,guest_id,id,name,type,"targetPaise",period,"startDate","endDate",category,management) overriding system value
    select sequence,destination,id,name,type,"targetPaise",period,"startDate","endDate",category,management from fintrk.goals where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
  insert into fintrk.goal_contributions(sequence,guest_id,id,"goalId","amountPaise",date,direction) overriding system value
    select sequence,destination,id,"goalId","amountPaise",date,direction from fintrk.goal_contributions where guest_id=p_guest order by sequence on conflict(guest_id,id) do nothing;
  if exists(select 1 from fintrk.goal_contributions where guest_id=destination group by "goalId" having sum(case when direction='withdrawal' then -"amountPaise" else "amountPaise" end)>9007199254740991) then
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
