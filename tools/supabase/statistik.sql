-- Sammelstelle fuer die Statistik aller Spieler (Supabase, Postgres). ASCII-only wie die Skripte unter tools/.
--
-- Einmal im Supabase-Dashboard ausfuehren: SQL Editor -> New query -> alles einfuegen -> Run.
-- Das Skript ist wiederholbar: Tabellen, Regeln und die Funktion werden bei Bedarf ersetzt, bereits gesammelte Naechte bleiben.
-- Es gilt auch als Aktualisierung: Wer es schon einmal ausgefuehrt hat, fuehrt es nach einem Update des Spiels noch einmal aus,
-- wenn sich diese Datei geaendert hat. Version 0.25.0 brachte die Spalten `night_id` und `grade` und den Teil `byNight` / `byNightGrade`
-- in `stats_overview`; die Datenbank muss darauf stehen, BEVOR das Spiel mit 0.25.0 veroeffentlicht wird (das Spiel sendet die neuen Felder).
-- Das alte Spiel (ohne die Felder) arbeitet mit der neuen Datenbank weiter, die Reihenfolge ist also: erst Datenbank, dann Spiel.
-- Version 0.26.0 erweitert nur `stats_overview` (`byClassNight`, `byClassNightGrade`, `highestGrade`); die Tabelle bleibt. Ein Spiel
-- mit 0.26.0 gegen eine Datenbank von 0.25.0 laeuft, nur fehlen den Reitern der Klassen die Nachtarten und dem Reiter "Hoechster Grad" die Zeilen.
-- Version 0.38.0 loest den Experten-Modus auf: Er ist die Nacht `dhargass` geworden (die gewoehnliche Nacht, in der die Auren von Boss
-- zu Boss weitergegeben werden), und das Spiel sendet kein `expert` mehr, sondern `night_id = 'dhargass'`. Fuer dieses Skript heisst das:
-- Experten-Naechte der gewoehnlichen Nacht (aus 0.37.0, Spalte `expert`) werden zu Naechten der Dhargass-Nacht umgeschrieben; Experten-Naechte
-- der uebrigen Nachtarten gibt es nicht mehr, sie bleiben in der Tabelle, werden aber nirgends mehr gezaehlt; und `stats_overview` liefert
-- wieder nur eine Haelfte (die Funktion `stats_counters` aus 0.37.0 entfaellt). Hier ist die Reihenfolge egal: Das Spiel mit 0.38.0 laeuft
-- gegen die Datenbank von 0.37.0 und von 0.36.0 und zeigt nur die Zaehler der obersten Ebene; erst nach diesem Skript zaehlen auch die
-- alten Experten-Naechte der gewoehnlichen Nacht als Dhargass-Nacht mit. Die Nachtart `regenlicht` gibt es nicht mehr; ihre Naechte bleiben stehen
-- und werden vom Spiel nur nicht mehr angezeigt.
-- Die letzte Zeile gibt den Schluessel fuer den Link der globalen Seite aus (siehe README, Abschnitt "Sammelstelle").
--
-- Was das Spiel schreiben darf: nur neue Zeilen in `runs` (RLS: INSERT fuer `anon`, sonst nichts).
-- Was die globale Seite lesen darf: nur die Zaehler aus `stats_overview(token)`, nie einzelne Zeilen. Die Funktion verlangt den
-- Schluessel aus dem Link; ohne ihn (oder mit einem falschen) gibt sie nichts heraus.

-- ---------------------------------------------------------------------------------------------------------------------
-- Die Naechte. Es gibt keinen Namen, keine Kennung des Geraets und keine IP-Adresse; `id` ist eine Zufallszahl je Nacht,
-- damit eine doppelt gesendete Nacht nur einmal zaehlt. Der Zeitpunkt kommt vom Server, nicht vom Spiel.
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.runs (
  id uuid primary key,
  created_at timestamptz not null default now(),
  game_version text not null check (game_version ~ '^[0-9][0-9a-z.+-]{0,19}$'),
  class_id text not null check (class_id ~ '^[a-z0-9-]{1,40}$'),
  outcome text not null check (outcome in ('won', 'fallen', 'aborted')),
  seconds integer not null check (seconds between 0 and 86400),
  level integer not null check (level between 1 and 999),
  -- Staerkung -> Rang am Ende, Segen als Liste, Fertigkeit -> Rang am Ende (wie RunRecord in src/core/statistik.ts).
  upgrades jsonb not null default '{}' check (jsonb_typeof(upgrades) = 'object' and octet_length(upgrades::text) <= 2000),
  segen jsonb not null default '[]' check (jsonb_typeof(segen) = 'array' and octet_length(segen::text) <= 2000),
  skills jsonb not null default '{}' check (jsonb_typeof(skills) = 'object' and octet_length(skills::text) <= 2000),
  -- Nachtart (NightId aus src/game/nights.ts) und gewaehlter Grad; seit 0.25.0. Leer (null) bei Naechten, die sie nicht melden.
  night_id text check (night_id ~ '^[a-z0-9-]{1,40}$'),
  grade integer check (grade between 0 and 99),
  -- Experten-Nacht (0.37.0); seit 0.38.0 schreibt das Spiel sie nicht mehr (siehe oben), und `stats_overview` zaehlt nur Naechte mit `false`.
  expert boolean not null default false
);

-- Fuer Datenbanken, die vor 0.25.0 eingerichtet wurden: die zwei Spalten nachruesten. Wo sie schon da sind, tut das nichts.
-- Die Spalten duerfen leer sein: Alte Naechte kennen sie nicht, und ein noch nicht aktualisiertes Spiel sendet sie nicht.
alter table public.runs add column if not exists night_id text check (night_id ~ '^[a-z0-9-]{1,40}$');
alter table public.runs add column if not exists grade integer check (grade between 0 and 99);
-- `expert` gibt es seit 0.37.0; wer die Datenbank noch nicht damit eingerichtet hat, bekommt die Spalte hier (alle Naechte davor: `false`).
alter table public.runs add column if not exists expert boolean not null default false;

-- Naechte aus Fassungen vor 0.21.0 waren gewoehnliche Naechte im Grad 0 (Nachtarten und Grade gab es noch nicht): nachtragen.
-- Naechte aus 0.21 bis 0.24 bleiben leer, denn dort ist nicht mehr zu erraten, welche Nachtart gewaehlt war. Wiederholbar.
-- Die Fassung wird mit `case` gelesen, weil Postgres bei `and` nicht zusichert, dass die Pruefung vor dem Umwandeln laeuft.
update public.runs
set night_id = 'gewoehnlich', grade = 0
where night_id is null
  and case
        when game_version ~ '^[0-9]{1,4}[.][0-9]{1,4}[.][0-9]{1,4}'
        then (split_part(game_version, '.', 1)::int, split_part(game_version, '.', 2)::int) < (0, 21)
        else false
      end;

-- Seit 0.38.0: Die Experten-Naechte der gewoehnlichen Nacht sind Naechte der Dhargass-Nacht (gleiche Regeln, der Grad zaehlte schon fuer sich).
-- Wiederholbar: Danach gibt es keine solche Zeile mehr. Experten-Naechte anderer Nachtarten bleiben unveraendert liegen (`expert = true`) und
-- zaehlen nirgends mit.
update public.runs
set night_id = 'dhargass', expert = false
where expert and night_id = 'gewoehnlich';

alter table public.runs enable row level security;

-- Zugriff: das Spiel (Rolle `anon`) darf eintragen und sonst nichts. Ohne Regel fuer SELECT sieht niemand einzelne Zeilen.
revoke all on public.runs from anon, authenticated;
grant insert on public.runs to anon;

drop policy if exists "Das Spiel darf Naechte eintragen" on public.runs;
create policy "Das Spiel darf Naechte eintragen" on public.runs
  for insert to anon
  with check (true);

-- ---------------------------------------------------------------------------------------------------------------------
-- Der Schluessel fuer die globale Seite: wird einmal zufaellig erzeugt und steht nur hier. Wer ihn aendern will:
--   update public.stats_config set value = 'neuer-schluessel' where key = 'token';
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.stats_config (
  key text primary key,
  value text not null
);

alter table public.stats_config enable row level security;
revoke all on public.stats_config from anon, authenticated;

insert into public.stats_config (key, value)
values ('token', replace(gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------------------------------------------------
-- Die Zaehler fuer die globale Seite: dieselbe Form wie `Auswertung` in src/core/auswertung.ts
--   { total: Tally, byClass: { <Klasse>: Tally }, byNight: { <Nachtart>: Tally }, byNightGrade: { <Nachtart>: { <Grad>: Tally } },
--     byClassNight: { <Klasse>: { <Nachtart>: Tally } }, byClassNightGrade: { <Klasse>: { <Nachtart>: { <Grad>: Tally } } },
--     highestGrade: { <Nachtart>: { grade, classId, at } } }
-- Eine Nacht zaehlt insgesamt, bei ihrer Klasse und, wenn sie ihre Nachtart kennt, bei der Nachtart, bei der Nachtart im Grad und
-- dieselben beiden noch einmal bei ihrer Klasse. `highestGrade` nennt je Nachtart den hoechsten Grad, in dem eine Nacht gewonnen
-- wurde, mit der Klasse, die ihn zuerst geschafft hat (frueheste Nacht, die der Server eingetragen hat), und deren Zeitpunkt
-- in Millisekunden seit 1970.
-- Naechte aus Entwicklungsfassungen (Fassung mit Endung "-dev") zaehlen nicht mit. Wer die Form der Zaehler aendert, aendert
-- beides: diese Funktion und `tallyRun` / `evaluate` in src/core/auswertung.ts.
-- ---------------------------------------------------------------------------------------------------------------------
-- Die Funktion `stats_counters(boolean)` aus 0.37.0 (zwei Haelften) entfaellt; auf einer frischen Datenbank tut das nichts.
drop function if exists public.stats_counters(boolean);

create or replace function public.stats_overview(token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  result jsonb;
begin
  if token is null or token <> (select value from public.stats_config where key = 'token') then
    raise exception 'Falscher Schluessel' using errcode = '42501';
  end if;

  with live as (
    select * from public.runs where game_version !~ '-dev$' and not expert
  ),
  -- Jede Nacht zaehlt in mehreren Gruppen ("scope"): fuer alle ('*'), fuer ihre Klasse ('c:<Klasse>'), und wenn sie die Nachtart
  -- kennt, fuer die Nachtart ('n:<Nachtart>'), fuer die Nachtart im Grad ('g:<Nachtart>:<Grad>') und fuer ihre Klasse in beiden
  -- ('cn:<Klasse>:<Nachtart>' und 'cg:<Klasse>:<Nachtart>:<Grad>'). Die Kennungen enthalten keinen Doppelpunkt (siehe die
  -- Pruefregeln der Tabelle), das Trennzeichen ist also eindeutig.
  scoped as (
    select 'c:' || class_id as scope, r.* from live r
    union all
    select '*' as scope, r.* from live r
    union all
    select 'n:' || night_id as scope, r.* from live r where night_id is not null
    union all
    select 'g:' || night_id || ':' || grade as scope, r.* from live r where night_id is not null and grade is not null
    union all
    select 'cn:' || class_id || ':' || night_id as scope, r.* from live r where night_id is not null
    union all
    select 'cg:' || class_id || ':' || night_id || ':' || grade as scope, r.* from live r where night_id is not null and grade is not null
  ),
  base as (
    select scope,
           count(*) as nights,
           count(*) filter (where outcome = 'won') as wins,
           count(*) filter (where outcome = 'fallen') as falls,
           count(*) filter (where outcome = 'aborted') as aborts,
           coalesce(sum(seconds), 0) as seconds
    from scoped
    group by scope
  ),
  levels as (
    select scope, jsonb_object_agg(level::text, n) as j
    from (select scope, level, count(*) as n from scoped group by scope, level) t
    group by scope
  ),
  upgrades as (
    select scope, jsonb_object_agg(id, n) as j
    from (
      select s.scope, e.key as id,
             sum(case when e.value ~ '^[0-9]{1,2}$' then e.value::int else 0 end) as n
      from scoped s, jsonb_each_text(s.upgrades) e
      group by s.scope, e.key
    ) t
    group by scope
  ),
  segen as (
    select scope, jsonb_object_agg(id, n) as j
    from (
      select s.scope, e.value as id, count(*) as n
      from scoped s, jsonb_array_elements_text(s.segen) e(value)
      group by s.scope, e.value
    ) t
    group by scope
  ),
  skills as (
    select scope, jsonb_object_agg(id, ranks) as j
    from (
      select scope, id, jsonb_object_agg(rank, n) as ranks
      from (
        select s.scope, e.key as id, e.value as rank, count(*) as n
        from scoped s, jsonb_each_text(s.skills) e
        where e.value ~ '^[0-9]{1,2}$' and e.value::int > 0
        group by s.scope, e.key, e.value
      ) t1
      group by scope, id
    ) t2
    group by scope
  ),
  -- Je Nachtart der hoechste Grad, in dem eine Nacht gewonnen wurde; bei mehreren die fruehste (siehe `highestGrade` oben).
  highest as (
    select distinct on (night_id) night_id, grade, class_id, created_at
    from live
    where outcome = 'won' and night_id is not null and grade is not null
    order by night_id, grade desc, created_at asc
  ),
  tallies as (
    select b.scope,
           jsonb_build_object(
             'nights', b.nights, 'wins', b.wins, 'falls', b.falls, 'aborts', b.aborts, 'seconds', b.seconds,
             'levels', coalesce(l.j, '{}'::jsonb),
             'upgrades', coalesce(u.j, '{}'::jsonb),
             'segen', coalesce(g.j, '{}'::jsonb),
             'skills', coalesce(k.j, '{}'::jsonb)
           ) as tally
    from base b
    left join levels l using (scope)
    left join upgrades u using (scope)
    left join segen g using (scope)
    left join skills k using (scope)
  )
  select jsonb_build_object(
           'total', coalesce((select tally from tallies where scope = '*'),
                             '{"nights":0,"wins":0,"falls":0,"aborts":0,"seconds":0,"levels":{},"upgrades":{},"segen":{},"skills":{}}'::jsonb),
           'byClass', coalesce((select jsonb_object_agg(substr(scope, 3), tally) from tallies where scope like 'c:%'), '{}'::jsonb),
           'byNight', coalesce((select jsonb_object_agg(substr(scope, 3), tally) from tallies where scope like 'n:%'), '{}'::jsonb),
           'byNightGrade', coalesce((
             select jsonb_object_agg(night, grades)
             from (
               select split_part(scope, ':', 2) as night,
                      jsonb_object_agg(split_part(scope, ':', 3), tally) as grades
               from tallies
               where scope like 'g:%'
               group by split_part(scope, ':', 2)
             ) t
           ), '{}'::jsonb),
           'byClassNight', coalesce((
             select jsonb_object_agg(class_id, nights)
             from (
               select split_part(scope, ':', 2) as class_id,
                      jsonb_object_agg(split_part(scope, ':', 3), tally) as nights
               from tallies
               where scope like 'cn:%'
               group by split_part(scope, ':', 2)
             ) t
           ), '{}'::jsonb),
           'byClassNightGrade', coalesce((
             select jsonb_object_agg(class_id, nights)
             from (
               select class_id, jsonb_object_agg(night, grades) as nights
               from (
                 select split_part(scope, ':', 2) as class_id,
                        split_part(scope, ':', 3) as night,
                        jsonb_object_agg(split_part(scope, ':', 4), tally) as grades
                 from tallies
                 where scope like 'cg:%'
                 group by split_part(scope, ':', 2), split_part(scope, ':', 3)
               ) per_night
               group by class_id
             ) t
           ), '{}'::jsonb),
           'highestGrade', coalesce((
             select jsonb_object_agg(
                      night_id,
                      jsonb_build_object('grade', grade, 'classId', class_id, 'at', (extract(epoch from created_at) * 1000)::bigint)
                    )
             from highest
           ), '{}'::jsonb)
         )
  into result;

  return result;
end;
$$;

revoke all on function public.stats_overview(text) from public;
grant execute on function public.stats_overview(text) to anon;

-- Die Schnittstelle (PostgREST) liest den Aufbau der Tabellen beim Start und nach Aenderungen neu; das hier stoesst es sicherheitshalber an,
-- damit die neuen Spalten sofort bekannt sind.
notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------------------------------------------------------
-- Das Ergebnis dieses Laufs: der Teil des Links hinter dem "#" (an die Adresse der globalen Seite haengen).
-- ---------------------------------------------------------------------------------------------------------------------
select 'statistik-global.html#' || value as link_ende from public.stats_config where key = 'token';
