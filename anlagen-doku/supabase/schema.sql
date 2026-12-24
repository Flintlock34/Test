-- Anlagen-Doku: Geräte-Sync
-- Einmal komplett im Supabase SQL Editor ausführen (Dashboard → SQL Editor → New query → Run).
-- Danach Mitglieder ganz unten eintragen.

-- 1) Wer darf mitarbeiten? (nur per SQL / Table Editor pflegbar, nicht über die App)
create table if not exists public.mitglieder (
  email text primary key
);
alter table public.mitglieder enable row level security;

-- Mitglied ist, wer in der Liste steht, oder einen bestätigten Zugang
-- name@anlagen.intern hat (vom Admin unter Authentication → Users angelegt;
-- an diese Domain kann niemand selbst eine Bestätigungsmail empfangen).
create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.mitglieder
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  ) or exists (
    select 1 from auth.users u
    where u.id = auth.uid()
      and lower(u.email) like '%@anlagen.intern'
      and u.email_confirmed_at is not null
  );
$$;

-- 2) Anlagen: ein Datensatz je Anlage, Inhalt als JSON
create sequence if not exists public.objekte_seq;
create table if not exists public.objekte (
  id          text primary key,
  data        jsonb not null default '{}'::jsonb,
  deleted     boolean not null default false,
  seq         bigint not null default nextval('public.objekte_seq'),
  updated_at  timestamptz not null default now(),
  updated_by  text
);
create index if not exists objekte_seq_idx on public.objekte (seq);
alter table public.objekte enable row level security;
-- Neuere Projekte geben Tabellen nicht mehr automatisch für die API frei
revoke all on public.objekte, public.mitglieder from anon, authenticated;
grant select on public.objekte to authenticated;

drop policy if exists "Mitglieder lesen" on public.objekte;
create policy "Mitglieder lesen" on public.objekte
  for select to authenticated using (public.is_member());
-- Schreiben nur über die beiden Funktionen unten.

-- Änderung übernehmen: oberste Felder werden ersetzt, alle anderen bleiben
create or replace function public.merge_objekt(p_id text, p_patch jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare s bigint;
begin
  if not public.is_member() then
    raise exception 'kein Zugriff' using errcode = '42501';
  end if;
  insert into objekte (id, data, updated_by)
  values (p_id, p_patch || jsonb_build_object('id', p_id), auth.jwt() ->> 'email')
  on conflict (id) do update set
    data = case when objekte.deleted then objekte.data else objekte.data || excluded.data end,
    seq = nextval('objekte_seq'),
    updated_at = now(),
    updated_by = excluded.updated_by
  returning seq into s;
  return s;
end $$;

-- Löschen: Datensatz bleibt als Markierung, damit alle Geräte es mitbekommen
create or replace function public.delete_objekt(p_id text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member() then
    raise exception 'kein Zugriff' using errcode = '42501';
  end if;
  insert into objekte (id, data, deleted, updated_by)
  values (p_id, jsonb_build_object('id', p_id), true, auth.jwt() ->> 'email')
  on conflict (id) do update set
    data = jsonb_build_object('id', p_id),
    deleted = true,
    seq = nextval('objekte_seq'),
    updated_at = now(),
    updated_by = excluded.updated_by;
end $$;

revoke execute on function public.is_member(), public.merge_objekt(text, jsonb), public.delete_objekt(text) from public, anon;
grant execute on function public.is_member(), public.merge_objekt(text, jsonb), public.delete_objekt(text) to authenticated;

-- 3) Fotos: privater Speicher, nur für Mitglieder
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fotos', 'fotos', false, 15728640, array['image/jpeg','image/png','image/webp','image/heic','image/heif','image/gif'])
on conflict (id) do nothing;

drop policy if exists "Fotos lesen" on storage.objects;
drop policy if exists "Fotos hochladen" on storage.objects;
drop policy if exists "Fotos ersetzen" on storage.objects;
drop policy if exists "Fotos löschen" on storage.objects;
create policy "Fotos lesen" on storage.objects
  for select to authenticated using (bucket_id = 'fotos' and public.is_member());
create policy "Fotos hochladen" on storage.objects
  for insert to authenticated with check (bucket_id = 'fotos' and public.is_member());
create policy "Fotos ersetzen" on storage.objects
  for update to authenticated using (bucket_id = 'fotos' and public.is_member());
create policy "Fotos löschen" on storage.objects
  for delete to authenticated using (bucket_id = 'fotos' and public.is_member());

-- 4) Mitglieder eintragen (Adressen anpassen, weitere jederzeit so hinzufügen):
-- insert into public.mitglieder (email) values
--   ('chef@firma.at'),
--   ('monteur1@firma.at');
-- Jemanden sperren:
-- delete from public.mitglieder where email = 'monteur1@firma.at';
