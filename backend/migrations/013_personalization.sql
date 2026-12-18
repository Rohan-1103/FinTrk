-- Apply once after 001-012, before deploying SPEC 34. Existing profiles retain defaults.
begin;
alter table fintrk.profiles add column personalization jsonb check(personalization is null or jsonb_typeof(personalization)='object');
create or replace function public.fintrk_profile(p_operation text,p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare g text:=fintrk.current_guest();
begin
 perform id from fintrk.guest_sessions where id=g for update;
 if not found then raise exception using errcode='PT404',message='Owner not found';end if;
 if p_operation='getProfile' then return fintrk.profile();end if;
 if p_operation<>'updateProfile' then raise exception using errcode='23514',message='Invalid profile operation';end if;
 perform public.fintrk_execute('updateProfile',p_payload);
 if (p_payload->'patch')?'appearance' then update fintrk.profiles set appearance=p_payload->'patch'->>'appearance' where guest_id=g;end if;
 if (p_payload->'patch')?'personalization' then update fintrk.profiles set personalization=p_payload->'patch'->'personalization' where guest_id=g;end if;
 return fintrk.profile();
end $$;
revoke all on function public.fintrk_profile(text,jsonb) from public,anon;
grant execute on function public.fintrk_profile(text,jsonb) to authenticated;
-- Retain the existing atomic transfer and its authorization checks. Copy the
-- additional profile columns only when the destination has no saved profile.
alter function public.fintrk_migrate_guest(text,uuid) set schema fintrk;
alter function fintrk.fintrk_migrate_guest(text,uuid) rename to migrate_guest_before_personalization;
create function public.fintrk_migrate_guest(p_guest text,p_user uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare source_profile fintrk.profiles;destination text:=fintrk.account_id(p_user);has_profile boolean;result boolean;
begin
 perform id from fintrk.guest_sessions where id in (p_guest,destination) order by id for update;
 select exists(select 1 from fintrk.profiles where guest_id=destination) into has_profile;
 select * into source_profile from fintrk.profiles where guest_id=p_guest;
 result:=fintrk.migrate_guest_before_personalization(p_guest,p_user);
 if not has_profile and source_profile.guest_id is not null then
  update fintrk.profiles set appearance=source_profile.appearance,personalization=source_profile.personalization where guest_id=destination;
 end if;
 return result;
end $$;
revoke all on function public.fintrk_migrate_guest(text,uuid) from public,anon,authenticated;
grant execute on function public.fintrk_migrate_guest(text,uuid) to service_role;
notify pgrst,'reload schema';
commit;
