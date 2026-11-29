# Ranking global de Memecoin Fighters (Supabase)

Sin esto, el juego funciona igual, pero las fichas se guardan solo en cada
móvil y el podio muestra tus propias marcas. Con esto, todos comparten el mismo
podio y **el servidor decide cada pelea apostada**, así que nadie puede hacer
trampa.

Todo es gratis (plan Free de Supabase) y se puede hacer desde el navegador del
móvil.

## 1. Crear el proyecto

1. Entra en <https://supabase.com> y crea una cuenta (puedes usar GitHub).
2. **New project**. Pon cualquier nombre (p. ej. `memecoin-fighters`), una
   contraseña para la base de datos (guárdala, no hace falta compartirla) y la
   región más cercana. Espera a que termine de crearse (1–2 minutos).

## 2. Crear las tablas y funciones

1. Menú de la izquierda → **SQL Editor** → **New query**.
2. Abre [`memecoin-fighters.sql`](./memecoin-fighters.sql), pulsa **Raw**,
   copia todo y pégalo en el editor.
3. Pulsa **Run**. Debe decir `Success. No rows returned`.

## 3. Conectar la web

1. En Supabase: **Project Settings** → **API Keys** (o **API**). Copia:
   - la **Project URL** (`https://xxxx.supabase.co`, también en
     **Project Settings → Data API**),
   - la clave **publishable** (`sb_publishable_…`) o, en proyectos antiguos, la
     **anon public**. Es una clave pública pensada para ir en la web: las
     tablas están cerradas y solo se puede usar a través de las funciones.
     **No copies nunca la `secret` / `service_role`.**
2. En GitHub: repositorio → **Settings** → **Secrets and variables** →
   **Actions** → pestaña **Variables** → **New repository variable**:
   - `SUPABASE_URL` = la Project URL
   - `SUPABASE_ANON_KEY` = la clave publishable / anon
3. Vuelve a publicar la web: **Actions** → **Devnet** → **Run workflow**
   (rama `main`).

Al terminar, el juego mostrará "El servidor decide cada pelea apostada" en la
pantalla de apuesta y el podio será el mismo para todos.

## Reglas

- Cada jugador empieza con **1.000 fichas** virtuales (sin valor real).
- Antes de cada pelea eliges ganador y cantidad (mínimo 10). El premio depende
  de la probabilidad: apostar por la que tiene menos opciones paga más
  (entre x1,05 y x8; la casa se queda un 5 %).
- Rangos: 🥉 Bronce, 🥈 Plata (2.000), 🥇 Oro (5.000), 💎 Diamante (15.000),
  👑 Leyenda (50.000).
- Podio de fichas (mínimo 5 apuestas) y podio de mejores rachas.
- Si te quedas sin fichas (menos de 50), puedes recargar 500 cada 12 horas.
