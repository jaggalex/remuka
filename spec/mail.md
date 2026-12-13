# Почта: транзакционные письма, сброс пароля и подтверждение адреса

ТЗ к **ADR-246**. Статус: предложено, 2026-11-20. Документ написан для исполнителя (человека
или агента), который будет реализовывать модуль. Прежде чем менять код, прочитайте
`AGENTS.md`, ADR-178 (RLS), ADR-094/095 (outbox и вебхуки), ADR-179 (ссылки приглашений) и
`spec/IAM-v1.md` §6.

## 0. Зачем и что в объёме

Сейчас remo не отправляет писем. Из-за этого:

- забытый пароль означает потерянный аккаунт;
- адрес при регистрации не проверяется;
- ссылку-приглашение владелец копирует и пересылает вручную (`iam-api-invitations.mjs`,
  комментарий «No mail service yet»).

**В объёме:**

1. Почтовый модуль: очередь писем, драйверы `disabled`, `console`, `smtp`, `resend`, шаблоны
   RU/EN, дренаж с повторами.
2. Сброс пароля по ссылке из письма.
3. Подтверждение адреса при регистрации и повторная отправка.
4. Приглашения письмом (ссылку по-прежнему можно скопировать).
5. Уведомление «пароль изменён» после смены и после сброса.
6. Интерфейс для пунктов 2–5, документация, тесты.

**Вне объёма** (отдельные ADR): вход по коду из письма, смена адреса, уведомление о входе с
нового устройства, OAuth (Яндекс ID, VK ID, Google, GitHub), TOTP и passkeys, маркетинговые
рассылки, входящая почта, письма модуля поддержки и биллинга. Модуль должен позволять
добавить их новым шаблоном и новым вызовом `enqueueMail`, без второго механизма.

## 1. Правила, которые нельзя нарушить

1. **Один механизм.** Любое письмо — строка в `mail_outbox`. Ни один маршрут не вызывает
   драйвер напрямую.
2. **Ни одной рабочей ссылки в открытом виде в базе.** Токены хранятся только как SHA-256.
   Параметры письма, содержащие ссылку, запечатаны KEK и стираются после отправки.
3. **Не раскрываем, есть ли аккаунт.** «Забыли пароль» отвечает одинаково для известного и
   неизвестного адреса.
4. **Без почты ничего не ломается.** Если драйвер `disabled`, функции, которым нужна почта,
   выключены и честно об этом говорят. Подтверждение адреса не требуется.
5. **Никакого трекинга.** Ни пикселей открытия, ни переписывания ссылок. У Resend
   отслеживание открытий и кликов на домене выключено.
6. **Адреса и токены не попадают в логи.** В логах только id письма, шаблон и код ошибки.

## 2. Устройство

### 2.1 Файлы

Модуль лежит в `apps/sync`, плоско, как остальной сервис; операторские скрипты — в
корневом `scripts/`, как все прочие.

| Файл | Что внутри |
|---|---|
| `mail.mjs` | конфигурация из env, `enqueueMail(store, {...})`, выбор драйвера, `mailCapabilities()` |
| `mail-drivers.mjs` | драйверы `disabled`, `console`, `smtp`, `resend`, класс `MailError` |
| `mail-templates.mjs` | шаблоны: `render(template, locale, params) → { subject, text, html }` |
| `mail-drain.mjs` | `createMailDrain({ store, driver, log, metrics })` по образцу `sync-events.mjs` |
| `auth-tokens.mjs` | создание и проверка токенов сброса и подтверждения |
| `iam-api-recovery.mjs` | маршруты сброса пароля и подтверждения адреса (§5) |
| `pg/mail.mjs` | методы хранилища для `mail_outbox` и `auth_tokens` |
| `backoff.mjs` | общая функция `backoffMs(attempts, schedule)`; `webhookBackoffMs` переходит на неё |
| `scripts/mail-test.mjs` | `pnpm mail:test --to <адрес>` — тестовое письмо через настроенный драйвер; регистрируется в корневом `package.json` как `mail:test` / `mail:dead`, как остальные операторские скрипты |
| `scripts/mail-dead.mjs` | `pnpm mail:dead [--retry <id>]` — список и повтор «мёртвых» писем |

Тесты лежат рядом: `*.test.mjs` — юнит, `*.db.test.mjs` — с тестовой базой.

`mail:dead --retry` возвращает письмо в очередь только тогда, когда ссылка ещё цела (строка
из старой версии) или шаблон ссылки не требует (`password_changed`). Обычная смерть стирает
`sealed_*`, и воскрешать удалённый секрет нельзя.

### 2.2 Драйверы

Контракт у всех драйверов один:

```js
/**
 * @param {{ id: string, template: string, link: string | null,
 *           to: string, from: string, replyTo?: string,
 *           subject: string, text: string, html: string }} message
 * @returns {Promise<{ providerId: string | null }>}
 * @throws {MailError} code, retryable: boolean
 */
async function send(message) {}
```

`MailError` несёт `code` (строка) и `retryable`. Дренаж решает только по `retryable`.

**`disabled`.** Это значение по умолчанию при `NODE_ENV=production`. `enqueueMail` ничего не
пишет и возвращает `{ queued: false }`. Вызывающий код это учитывает (§5).

**`console`.** Это значение по умолчанию вне production, если задан `REMO_KEK`.
- Печатает в stdout строку `[mail] <template> <id> → <ссылка>`, чтобы разработчик мог по ней
  кликнуть. Ссылка приходит в поле `link`, а не угадывается по тексту письма. Адрес
  получателя не печатает.
- Если задан `REMO_MAIL_CONSOLE_FILE`, дописывает туда письмо целиком одной JSON-строкой.
  Так e2e-тесты читают письма. Второго тестового механизма не делаем.
- При `NODE_ENV=production` сервис с этим драйвером не стартует: так случайно не уйдут
  ссылки в логи продакшена.

**`smtp`.**
- Через `nodemailer`. Это новая зависимость `apps/sync`, причина записана в ADR-246.
- Настраивается одной переменной `REMO_SMTP_URL`: `smtps://user:pass@host:465` или
  `smtp://user:pass@host:587`. Для 587 STARTTLS обязателен (`requireTLS: true`).
- Принимаются только эти два порта и никакие query-параметры: иначе одна опечатка в env
  снимает TLS или отправляет пароль открытым текстом. Кривой URL не попадает в лог вместе
  с паролем.
- `Message-ID` = `<{id}@{домен из REMO_MAIL_FROM}>`.
- Ответы SMTP 4xx и сетевые ошибки — `retryable: true`. Ответы 5xx — `retryable: false`.
- Этот же драйвер обслуживает российский регион: SMTP есть и у Unisender Go, и у Yandex Cloud
  Postbox. Отдельный драйвер под них в этом ТЗ не нужен.

**`resend`.**
- Один вызов `POST https://api.resend.com/emails` через `safeFetch` из `outbound.mjs`. SDK
  не ставим.
- Заголовки: `Authorization: Bearer ${REMO_RESEND_API_KEY}`, `Idempotency-Key: mail/{id}`.
- Тело: `{ from, to: [to], subject, text, html, reply_to? }`.
- Как трактуем ответ:

| Ответ | Результат |
|---|---|
| 2xx | успех, `providerId = body.id` |
| 409 (`concurrent_idempotent_requests`, `invalid_idempotent_request`) | `retryable: true` |
| 429, 5xx, сеть, таймаут (15 с) | `retryable: true` |
| 400, 422 (`validation_error` и т. п.) | `retryable: false` |
| 401, 403 (`invalid_api_key`, `restricted_api_key`) | `retryable: false`, плюс громкая ошибка в лог: это поломка конфигурации, а не одно письмо |

- Регион отправки выбирается при добавлении домена в Resend (`eu-west-1`), а не в API.

### 2.3 Конфигурация

| Переменная | Значение | По умолчанию |
|---|---|---|
| `REMO_MAIL_DRIVER` | `disabled`, `console`, `smtp`, `resend` | `disabled` в production; вне production — `console`, если задан `REMO_KEK`, иначе `disabled` |
| `REMO_MAIL_FROM` | `Ремука <no-reply@mail.example.com>` | обязательна для `smtp` и `resend` |
| `REMO_MAIL_REPLY_TO` | адрес для ответов | нет |
| `REMO_MAIL_PRODUCT_NAME` | устаревший синоним `REMO_PRODUCT_NAME`; без него — бренд по языку письма | `Ремука` / `Remuka` |
| `REMO_APP_ORIGIN` | база для ссылок в письмах; вне development обязательна | `http://localhost:5173` |
| `REMO_RESEND_API_KEY` | ключ Resend с правом только на отправку | обязательна для `resend` |
| `REMO_SMTP_URL` | см. §2.2 | обязательна для `smtp` |
| `REMO_MAIL_CONSOLE_FILE` | путь для драйвера `console` | нет |
| `REMO_MAIL_BATCH` | писем за проход дренажа, от 1 до 100 | 10 |
| `REMO_REQUIRE_VERIFIED_EMAIL_FOR_INVITES` | `0` отключает требование §5.3 | `1` |

Ссылки строятся только из `REMO_APP_ORIGIN` (см. §8); `REMO_REQUIRE_VERIFIED_EMAIL_FOR_INVITES`
выключается значением `0` (разбор как `!== "0"`, как принято в репозитории), любое другое
значение включает требование.

**Проверки при старте.** Сервис не стартует, если:
- драйвер `smtp` или `resend` без своих обязательных переменных;
- `REMO_MAIL_FROM` не разбирается как адрес (обязателен только для `smtp` и `resend`);
- `REMO_SMTP_URL` не `smtp(s)://` на порту 465 или 587 либо несёт query-параметры;
- `REMO_APP_ORIGIN` не абсолютный URL, кончается на `/` или не `https` в production;
- драйвер не `disabled`, а `REMO_KEK` не задан (без него нечем запечатать параметры);
- `console` при `NODE_ENV=production`.

С дисковым хранилищем (без Postgres) почта всегда `disabled`.

Ключ и SMTP-пароль живут только в env, в базу не попадают (правило 7 `AGENTS.md`).

## 3. Данные (schema 21)

`SCHEMA_VERSION` становится 21, изменения идут в `schema.sql` в стиле файла (`if not exists`,
защищённые `alter`).

```sql
alter table users add column if not exists email_verified_at timestamptz;

create table if not exists auth_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  purpose text not null check (purpose in ('password_reset', 'email_verify')),
  token_hash bytea not null unique,
  -- the address the token proves; a later change of address voids it
  email text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists auth_tokens_user_idx on auth_tokens (user_id, purpose)
  where used_at is null;

create table if not exists mail_outbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references users (id) on delete cascade,
  to_email text not null,
  template text not null
    check (template in ('verify_email', 'password_reset', 'password_changed', 'invitation')),
  locale text not null check (locale in ('ru', 'en')),
  -- params that are safe in clear text (a name, an org title)
  params jsonb not null default '{}'::jsonb,
  -- params that hold a secret link, sealed with the KEK envelope; cleared once sent or dead
  sealed_ciphertext bytea,
  sealed_nonce bytea,
  sealed_dek_wrapped bytea,
  sealed_dek_nonce bytea,
  sealed_kek_id text,
  -- after this moment the link in the mail is useless: the row dies instead of sending
  valid_until timestamptz,
  created_at timestamptz not null default now(),
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  sent_at timestamptz,
  dead_at timestamptz,
  last_error text,
  provider_id text
);
create index if not exists mail_outbox_pending_idx
  on mail_outbox (created_at) where sent_at is null and dead_at is null;
```

**Почему отдельная таблица, а не `event_outbox`.** `event_outbox` привязана к комнате
(`board_id not null`), защищена RLS по организации и по правилу не содержит персональных
данных (`spec/webhooks.md`). Письмо — это глобальная сущность аккаунта с адресом и секретом.
Семантика «забрать, отправить, записать исход» та же, код дренажа повторяет
`sync-events.mjs`.

**RLS.** `mail_outbox` и `auth_tokens` — глобальные таблицы аутентификации, как `users` и
`sessions`. В tenant-RLS не входят. Добавьте их в список «Global identity» в ADR-178 (через
ADR-246, старый текст не переписывать) и в исключения `pnpm db:rls --check`, если инвентарь
их требует.

**Захват пачки.** Функция `remo_claim_mail_batch(batch integer)` устроена как
`remo_claim_event_batch`: `for update skip locked`, аренда `next_attempt_at = now() + 5 min`,
выдача `grant execute` для `remo_app`.

**Запечатывание.** Используйте `encryptSecret` / `decryptSecret` из `secrets.mjs` с
`scope: "user"`, `scopeId: user_id ?? "none"`, `provider: "mail"`, `id: <id письма>`. Id
письма генерируется в коде до вставки, чтобы AAD был известен.

`decryptSecret` из `secrets.mjs` читает `scope`, `scope_id`, `provider`, `id`,
`ciphertext`, `nonce`, `dek_wrapped`, `dek_nonce`, `kek_id`, а в `mail_outbox` этих полей
нет. Поэтому `pg/mail.mjs` собирает объект строки явно: `scope: "user"`,
`scope_id: user_id ?? "none"`, `provider: "mail"`, `id` — id письма. Это единственное место
сборки; второй способ вскрытия запрещён.

**Хранение.**
- При `sent_at` или `dead_at` колонки `sealed_*` обнуляются в той же транзакции.
- Строки старше 30 дней удаляются. Это делает дренаж раз в час (`delete ... limit 1000`).
- Использованные или просроченные `auth_tokens` старше 7 дней удаляются тем же проходом:
  условие `used_at is not null or expires_at < now()` не даёт удалить живой токен при
  смене TTL.

`check` на `mail_outbox.template` расширяется в схеме 23 вместе с биллинговыми шаблонами
(`spec/billing.md` §7), а в схеме 32 — с `legal_update` (ADR-256 §5); это единственная правка
ограничения, отдельного списка шаблонов не появляется.

## 4. Дренаж

`createMailDrain` повторяет `createEventDrain`: интервал 2 с, пачка `REMO_MAIL_BATCH`, защита от
параллельного прохода. Запускается в `server.mjs` рядом с дренажом событий, только при
Postgres и драйвере не `disabled`.

Для каждой строки:

1. Если `valid_until < now()`, строка умирает с `last_error = 'EXPIRED'`, не отправляясь.
2. Распечатать `sealed_*`, собрать параметры, `render(template, locale, params)`.
3. `driver.send(...)`.
4. Успех: `sent_at = now()`, `provider_id`, обнулить `sealed_*`, `last_error = null`.
5. `retryable: true`: `attempts + 1`, `next_attempt_at = now() + backoffMs(attempts, MAIL_SCHEDULE)`.
   После `MAIL_MAX_ATTEMPTS` попыток строка умирает.
6. `retryable: false`: строка умирает сразу.

```js
export const MAIL_SCHEDULE = [5_000, 15_000, 60_000, 300_000, 900_000, 1_800_000];
export const MAIL_MAX_ATTEMPTS = 6;
```

Почта короче вебхуков, потому что письма ждёт человек, а ссылка сброса живёт 60 минут.
Функция `backoffMs` общая с вебхуками (`backoff.mjs`). Расписания разные, механизм один.

**Метрики** через `metrics.mjs`:
- `remo_mail_sent_total{template}`;
- `remo_mail_failed_total{template,code}` — каждая неудачная попытка;
- `remo_mail_dead_total{template,code}`;
- `remo_mail_queue_depth` — gauge ожидающих писем, читается при рендере `/metrics`.

**Лог:** `[mail] sent password_reset 0f3c…` и `[mail] retry 2/6 invitation 0f3c… SMTP_421`.
Адресов в логе нет.

## 5. Сценарии и API

Новые маршруты живут в `iam-api-recovery.mjs` и подключаются туда же, где `handleAuthRoutes`.
Мутации проходят обычную проверку CSRF/Origin. Исключения — маршруты без сессии
(`forgot`, `reset`, `verify`): для них нужна только проверка `Origin`, как для `/auth/login`.

### 5.0 Что умеет сервер

`GET /auth/capabilities` → `{ mail: boolean, passwordReset: boolean, emailVerification: boolean }`.
Без сессии. Клиент по ответу решает, показывать ли «Забыли пароль?». Все три флага равны
`mail !== disabled`, но названы раздельно, чтобы позже их можно было развести.

`GET /auth/me` → в `user` добавляется `emailVerified: boolean`. `emailVerified` входит в
общую форму пользователя (`sessionFromRequest`), поэтому появляется и в ответе регистрации:
это осознанное изменение формы ответа, а не только `/auth/me`.

### 5.1 Забыли пароль

`POST /auth/password/forgot` `{ email }` → всегда `202 { ok: true }`.

Ограничения (`reserveAttempt`):
- `forgot-ip:<ip>` — 10 в час;
- `forgot-email:<email>` — 3 в час.

При превышении ответ всё равно `202` (иначе по 429 можно узнать, что адрес существует), но
письмо не создаётся.

Если адрес принадлежит активному пользователю и почта включена, в одной транзакции:
1. Помечаются использованными все неиспользованные `password_reset` этого пользователя.
2. Создаётся токен: `newToken()` (32 байта), в базу идёт `hashToken`, `expires_at = now() + 60 min`.
3. `enqueueMail` с шаблоном `password_reset`, в запечатанных параметрах ссылка
   `${REMO_APP_ORIGIN}/?reset=<token>`, `valid_until = expires_at`.
4. Пишется аудит `auth.password_reset_requested` (subject — id пользователя, не адрес).

Время ответа не должно зависеть от того, существует ли аккаунт. Работа выполняется
синхронно в обоих случаях: для неизвестного адреса считается фиктивный хеш токена, чтобы
стоимость была сравнима. Никаких отложенных задач: тест сравнивает медианы 30 запросов. При
выключенной почте (§2.2) токен не создаётся вовсе, иначе остаётся сирота, на которую никто
не может перейти.

Если почта выключена, ответ `202`, ничего не происходит. Клиент эту форму всё равно не
покажет (§5.0).

### 5.2 Новый пароль по ссылке

`POST /auth/password/reset` `{ token, newPassword }`.

Ограничение: `reset-ip:<ip>` — 20 попыток за 15 минут.

Ответы:
- `400 TOKEN_INVALID` — токена нет или он уже использован;
- `400 TOKEN_EXPIRED` — токен просрочен;
- `422` — слабый пароль, коды из `passwordProblem`.

Успех, одна транзакция:
1. Обновить `password_hash` (`hashQueue.withSlot(() => hashPassword(...))`) — тот же
   `hashQueue.withSlot`, что и в существующем `POST /auth/password`; старый маршрут
   переводится на очередь в этом же этапе, второго способа хеширования нет.
2. Пометить токен использованным, а заодно все другие `password_reset` пользователя.
3. Отозвать все сессии пользователя (`revokeUserSessions`).
4. Если адрес токена совпадает с текущим, поставить `email_verified_at = coalesce(email_verified_at, now())`:
   владелец ящика доказал адрес.
5. Поставить в очередь письмо `password_changed`.
6. Записать аудит `auth.password_reset`.

Ответ `200 { ok: true }`. **Автоматического входа нет**: клиент открывает форму входа с
подставленным адресом. Если ссылка утекла, по ней можно сменить пароль, но сессию получить
нельзя, а владелец получит уведомление.

Существующий `POST /auth/password` (смена по текущему паролю) после успеха тоже ставит в
очередь `password_changed`.

### 5.3 Подтверждение адреса

**При регистрации** (`/auth/register`), если почта включена: токен `email_verify` с
`expires_at = now() + 24 h` и письмо `verify_email` со ссылкой `${REMO_APP_ORIGIN}/?verify=<token>`.
Ответ регистрации не меняется, только `user.emailVerified: false`.

**`POST /auth/email/verify` `{ token }`.** Сессия не нужна: ссылку часто открывают в другом
браузере.
- Ответы: `400 TOKEN_INVALID`, `400 TOKEN_EXPIRED`, `409 EMAIL_CHANGED` (адрес токена ≠ текущий).
- Успех: `email_verified_at = now()`, токен использован, аудит `auth.email_verified`, `200 { ok: true }`.
- Повторное подтверждение уже подтверждённого адреса отвечает `200`.

**`POST /auth/email/resend`.** Нужна сессия.
- Ограничение `verify-resend:<userId>` — 3 в час. При превышении `429` с `Retry-After`: здесь
  пользователь уже вошёл, раскрывать нечего.
- Старые неиспользованные `email_verify` помечаются использованными, создаётся новый.
- Если адрес уже подтверждён — `200 { ok: true, alreadyVerified: true }`.

**Что запрещено неподтверждённому**, когда почта включена и
`REMO_REQUIRE_VERIFIED_EMAIL_FOR_INVITES != 0`: создание приглашений (оба маршрута в
`iam-api-invitations.mjs`), ответ `403 EMAIL_NOT_VERIFIED`. Причина: иначе сервис рассылает
письма от имени непроверенного человека. Входить и работать в комнатах неподтверждённый
может. Биллинг добавит своё требование в своём ADR.

**Существующие аккаунты** остаются с `email_verified_at = null` и увидят просьбу подтвердить
адрес. Массово помечать их подтверждёнными нельзя: этого никто не проверял.

### 5.4 Приглашения письмом

В обоих маршрутах создания приглашения (организация и комната) после успешного создания, если
почта включена, ставится письмо `invitation`:
- открытые параметры: имя пригласившего, название организации или комнаты, роль;
- запечатанные: ссылка `inviteUrl(token)`;
- `valid_until = expires_at` приглашения.

Ответ получает поле `emailQueued: boolean`. Поле `url` остаётся: ссылку по-прежнему можно
скопировать.

Название комнаты в письме допустимо: человека приглашают именно в неё. Содержимого комнаты в
письме нет.

Отзыв приглашения письмо не отзывает. Ссылка просто перестанет работать: это уже обеспечено
состоянием `revoked`.

### 5.5 Язык письма

`users.lang` → иначе `Accept-Language` запроса (`ru*` → `ru`) → иначе `en`. Для приглашения
адресата ещё нет, поэтому язык берётся у пригласившего.

## 6. Шаблоны

`mail-templates.mjs` экспортирует `render(template, locale, params)`. Требования:

- Каждое письмо имеет `text` и `html`. `text` — полноценная версия, а не «откройте HTML».
- Все подставляемые значения в `html` экранируются (имя может содержать `<script>`). В `text`
  убираются переводы строк из однострочных полей.
- HTML простой: одна колонка, инлайновые стили, системный шрифт, одна кнопка-ссылка, та же
  ссылка текстом под ней. Внешних картинок и шрифтов нет.
- `{product}` = `REMO_PRODUCT_NAME`, затем устаревший `REMO_MAIL_PRODUCT_NAME`, иначе бренд
  по языку письма: `Ремука` для RU, `Remuka` для EN (ADR-254 §4.2). С своим именем бренд
  Ремуки в письме не появляется.
- Имя отправителя (`From`) берётся по тому же правилу и по языку получателя. Имя, которое
  оператор задал в `REMO_MAIL_FROM`, сохраняется; старое кодовое имя `remo` заменяется брендом.
- В подвале каждого письма — имя продукта и адреса: `remuka.ru` для RU, `remuka.com` для EN,
  и `support@remuka.com`. При `REMO_PRODUCT_NAME` остаётся только имя экземпляра.
- Тексты ниже нормативны. Менять можно только вместе с этим документом.

**verify_email**
- RU тема: `Подтвердите почту для {product}`
- RU текст: `Здравствуйте, {name}! Подтвердите, что это ваш адрес: {link} Ссылка действует 24 часа. Если вы не регистрировались в {product}, просто удалите это письмо.`
- EN тема: `Confirm your email for {product}`
- EN текст: `Hi {name}, please confirm this is your address: {link} The link works for 24 hours. If you didn't sign up for {product}, you can ignore this email.`

**password_reset**
- RU тема: `Сброс пароля в {product}`
- RU текст: `Кто-то (надеемся, вы) запросил сброс пароля. Задать новый пароль: {link} Ссылка действует 60 минут и сработает один раз. Если это были не вы, ничего не делайте: пароль останется прежним.`
- EN тема: `Reset your {product} password`
- EN текст: `Someone (hopefully you) asked to reset your password. Set a new one: {link} The link works once, for 60 minutes. If it wasn't you, do nothing — your password stays the same.`

**password_changed**
- RU тема: `Пароль в {product} изменён`
- RU текст: `Пароль вашего аккаунта {email} только что изменили, все сеансы завершены. Если это были не вы, сразу сбросьте пароль: {forgotLink}`
- EN тема: `Your {product} password was changed`
- EN текст: `The password for {email} was just changed and all sessions were signed out. If this wasn't you, reset your password now: {forgotLink}`
- `{forgotLink}` = `${REMO_APP_ORIGIN}/?forgot=1`. В нём нет секрета, он лежит в открытых
  параметрах.

**invitation**
- RU тема: `{inviter} приглашает вас в {target}`
- RU текст: `{inviter} приглашает вас в {targetKind} «{target}» в {product}. Принять приглашение: {link} Приглашение действует до {expires}.`
- EN тема: `{inviter} invited you to {target}`
- EN текст: `{inviter} invited you to the {targetKind} "{target}" on {product}. Accept: {link} The invitation is valid until {expires}.`
- `{targetKind}`: «организацию» / «комнату», `organisation` / `room`. `{expires}` — дата в
  локали письма.

### Письма об оплате и тарифе (ADR-319)

Нормативные тексты; макеты — Figma «Ремука — дизайн-система», «Mail · Письма». Даты — словами в
локали письма, суммы — с символом валюты («590 ₽»), `{space}` — название пространства.
Кнопка — первое действие из текста; та же ссылка текстом под ней.

**plan_activated**
- RU тема: `Спасибо за оплату — {plan} подключён в «{space}»`
- RU текст: `С {date} в «{space}» действует {plan}: {limits}. {summary} Следующее списание — {nextDate}, {nextAmount}. Открыть «{space}»: {link}`
- EN тема: `Thanks for your payment — {plan} is on for “{space}”`
- EN текст: `From {date}, “{space}” is on {plan}: {limits}. {summary} Next charge: {nextAmount} on {nextDate}. Open “{space}”: {link}`
- `{summary}` — строки сводки: тариф и период, зачёт (если есть), счёт, способ оплаты, «Оплачено {amount}».

**payment_succeeded**
- RU тема: `Подписка {plan} продлена до {periodEnd}`
- RU текст: `Списали {amount} с карты •••• {last4} — «{space}» работает без перерыва. Период: {period}. Счёт {invoice}: {link}`
- EN тема: `Your {plan} subscription is renewed until {periodEnd}`
- EN текст: `We charged {amount} to card •••• {last4} — “{space}” carries on without a break. Period: {period}. Invoice {invoice}: {link}`
- Только продление; покупка и повышение — `plan_activated`.

**payment_failed**
- RU тема: `Оплата за {plan} не прошла — обновите карту до {graceEnd}`
- RU текст: `{reason}, и мы не смогли списать {amount} за продление {plan}. До {graceEnd} всё работает как прежде: комнаты, участники и данные на месте. Повторим попытку {retries}. Если оплата не пройдёт, {graceEnd} «{space}» перейдёт на Бесплатный: активными останутся {freeRooms} комнат, остальные станут только для чтения. Обновить карту: {link}`
- EN тема: `Payment for {plan} didn't go through — update your card by {graceEnd}`
- EN текст: `{reason}, so we couldn't charge {amount} for the {plan} renewal. Until {graceEnd} everything works as before: rooms, people and data stay. We'll try again on {retries}. If the payment still fails, on {graceEnd} “{space}” moves to Free: {freeRooms} rooms stay active, the rest become read-only. Update card: {link}`
- `{reason}` — «Банк отклонил карту •••• {last4}» или «Платёж не прошёл», если причины нет; `{retries}` — даты повторов словами.

**payment_final_attempt**
- RU тема: `Завтра последняя попытка оплатить {plan}`
- RU текст: `{date} ещё раз попробуем списать {amount} с карты •••• {last4}. Если не получится, {graceEnd} «{space}» перейдёт на Бесплатный: активными останутся {freeRooms} комнат из {rooms}, данные сохранятся. Обновить карту: {link}`
- EN тема: `Tomorrow is the last try to pay for {plan}`
- EN текст: `On {date} we'll try once more to charge {amount} to card •••• {last4}. If it fails, on {graceEnd} “{space}” moves to Free: {freeRooms} of {rooms} rooms stay active, data stays. Update card: {link}`

**subscription_suspended**
- RU тема: `«{space}» теперь на Бесплатном` (решение владельца 27.11.2026: прежняя «перешла на Бесплатный» не согласовывалась с «пространство» и «Личное»)
- RU текст: `Оплата за {plan} так и не прошла, поэтому с {date} в «{space}» действует Бесплатный. Активными остались {freeRooms} комнат из {rooms}, остальные — только для чтения, экспорт работает. Участники на месте, новые приглашения закрыты. Ничего не удалено: оплата вернёт {plan} сразу. Оплатить {plan}: {link}`
- EN тема: `“{space}” has moved to Free`
- EN текст: `The {plan} payment never went through, so from {date} “{space}” is on Free. {freeRooms} of {rooms} rooms stay active, the rest are read-only and export still works. People stay; new invitations are paused. Nothing is deleted: paying brings {plan} back at once. Pay for {plan}: {link}`

**payment_recovered**
- RU тема: `Доступ к {plan} в «{space}» вернулся`
- RU текст: `Оплата {amount} прошла — в «{space}» снова действует {plan}, все комнаты активны. Период: {period}. Открыть «{space}»: {link}`
- EN тема: `{plan} is back for “{space}”`
- EN текст: `The {amount} payment went through — “{space}” is on {plan} again and every room is active. Period: {period}. Open “{space}”: {link}`

**downgrade_scheduled**
- RU тема: `С {date} в «{space}» — {plan}`
- RU текст: `До {date} действует {currentPlan}. {planNote} {impact} Выбрать активные комнаты или отменить изменение можно до {date}: {link}`
- EN тема: `From {date}, “{space}” moves to {plan}`
- EN текст: `{currentPlan} stays on until {date}. {planNote} {impact} You can choose active rooms or cancel the change until {date}: {link}`
- `{planNote}` — «{plan} начнёт действовать после оплаты продления — {amount} в месяц.» или «Списаний больше не будет.» для Бесплатного.

**downgrade_applied**
- RU тема: `«{space}» теперь на {plan}` (решение владельца 27.11.2026, как у `subscription_suspended`)
- RU текст: `С {date} в «{space}» действует {plan}{charged}. Места: {seats}. Активные комнаты: {activeRooms}; остальные {readOnly} — только для чтения, экспорт работает. Открыть «{space}»: {link}`
- EN тема: `“{space}” is now on {plan}`
- EN текст: `From {date}, “{space}” is on {plan}{charged}. Seats: {seats}. Active rooms: {activeRooms}; the other {readOnly} are read-only and export still works. Open “{space}”: {link}`
- `{charged}` — « — списали {amount} за месяц» или пусто для Бесплатного.

**autopay_disabled**
- RU тема: `Автопродление {plan} выключено`
- RU текст: `Списаний больше не будет. Доступ к {plan} в «{space}» — до {date}, потом пространство перейдёт на Бесплатный. Если выключили не вы, включите автопродление снова и сообщите администраторам пространства: {link}`
- EN тема: `Auto-renewal for {plan} is off`
- EN текст: `There will be no more charges. “{space}” keeps {plan} until {date}, then moves to Free. If this wasn't you, turn auto-renewal back on and tell the workspace admins: {link}`
- Всем администраторам пространства.

**seats_over_limit**
- RU тема: `В «{space}» мест больше, чем в тарифе`
- RU текст: `В «{space}» {used} человек, а в {plan} — {limit} мест. Никого не удаляем, но новые приглашения пока закрыты. Если до {date} не освободить места или не сменить тариф, все комнаты станут только для чтения — содержимое сохранится. Открыть участников: {link}`
- EN тема: `“{space}” has more people than its plan allows`
- EN текст: `“{space}” has {used} people and {plan} includes {limit} seats. Nobody is removed, but new invitations are paused. If seats aren't freed or the plan isn't changed by {date}, all rooms become read-only — their content stays. Open people: {link}`

**welcome**
- RU тема: `Добро пожаловать в {product}`
- RU текст: `Здравствуйте, {name}! Почта подтверждена — можно собирать первую комнату и звать коллег. 1. Создайте комнату — пустую или из шаблона ретро. 2. Позовите коллег: ссылкой или по почте. 3. Включите таймер в «Провести» — и начинайте. Открыть {product}: {link} Появился вопрос — просто ответьте на это письмо, его прочитает человек.`
- EN тема: `Welcome to {product}`
- EN текст: `Hi {name}, your email is confirmed — you can start your first room and invite people. 1. Create a room — blank or from the retro template. 2. Invite people by link or by email. 3. Turn on the timer in Run — and begin. Open {product}: {link} Got a question? Just reply to this email — a person reads it.`
- Один раз, после первого подтверждения почты. Единственное письмо громкой зоны с «!» в заголовке.

Правки существующих текстов (ADR-319, глоссарий remuka-voice): в `invitation`,
`trial_ending`, `subscription_canceled` «организация» → «пространство», «Free» → «Бесплатный».

### Гостевые вопросы к экскурсии (ADR-347)

Владелец почтового ящика подтверждает контакт для одного вопроса. Код не даёт доступа к комнате, не подтверждает имя и не открывает сессию аккаунта. В теме и тексте письма нет названия экскурсии, ссылки на выпуск, имени гостя и содержания переписки. Общая подпись продукта сохраняется.

**tour_code**

- RU тема — «Код подтверждения почты для вопроса»
- RU текст — «Введите код {code} в окне экскурсии. Он действует 10 минут. Если вы не запрашивали код, удалите письмо.»
- EN тема — “Verify your email for a tour question”
- EN текст — “Enter {code} in the tour window within 10 minutes. If you didn't request a code, ignore this email.”

**tour_reply**

- RU тема — «На ваш вопрос об экскурсии ответили»
- RU текст — «Чтобы прочитать ответ, откройте исходную ссылку на экскурсию в том же браузере, где задали вопрос.»
- EN тема — “Your tour question has a reply”
- EN текст — “To read the reply, open the original tour link in the browser where you asked your question.”

Оба шаблона содержат примечание «Подтверждение почты действует только для одного вопроса.» / “Email verification only applies to one question.”

Для этих писем `mail_outbox.to_email` остаётся пустым. Адрес хранится в `tour_contacts` в зашифрованном виде с привязкой к организации и вопросу. В очереди открыто лежат идентификаторы организации, выпуска и вопроса. Шестизначный код запечатывается как секретный параметр. Для проверки в контакте хранится HMAC кода, адреса и идентификаторов. Подтверждение возможно после успешной отправки. Разрешено пять попыток в течение десяти минут. Повторная выдача доступна через минуту, аннулирует прежний код и отменяет отправку старого письма.

Перед каждой попыткой доставки воркер заново проверяет выпуск, доступ, срок гостевой сессии, состояние вопроса и контакта, сверяет задание с очередью. Ограничения тестового стенда применяются к расшифрованному адресу. Отзыв блокирует новые отправки. Письмо, которое уже приняли в доставку, вернуть нельзя.

На локальном стенде драйвер `console` для гостевых писем требует тестовый файл `REMO_MAIL_CONSOLE_FILE`. Обычный журнал не содержит кодов. Без почты или ключа подтверждение недоступно, вопрос сохраняется независимо.

## 7. Интерфейс (`apps/web`)

Все строки идут через `apps/web/src/i18n` (ru и en, иначе не пройдёт `tsc`). Цвета и размеры
только из `@remo/ui`.

1. **`AuthDialog`.**
   - Под паролем ссылка «Забыли пароль?», только если `capabilities.passwordReset`.
   - Иначе, при ошибке входа, текст «Восстановить пароль может администратор сервера».
2. **Форма «Забыли пароль».**
   - Поле email, кнопка «Отправить ссылку».
   - После отправки всегда один текст: «Если аккаунт с этим адресом есть, мы отправили письмо
     со ссылкой. Проверьте папку «Спам».»
   - `?forgot=1` открывает эту форму.
3. **`?reset=<token>`** на домашнем маршруте, как `?invite=` (ADR-179).
   - Сразу убрать токен из адресной строки (`history.replaceState`), чтобы он не попал в
     историю и заголовок `Referer`.
   - Диалог: новый пароль, кнопка «Показать», требования к паролю из `passwordProblem`.
   - Успех: «Пароль изменён. Войдите с новым паролем» и форма входа.
   - `TOKEN_EXPIRED` и `TOKEN_INVALID`: понятный текст и кнопка «Запросить новую ссылку».
4. **`?verify=<token>`.** Так же убрать токен из адреса, вызвать `/auth/email/verify` и
   показать тост «Почта подтверждена». Работает с сессией и без неё.
5. **Неподтверждённый адрес.**
   - В меню аккаунта строка «Подтвердите почту», кнопка «Отправить письмо ещё раз».
   - Баннер на домашнем экране, который можно скрыть до следующего входа.
   - На доске баннера нет: он мешает работе.
6. **`InviteDialog` и приглашения в организацию.**
   - Если `emailQueued`, показать «Приглашение отправлено на {email}». Кнопка «Скопировать
     ссылку» остаётся.
   - При `EMAIL_NOT_VERIFIED` показать «Чтобы приглашать людей, подтвердите почту» и кнопку
     повторной отправки.
7. **`Referrer-Policy`** в `deploy/nginx-security-headers.conf` уже `same-origin`: на чужие
   сайты токен не уйдёт. Не ослабляйте этот заголовок.

## 8. Безопасность (чек-лист ревью)

- [ ] Токены аккаунта — 32 случайных байта; токены приглашений остаются 24 байта, как
      сейчас (`iam-api-invitations.mjs`); в базе только SHA-256, одноразовые, TTL 60 мин / 24 ч.
- [ ] Новый токен того же назначения гасит старые.
- [ ] `forgot` не раскрывает наличие аккаунта ни кодом, ни временем, ни ограничением частоты.
- [ ] После сброса отозваны все сессии и ушло уведомление.
- [ ] После сброса нет автоматического входа.
- [ ] Параметры со ссылками запечатаны KEK и стёрты после отправки или смерти письма.
- [ ] В логах нет адресов, токенов и ссылок, кроме драйвера `console` вне production.
- [ ] Ссылки строятся только из `REMO_APP_ORIGIN`, никогда из заголовков `Host` или `Origin`
      запроса: иначе возможна подмена ссылки сброса.
- [ ] Значения в HTML-шаблонах экранированы, есть тест с `<script>` в имени.
- [ ] Ключ Resend и SMTP-пароль только в env. `pnpm audit:prod` проходит с `nodemailer`.
- [ ] Токен убирается из адресной строки, `Referrer-Policy: same-origin` сохранён.

## 9. Тесты

**Юнит (`pnpm test`):**
- `mail-templates.test.mjs`:
  - все 4 шаблона × 2 языка дают непустые `subject`, `text`, `html`;
  - ссылка есть и в `text`, и в `html`;
  - экранирование;
  - неизвестный шаблон или язык — ошибка.
- `mail-drivers.test.mjs`:
  - `resend` с поддельным `fetch`: 200, 409, 422, 429, 500, 401, таймаут → ожидаемые
    `retryable` и `code`; заголовок `Idempotency-Key` равен `mail/{id}`;
  - `smtp` с поддельным транспортом: 4xx и 5xx;
  - `console` пишет в файл, и запрещён при production.
- `mail.test.mjs`: проверки конфигурации при старте (каждая строка списка §2.3).
- `mail-drain.test.mjs`:
  - успех;
  - повтор с расписанием;
  - смерть после `MAIL_MAX_ATTEMPTS`;
  - немедленная смерть при `retryable: false`;
  - `EXPIRED` без вызова драйвера;
  - обнуление `sealed_*`.
- `backoff.test.mjs`: `webhookBackoffMs` даёт прежние значения (регресс).

**С базой (`*.db.test.mjs`, `pnpm test:db:up`):**
- схема 21 применяется на чистую базу и на базу схемы 20;
- `remo_claim_mail_batch`: два параллельных захвата не берут одну строку;
- работает от роли `remo_app`;
- маршруты целиком:
  - forgot для известного и неизвестного адреса — одинаковые ответы, письмо только для
    известного;
  - reset — смена пароля, отзыв сессий, токен одноразовый, просроченный отвергается,
    `email_verified_at` выставлен, письмо `password_changed` в очереди;
  - verify и resend с ограничением частоты;
  - приглашение неподтверждённым — `403`;
  - приглашение подтверждённым — `emailQueued: true` и строка `invitation` в очереди;
  - при `disabled` очередь пуста, а `capabilities` равны `false`.
- Тайминг forgot: медианы 30 запросов для известного и неизвестного адреса отличаются не
  больше чем на 20 мс.

**Браузер (`pnpm e2e`)** с `REMO_MAIL_DRIVER=console` и `REMO_MAIL_CONSOLE_FILE`:
1. Регистрация → письмо `verify_email` в файле → переход по ссылке → «Почта подтверждена» →
   баннер исчез.
2. Выход → «Забыли пароль?» → письмо → ссылка → новый пароль → вход с новым паролем;
   старая сессия во второй вкладке разлогинена.
3. Приглашение в комнату → письмо `invitation` → ссылка открывает принятие (ADR-179).

## 10. Документация

| Где | Что |
|---|---|
| `guide/reference/env` (ru, en) | все переменные §2.3 |
| `guide/admin/deploy` | отправка почты: поддомен (`mail.example.com`), SPF, DKIM, DMARC (начать с `p=none`), проверка `pnpm mail:test` |
| `guide/how-to/account` | сброс пароля, подтверждение почты |
| `content/help` | короткая справка в приложении (RU, EN) |
| `docs/self-hosting.md`, `deploy/production.env.example` | переменные, пример для SMTP и Resend |
| `spec/IAM-v1.md` §6, §13 | отметка, что ограничение «нет почты» снято ADR-246 (старый текст не удалять) |
| журнал изменений в `guide/support/changelog` | запись о версии |

После правки документации прогнать `pnpm docs:check` и `pnpm guide:check`.

## 11. Этапы (каждый — отдельный PR, каждый проходит `pnpm verify`)

1. **Основа.**
   - ADR-246 переводится в accepted.
   - Схема 21, `backoff.mjs`, `mail.mjs`, `mail-drivers.mjs`, `mail-templates.mjs`,
     `mail-drain.mjs`, `pg/mail.mjs`.
   - Скрипты `mail:test` и `mail:dead`, метрики. Скрипты лежат в корневом `scripts/` и
     зарегистрированы в `package.json`; каталога `apps/sync/scripts/` не появляется.
   - Маршрутов пока нет: письма создаёт только `mail:test`.
2. **Сброс пароля.** `auth-tokens.mjs`, §5.0–5.2, уведомление `password_changed`, тесты.
3. **Подтверждение адреса и приглашения.** §5.3–5.5, тесты.
4. **Интерфейс, документация, e2e.** §7, §10, §9 (браузер).

## 12. Приёмка

Работа принята, когда выполнены все пункты:

1. `pnpm verify --e2e` зелёный.
2. С драйвером `resend` на тестовом домене `pnpm mail:test --to <адрес>` доставляет письмо.
   В интерфейсе Resend у него виден `Idempotency-Key`.
3. С драйвером `smtp` через Unisender Go или Yandex Cloud Postbox `pnpm mail:test` доставляет
   письмо.
4. После остановки сети на 2 минуты письма доходят после её возврата. `remo_mail_dead_total`
   не растёт.
5. `select count(*) from mail_outbox where sent_at is not null and sealed_ciphertext is not null`
   = 0.
6a. В режиме production с `REMO_MAIL_DRIVER=disabled` поиск по логам сервиса не находит ни
    адресов, ни `?reset=`.
6b. Юнит-тест доказывает, что штатный логгер не получает `to_email` ни на одном пути
    (успех, повтор, смерть письма).
7. С `REMO_MAIL_DRIVER=disabled` поведение входа, регистрации и приглашений не отличается от
   версии 0.4.1. Не появилось ни одного нового обязательного шага.
8. Пункты чек-листа §8 отмечены в описании PR со ссылками на тесты.

## 13. Решения, которые остаются за владельцем продукта

- Домен отправки (предложение: `mail.<основной домен>`, отдельно для европейского и
  российского регионов).
- Провайдер российского региона: Unisender Go или Yandex Cloud Postbox. На код не влияет,
  оба работают через `smtp`.
- Срок хранения писем (предложено 30 дней) и использованных токенов (7 дней).
- Требовать ли подтверждение адреса до первой работы. Предложено нет: только для приглашений
  и, позже, для оплаты.
