-- Apply after 013. Quota accounting only; no commands, audio or financial records.
begin;
create table fintrk.ai_usage(singleton boolean primary key default true check(singleton),revision bigint not null default 0,state jsonb not null default '{"events":[]}');
insert into fintrk.ai_usage(singleton) values(true);
alter table fintrk.ai_usage enable row level security;
revoke all on fintrk.ai_usage from public,anon,authenticated;
create function public.fintrk_ai_usage(p_operation text,p_revision bigint default 0,p_state jsonb default '{"events":[]}') returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;changed integer;
begin
 if coalesce(auth.jwt()->>'role','')<>'service_role' then raise insufficient_privilege;end if;
 if p_operation='read' then select jsonb_build_object('revision',revision,'state',state) into result from fintrk.ai_usage where singleton;return result;end if;
 if p_operation<>'save' or jsonb_typeof(p_state->'events') is distinct from 'array' then raise check_violation;end if;
 update fintrk.ai_usage set state=p_state,revision=revision+1 where singleton and revision=p_revision;
 get diagnostics changed=row_count;return to_jsonb(changed=1);
end $$;
revoke all on function public.fintrk_ai_usage(text,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.fintrk_ai_usage(text,bigint,jsonb) to service_role;
commit;
