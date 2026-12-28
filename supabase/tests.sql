-- Run as migration administrator in an isolated test project with an existing book.
begin;
select set_config('test.real_owner',(select owner_id::text from journal.books limit 1),true);
set local role dayfolio_app;
do $$
declare n integer;
begin
perform set_config('app.owner', gen_random_uuid()::text,true);
if exists(select from journal.books) then raise exception 'unexpected read'; end if;
update journal.books set body=body;
get diagnostics n=row_count;
if n<>0 then raise exception 'unexpected update'; end if;
perform set_config('app.owner',current_setting('test.real_owner'),true);
update journal.books set body=body;
get diagnostics n=row_count;
if n<>1 then raise exception 'expected one owner'; end if;
end $$;
rollback;
