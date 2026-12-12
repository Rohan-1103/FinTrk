-- SPEC 25: spending goals gain period configuration history. No financial records are rewritten.
begin;
alter table fintrk.goals add column management jsonb not null default '{}'::jsonb check(jsonb_typeof(management)='object');
alter table fintrk.goals drop constraint if exists goals_period_check;
alter table fintrk.goals add constraint goals_period_check check(period in ('weekly','monthly','yearly','custom'));
alter table fintrk.goals add constraint goals_weekly_check check(period<>'weekly' or (type='spending' and extract(isodow from "startDate")=1 and "endDate"="startDate"+6));
alter table fintrk.goals add constraint goals_budget_type_check check(not(management ? 'budget') or type='spending');

create function fintrk.goal_json(p_goal fintrk.goals) returns jsonb language sql immutable security invoker set search_path='' as $$
 select (to_jsonb(p_goal)-'guest_id'-'sequence'-'management') || (p_goal).management
$$;
create or replace function fintrk.goal_state() returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object(
 'goals',coalesce((select jsonb_agg(fintrk.goal_json(g) order by sequence) from fintrk.goals g where guest_id=fintrk.current_guest()),'[]'::jsonb),
 'contributions',coalesce((select jsonb_agg(to_jsonb(c)-'guest_id'-'sequence' order by sequence) from fintrk.goal_contributions c where guest_id=fintrk.current_guest()),'[]'::jsonb))
$$;

-- The backend computes periods with the shared TypeScript engine. Expected snapshots
-- protect the read/compute/write boundary; owner locks also serialize renewal receipts.
create function public.fintrk_budget(p_operation text,p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare
 g text:=fintrk.current_guest(); item jsonb; change jsonb; existing fintrk.goals; goal fintrk.goals;
 receipt jsonb; previous jsonb; receipt_key text; record_id uuid;
begin
 perform id from fintrk.guest_sessions where id=g for update;
 if not found then raise exception using errcode='PT404',message='Owner not found'; end if;
 if p_operation in ('renewBudget','renewalReceipt') then
   record_id:=(p_payload->>'id')::uuid;
   receipt_key:='budget-renew:' || ((p_payload->>'requestId')::uuid)::text;
   receipt:=jsonb_build_array(jsonb_build_object('goalId',record_id));
   select payload into previous from fintrk.transaction_requests where guest_id=g and key=receipt_key;
   if found then
     if previous is distinct from receipt then raise exception using errcode='PT409',message='Renewal request conflict'; end if;
     return fintrk.goal_state();
   elsif p_operation='renewalReceipt' then return 'null'::jsonb;
   end if;
 end if;
 if p_operation='syncBudgets' then
   if jsonb_typeof(p_payload->'changes') is distinct from 'array' then raise exception using errcode='23514',message='Invalid period synchronization'; end if;
   for change in select value from jsonb_array_elements(p_payload->'changes') loop
     select * into existing from fintrk.goals where guest_id=g and id=(change->'goal'->>'id')::uuid;
     if not found then raise exception using errcode='PT404',message='Goal not found'; end if;
     if fintrk.goal_json(existing) is distinct from change->'expected' then raise exception using errcode='PT409',message='Budget changed'; end if;
     if ((change->'goal')-'budgetPeriods') is distinct from ((change->'expected')-'budgetPeriods') then raise exception using errcode='23514',message='Synchronization cannot change settings'; end if;
     update fintrk.goals set management=((change->'goal')-array['id','name','type','targetPaise','period','startDate','endDate','category']) where guest_id=g and id=existing.id;
   end loop;
   return fintrk.goal_state();
 elsif p_operation='deleteGoal' then
   select * into existing from fintrk.goals where guest_id=g and id=(p_payload->>'id')::uuid;
   if not found then raise exception using errcode='PT404',message='Goal not found'; end if;
   if existing.management ? 'budget' then raise exception using errcode='PT409',message='Archive a budget to preserve history'; end if;
   delete from fintrk.goals where guest_id=g and id=existing.id;
   return fintrk.goal_state();
 elsif p_operation not in ('createGoal','updateGoal','renewBudget') then
   raise exception using errcode='23514',message='Unsupported budget operation';
 end if;
 item:=p_payload->'goal';goal:=jsonb_populate_record(null::fintrk.goals,item);
 goal.management:=item-array['id','name','type','targetPaise','period','startDate','endDate','category'];
 if jsonb_typeof(goal.management) is distinct from 'object' or (goal.management ? 'budget' and (jsonb_typeof(goal.management->'budgetPeriods') is distinct from 'array' or jsonb_array_length(goal.management->'budgetPeriods') not between 1 and 1200)) then raise exception using errcode='23514',message='Invalid budget history'; end if;
 select * into existing from fintrk.goals where guest_id=g and id=goal.id;
 if p_operation='createGoal' then
   if found then
     if (fintrk.goal_json(existing)-'budgetPeriods') is distinct from (item-'budgetPeriods') then raise exception using errcode='PT409',message='Goal conflict'; end if;
     return fintrk.goal_state();
   end if;
   insert into fintrk.goals(guest_id,id,name,type,"targetPaise",period,"startDate","endDate",category,management) values(g,goal.id,goal.name,goal.type,goal."targetPaise",goal.period,goal."startDate",goal."endDate",goal.category,goal.management);
 else
   if not found or goal.id is distinct from (p_payload->>'id')::uuid then raise exception using errcode='PT404',message='Goal not found'; end if;
   if fintrk.goal_json(existing) is distinct from p_payload->'expected' then raise exception using errcode='PT409',message='Budget changed'; end if;
   if goal.type<>'savings' and exists(select 1 from fintrk.goal_contributions where guest_id=g and "goalId"=goal.id) then raise exception using errcode='PT409',message='Contributed goal must remain savings'; end if;
   update fintrk.goals set name=goal.name,type=goal.type,"targetPaise"=goal."targetPaise",period=goal.period,"startDate"=goal."startDate","endDate"=goal."endDate",category=goal.category,management=goal.management where guest_id=g and id=goal.id;
 end if;
 if p_operation='renewBudget' then insert into fintrk.transaction_requests(guest_id,key,payload) values(g,receipt_key,receipt); end if;
 return fintrk.goal_state();
end $$;
revoke all on function public.fintrk_budget(text,jsonb) from public,anon;
grant execute on function public.fintrk_budget(text,jsonb) to authenticated;

-- Guest transfer is redefined below to include the additive goal metadata column.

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
