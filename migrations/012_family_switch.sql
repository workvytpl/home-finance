-- Step 4: switching, renaming and leaving. These run as the owner because a person must see the
-- families they belong to (the row-level lock only shows one family at a time).
create function my_families(uid uuid) returns table (family_id uuid, name text, is_admin boolean)
  language sql stable security definer set search_path = public as $$
  select f.id, f.name, m.is_admin from members m join families f on f.id = m.family_id
   where m.user_id = uid and m.active order by f.name, f.id $$;

-- Only the family's owner can rename it. Returns false when the caller is not the owner.
create function rename_family(uid uuid, fid uuid, new_name text) returns boolean
  language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from members where family_id = fid and user_id = uid and active and is_admin) then return false; end if;
  update families set name = new_name where id = fid;
  return true;
end $$;
revoke all on function my_families(uuid), rename_family(uuid, uuid, text) from public;
grant execute on function my_families(uuid), rename_family(uuid, uuid, text) to hms_app;
