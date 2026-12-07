-- Each category can have its own icon (a key from the built-in set); null = use the type icon.
alter table categories add column icon text;
update categories set icon = case name
  when 'Salary' then 'briefcase' when 'Interest' then 'percent' when 'Other income' then 'cash'
  when 'Rent' then 'home' when 'Fuel' then 'fuel' when 'Tax' then 'tax' when 'Groceries' then 'cart'
  when 'Utilities' then 'bolt' when 'Medical' then 'medical' when 'Other' then 'dots'
  when 'Investment' then 'investment' when 'Loan' then 'bank' end;
