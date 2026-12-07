-- requires-backup
-- Families, build step 5 (docs/DATA_MODEL.md 9.1): phone and date of birth belong to the person (users), not to
-- one family's member row. Existing values are copied first (the family used last wins if a person had different
-- values in two families), then checked, and only then are the old columns dropped. Any gap rolls everything back.

alter table users add column phone text, add column date_of_birth date;

update users u set
  phone = (select m.phone from members m where m.user_id = u.id and m.phone is not null
            order by (m.family_id = u.last_family_id) desc, m.family_id limit 1),
  date_of_birth = (select m.date_of_birth from members m where m.user_id = u.id and m.date_of_birth is not null
            order by (m.family_id = u.last_family_id) desc, m.family_id limit 1);

do $$ begin
  if exists (select 1 from members where user_id is null and (phone is not null or date_of_birth is not null))
     or exists (select 1 from users u where (u.phone is null and exists (select 1 from members m where m.user_id = u.id and m.phone is not null))
                                        or (u.date_of_birth is null and exists (select 1 from members m where m.user_id = u.id and m.date_of_birth is not null))) then
    raise exception 'Profile move stopped, nothing was changed. A phone number or date of birth would have been lost.';
  end if;
end $$;

alter table members drop column phone, drop column date_of_birth;
