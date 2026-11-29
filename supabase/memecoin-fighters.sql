-- =====================================================================
-- Memecoin Fighters: apuestas con fichas virtuales y ranking global.
--
-- Pega este archivo entero en Supabase → SQL Editor → Run.
-- Se puede ejecutar varias veces sin perder datos.
--
-- Anti-trampas: el servidor calcula las probabilidades y simula la pelea
-- con su propio azar. El móvil solo envía las estadísticas de las dos
-- memecoins (que se validan) y anima el resultado que recibe. Si alguien
-- manipula las estadísticas, las probabilidades cambian igual, así que no
-- gana nada.
-- =====================================================================

create table if not exists mf_players (
  id             uuid primary key default gen_random_uuid(),
  token_hash     bytea not null unique,
  name           text not null,
  balance        bigint not null default 1000,
  wins           int not null default 0,
  losses         int not null default 0,
  streak         int not null default 0,
  best_streak    int not null default 0,
  best_balance   bigint not null default 1000,
  bets           int not null default 0,
  created_at     timestamptz not null default now(),
  last_bet_at    timestamptz,
  last_refill_at timestamptz
);
create unique index if not exists mf_players_name_key on mf_players (lower(name));
create index if not exists mf_players_balance_idx on mf_players (balance desc);

create table if not exists mf_bets (
  id         bigserial primary key,
  player_id  uuid not null references mf_players(id) on delete cascade,
  f0         jsonb not null,
  f1         jsonb not null,
  pick       smallint not null,
  stake      bigint not null,
  mult       numeric(6, 2) not null,
  winner     smallint not null,
  payout     bigint not null,
  created_at timestamptz not null default now()
);
create index if not exists mf_bets_player_idx on mf_bets (player_id, created_at desc);

-- Nadie lee ni escribe las tablas directamente: solo a través de las funciones.
alter table mf_players enable row level security;
alter table mf_bets enable row level security;

-- ---------------------------------------------------------------------
-- Motor de combate (mismas reglas que app/src/battle/engine.ts)
-- ---------------------------------------------------------------------

create or replace function mf_power(t text, special boolean) returns float8
language sql immutable as $$
  select case t
    when 'pump'     then case when special then 1.35 else 1.0 end
    when 'ballena'  then case when special then 1.30 else 1.0 end
    when 'diamante' then case when special then 1.25 else 0.9 end
    else                 case when special then 1.45 else 0.95 end
  end
$$;

create or replace function mf_beats(t text) returns text
language sql immutable as $$
  select case t when 'pump' then 'ballena' when 'ballena' then 'diamante'
                when 'diamante' then 'fantasma' else 'pump' end
$$;

/** Simula una pelea. Devuelve {winner, events} (events solo si with_events). */
create or replace function mf_sim(a jsonb, b jsonb, with_events boolean default true)
returns jsonb language plpgsql volatile as $$
declare
  t      text[]   := array[a->>'type', b->>'type'];
  atk    int[]    := array[(a->>'atk')::int, (b->>'atk')::int];
  def    int[]    := array[(a->>'def')::int, (b->>'def')::int];
  spd    int[]    := array[(a->>'spd')::int, (b->>'spd')::int];
  spc    int[]    := array[(a->>'spc')::int, (b->>'spc')::int];
  z      float8[] := array[(a->>'z')::float8, (b->>'z')::float8];
  fg     float8[] := array[(a->>'forgotten')::float8, (b->>'forgotten')::float8];
  maxhp  int[]    := array[floor(90 + (a->>'hp')::int * 1.2 + 0.5)::int, floor(90 + (b->>'hp')::int * 1.2 + 0.5)::int];
  hp     int[];
  revived boolean[] := array[false, false];
  ev     jsonb := '[]'::jsonb;
  turn int; first int; att int; foe int; me int; fo int; dmg int;
  special boolean; crit boolean; effective boolean;
  dodge float8; crit_chance float8; fury float8; base float8;
begin
  hp := maxhp;
  for turn in 1..40 loop
    first := case when random() < spd[1]::float8 / (spd[1] + spd[2]) then 0 else 1 end;
    foreach att in array array[first, 1 - first] loop
      foe := 1 - att; me := att + 1; fo := foe + 1;
      special := random() < 0.3;
      dodge := 0.25 * greatest(0, (spd[fo] - spd[me])::float8 / (spd[fo] + spd[me]));
      if random() < 0.1 + dodge then
        if with_events then
          ev := ev || jsonb_build_object('kind', 'miss', 'by', att, 'special', special);
        end if;
        continue;
      end if;
      crit_chance := 0.06 + spc[me] / 900.0;
      if t[me] = 'fantasma' then
        crit_chance := crit_chance + (1 - hp[me]::float8 / maxhp[me]) * 0.15 * (0.5 + fg[me]);
      end if;
      crit := random() < crit_chance;
      effective := mf_beats(t[me]) = t[fo];
      fury := 1 + least(greatest(z[me], 0), 3) * 0.04;
      base := 25 * mf_power(t[me], special) * (atk[me]::float8 / (atk[me] + def[fo])) * 2;
      dmg := greatest(1, floor(base * fury * (case when effective then 1.1 else 1 end)
                               * (case when crit then 1.8 else 1 end) * (0.65 + random() * 0.7) + 0.5)::int);
      hp[fo] := greatest(0, hp[fo] - dmg);
      if with_events then
        ev := ev || jsonb_build_object('kind', 'attack', 'by', att, 'special', special, 'damage', dmg,
                                       'crit', crit, 'effective', effective, 'hp', jsonb_build_array(hp[1], hp[2]));
      end if;
      if hp[fo] = 0 then
        -- Las fantasma pueden resucitar una vez.
        if t[fo] = 'fantasma' and not revived[fo] and random() < 0.12 + 0.2 * fg[fo] then
          revived[fo] := true;
          hp[fo] := floor(maxhp[fo] * 0.25 + 0.5)::int;
          if with_events then
            ev := ev || jsonb_build_object('kind', 'revive', 'by', foe, 'hp', jsonb_build_array(hp[1], hp[2]));
          end if;
          continue;
        end if;
        ev := ev || jsonb_build_object('kind', 'end', 'winner', att, 'turns', turn);
        return jsonb_build_object('winner', att, 'events', ev);
      end if;
    end loop;
  end loop;
  -- Sin K.O.: gana quien conserve más vida proporcional.
  att := case when hp[1]::float8 / maxhp[1] >= hp[2]::float8 / maxhp[2] then 0 else 1 end;
  ev := ev || jsonb_build_object('kind', 'end', 'winner', att, 'turns', 40);
  return jsonb_build_object('winner', att, 'events', ev);
end $$;

/** Probabilidad de que gane el luchador `a` (Monte Carlo). */
create or replace function mf_win_chance(a jsonb, b jsonb, n int default 400)
returns float8 language plpgsql volatile as $$
declare w int := 0;
begin
  for i in 1..n loop
    if (mf_sim(a, b, false)->>'winner')::int = 0 then w := w + 1; end if;
  end loop;
  return w::float8 / n;
end $$;

/** Multiplicador del premio (5 % de margen, entre x1.05 y x8). */
create or replace function mf_mult(p float8) returns numeric
language sql immutable as $$
  select least(8, greatest(1.05, round((0.95 / greatest(p, 0.01))::numeric, 2)))
$$;

/** Comprueba que un luchador es válido y devuelve solo los campos que usa el motor. */
create or replace function mf_clean_fighter(f jsonb) returns jsonb
language plpgsql immutable as $$
declare s int;
begin
  if f->>'type' not in ('pump', 'ballena', 'diamante', 'fantasma') then raise exception 'bad_fighter'; end if;
  if jsonb_typeof(f->'hp') <> 'number' or jsonb_typeof(f->'atk') <> 'number' or jsonb_typeof(f->'def') <> 'number'
     or jsonb_typeof(f->'spd') <> 'number' or jsonb_typeof(f->'spc') <> 'number'
     or jsonb_typeof(f->'z') <> 'number' or jsonb_typeof(f->'forgotten') <> 'number' then
    raise exception 'bad_fighter';
  end if;
  if least((f->>'hp')::numeric, (f->>'atk')::numeric, (f->>'def')::numeric, (f->>'spd')::numeric, (f->>'spc')::numeric) < 5
     or greatest((f->>'hp')::numeric, (f->>'atk')::numeric, (f->>'def')::numeric, (f->>'spd')::numeric, (f->>'spc')::numeric) > 200 then
    raise exception 'bad_fighter';
  end if;
  s := (f->>'hp')::int + (f->>'atk')::int + (f->>'def')::int + (f->>'spd')::int + (f->>'spc')::int;
  if s <> 300 then raise exception 'bad_fighter'; end if;
  if abs((f->>'z')::float8) > 4 or (f->>'forgotten')::float8 not between 0 and 1 then raise exception 'bad_fighter'; end if;
  return jsonb_build_object(
    'type', f->>'type', 'hp', (f->>'hp')::int, 'atk', (f->>'atk')::int, 'def', (f->>'def')::int,
    'spd', (f->>'spd')::int, 'spc', (f->>'spc')::int, 'z', (f->>'z')::float8, 'forgotten', (f->>'forgotten')::float8,
    'mint', left(coalesce(f->>'mint', ''), 48), 'symbol', left(coalesce(f->>'symbol', ''), 16));
end $$;

-- ---------------------------------------------------------------------
-- API pública (se llama desde el juego con la clave pública de Supabase)
-- ---------------------------------------------------------------------

create or replace function mf_profile(p mf_players) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'name', p.name, 'balance', p.balance, 'wins', p.wins, 'losses', p.losses,
    'streak', p.streak, 'best_streak', p.best_streak, 'best_balance', p.best_balance, 'bets', p.bets,
    'rank', (select count(*) + 1 from mf_players o where o.balance > p.balance and o.bets >= 5),
    'refill_at', case when p.last_refill_at is null then null else p.last_refill_at + interval '12 hours' end)
$$;

create or replace function mf_find(p_token text) returns mf_players
language plpgsql security definer set search_path = public as $$
declare p mf_players;
begin
  if p_token is null or length(p_token) < 32 then raise exception 'bad_token'; end if;
  select * into p from mf_players where token_hash = sha256(convert_to(p_token, 'UTF8')) for update;
  return p;
end $$;

/** Crea el jugador (o le cambia el nombre si ya existe). */
create or replace function mf_register(p_token text, p_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p mf_players; n text := btrim(p_name);
begin
  if n is null or n !~ '^[[:alnum:]_. -]{3,16}$' then raise exception 'bad_name'; end if;
  p := mf_find(p_token);
  if exists (select 1 from mf_players where lower(name) = lower(n) and id is distinct from p.id) then
    raise exception 'name_taken';
  end if;
  if p.id is null then
    if (select count(*) from mf_players where created_at > now() - interval '1 minute') >= 30 then
      raise exception 'busy';
    end if;
    insert into mf_players (token_hash, name) values (sha256(convert_to(p_token, 'UTF8')), n) returning * into p;
  else
    update mf_players set name = n where id = p.id returning * into p;
  end if;
  return mf_profile(p);
end $$;

create or replace function mf_me(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p mf_players;
begin
  p := mf_find(p_token);
  if p.id is null then return null; end if;
  return mf_profile(p);
end $$;

/** Apuesta y pelea. El servidor decide el resultado. */
create or replace function mf_bet(p_token text, p_f0 jsonb, p_f1 jsonb, p_pick int, p_stake bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p mf_players; a jsonb; b jsonb; chance float8; m numeric; sim jsonb; w int; won boolean; pay bigint;
begin
  p := mf_find(p_token);
  if p.id is null then raise exception 'no_player'; end if;
  if p.last_bet_at is not null and p.last_bet_at > now() - interval '5 seconds' then raise exception 'too_fast'; end if;
  if p_pick not in (0, 1) then raise exception 'bad_pick'; end if;
  if p_stake is null or p_stake < 10 or p_stake > p.balance then raise exception 'bad_stake'; end if;
  a := mf_clean_fighter(p_f0);
  b := mf_clean_fighter(p_f1);

  chance := mf_win_chance(a, b, 1000);
  if p_pick = 1 then chance := 1 - chance; end if;
  m := mf_mult(chance);

  sim := mf_sim(a, b, true);
  w := (sim->>'winner')::int;
  won := w = p_pick;
  pay := case when won then floor(p_stake * m)::bigint else 0 end;

  update mf_players set
    balance      = balance - p_stake + pay,
    wins         = wins + won::int,
    losses       = losses + (not won)::int,
    streak       = case when won then streak + 1 else 0 end,
    best_streak  = greatest(best_streak, case when won then streak + 1 else 0 end),
    best_balance = greatest(best_balance, balance - p_stake + pay),
    bets         = bets + 1,
    last_bet_at  = now()
  where id = p.id returning * into p;

  insert into mf_bets (player_id, f0, f1, pick, stake, mult, winner, payout)
  values (p.id, a, b, p_pick, p_stake, m, w, pay);

  return jsonb_build_object('events', sim->'events', 'winner', w, 'mult', m, 'chance', chance,
                            'stake', p_stake, 'payout', pay, 'profile', mf_profile(p));
end $$;

/** Si te quedas sin fichas: 500 gratis cada 12 h. */
create or replace function mf_refill(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p mf_players;
begin
  p := mf_find(p_token);
  if p.id is null then raise exception 'no_player'; end if;
  if p.balance >= 50 then raise exception 'not_broke'; end if;
  if p.last_refill_at is not null and p.last_refill_at > now() - interval '12 hours' then raise exception 'refill_wait'; end if;
  update mf_players set balance = 500, last_refill_at = now(), streak = 0 where id = p.id returning * into p;
  return mf_profile(p);
end $$;

/** Podio: los que más fichas tienen (mínimo 5 batallas) y las mejores rachas. */
create or replace function mf_leaderboard() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'top', coalesce((select jsonb_agg(x) from (
        select name, balance, wins, losses, best_streak from mf_players
        where bets >= 5 order by balance desc, best_streak desc, created_at limit 10) x), '[]'::jsonb),
    'streaks', coalesce((select jsonb_agg(x) from (
        select name, best_streak, balance from mf_players
        where best_streak > 0 order by best_streak desc, balance desc, created_at limit 10) x), '[]'::jsonb),
    'players', (select count(*) from mf_players))
$$;

-- Permisos: solo la API pública es accesible desde fuera.
revoke all on function mf_power(text, boolean), mf_beats(text), mf_sim(jsonb, jsonb, boolean),
  mf_win_chance(jsonb, jsonb, int), mf_mult(float8), mf_clean_fighter(jsonb), mf_profile(mf_players),
  mf_find(text), mf_register(text, text), mf_me(text), mf_bet(text, jsonb, jsonb, int, bigint),
  mf_refill(text), mf_leaderboard() from public;
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on function mf_power(text, boolean), mf_beats(text), mf_sim(jsonb, jsonb, boolean),
        mf_win_chance(jsonb, jsonb, int), mf_mult(float8), mf_clean_fighter(jsonb), mf_profile(mf_players), mf_find(text) from %I', r);
      execute format('revoke all on table mf_players, mf_bets from %I', r);
      execute format('grant execute on function mf_register(text, text), mf_me(text), mf_bet(text, jsonb, jsonb, int, bigint),
        mf_refill(text), mf_leaderboard() to %I', r);
    end if;
  end loop;
end $$;
