create role dayfolio_app login noinherit nobypassrls;
create schema journal;
revoke all on schema journal from public,anon,authenticated;
grant usage on schema journal to dayfolio_app;
create table journal.books(owner_id uuid primary key references auth.users(id), body jsonb not null default '{}');
alter table journal.books enable row level security;
alter table journal.books force row level security;
revoke all on journal.books from public,anon,authenticated;
grant select,update(body) on journal.books to dayfolio_app;
create policy own on journal.books for all to dayfolio_app
using(owner_id=current_setting('app.owner',true)::uuid)
with check(owner_id=current_setting('app.owner',true)::uuid);
