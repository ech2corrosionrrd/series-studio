# Розгортання Series Lab (staging `lab.w3ir.io`)

> **Команда власника.** Кроки нижче **не** запускати автоматично: вони виконуються на сервері й потребують вашого рішення ([HOSTING.md](./HOSTING.md)). Series Lab — окремий продукт ([STANDALONE.md](./STANDALONE.md)): розгортання не читає й не копіює дані чи `.env` жодного іншого проєкту.

## Що перевіряти перед викладом

- `npm test` на поточному `main`. Датований лічильник «217 тестів на 25.09.2026» більше не є станом репозиторію.
- Процес на `HOST=0.0.0.0` без `SERIES_ALLOWED_HOSTS` завершується сам. `AUTH_DOMAIN` обов’язковий і має бути в цьому списку; без нього процес на хості не стартує (запасного домену немає).
- Оплата на живому Solana RPC цим файлом не підтверджується. Код звіряє переказ USDC на публічну адресу `SOLANA_PAY_RECIPIENT` (ключ не потрібен). На staging `phase3.sh` адресу очищає.

## Змінні середовища

Файл Lab: локально `.env`, на сервері `/opt/series-lab/lab.env` (секрети, `chmod 600`). **Series Lab самодостатній**: усі ключі й адреса для оплат живуть лише в ньому. `phase3.sh` збирає з `lab.env` файл `.env.series-lab` (плюс перевизначення для staging) і не звертається до чужих файлів.

| Змінна | Призначення |
|---|---|
| `AUTH_SESSION_SECRET` | сесії SIWE / реферальні коди (обов'язково; без нього скрипт зупиниться) |
| `AUTH_DOMAIN`, `AUTH_URI`, `AUTH_CHAIN_ID` | текст SIWE-повідомлення |
| `SOLANA_PAY_RECIPIENT` | публічна Solana-адреса для оплати USDC (ключ не потрібен); порожньо — оплата вимкнена. Опційно `SOLANA_PAY_RPC_URL` / `SOLANA_RPC_URL`, `SOLANA_PAY_RECONCILE_INTERVAL_SECONDS`, `SOLANA_PAY_ORDER_DAYS` |
| `SERIES_TELEGRAM_BOT_TOKEN`, `SERIES_TELEGRAM_CHAT_ID` | сповіщення оператору від імені Series Lab |
| `GREMLIN_API_KEY`, `TMA_API_KEY`, `W3IR_B2B_KEYS` | ключі партнерів (Passport, Telegram), опційно |
| `OPENAI_API_KEY`, `REPLICATE_API_TOKEN`, `STABILITY_API_KEY`, … | рушії студії |
| `WELCOME_*`, `EARLY_WELCOME_*`, `GENERATION_RATE_LIMIT_PER_MINUTE`, `REFERRAL_BONUS_CREDITS` | правила кредитів: вітальні — разове нарахування (другого безкоштовного гранту немає); `GENERATION_RATE_LIMIT_PER_MINUTE` (типово 10) діє лише для гаманців без оплати і без ручного гранту |
| `ADMIN_WALLETS`, `TEAM_WALLETS`, `OPERATOR_WALLET`, `DOGFOOD_WALLETS` | адміни й внутрішні гаманці. `ADMIN_WALLETS` і `TEAM_WALLETS` не задані — типові адреси; заданий список замінює типові (порожній `ADMIN_WALLETS=` прибирає адмінів). `OPERATOR_WALLET` і `DOGFOOD_WALLETS` лише додають внутрішні |
| `SOLANA_RPC_URL`/`ALCHEMY_API_KEY`, `GENESIS_*`, `VAULT_*` | холдери Genesis і NFT-сейф |

Додатково: `SERIES_MODE=public` (уже в образі), `SERIES_SPEND_CAP_USD` (необов'язкова; на хості типово `off`), `SERIES_ALLOWED_HOSTS` і такий самий `AUTH_DOMAIN` (обов'язково: образ слухає `0.0.0.0` і без імені не стартує), `AUTH_URI`, `VISION_CREDIT_COST`, `ENGINE_CREDIT_COSTS` (за потреби). `IRYS_PRIVATE_KEY` — необов'язковий гаманець кнопки Arweave з малим балансом, не ключ творця. Staging пише `SERIES_ALLOWED_HOSTS=lab.w3ir.io` і `AUTH_DOMAIN=lab.w3ir.io`. Повний перелік — [HOSTING.md](./HOSTING.md).

## Бекап

`deploy/series-lab/backup.sh` знімає узгоджену копію **лише даних Lab**: `users.db` (SQLite online backup, потім `PRAGMA integrity_check`), `data-next/users/` (дані гаманців) і `genesis_mints.json` / `vault_catalog.json`. `install-backup.sh` (його викликає `phase3.sh`) ставить cron у `/etc/cron.d/series-lab-backup`:

| Коли (UTC) | Що | Зберігається |
|---|---|---|
| щогодини, :05 | `BACKUP_MODE=hourly` — лише `users.db` (платежі й баланси) | 48 копій у `backups/hourly/` |
| щодня 03:15 | повний знімок + хмарна копія, якщо ввімкнена | 7 у `backups/daily/` і 4 тижневі у `backups/weekly/` |
| кожен деплой (`install-backup.sh`) | `BACKUP_MODE=deploy` — повний знімок лише на диску сервера, без хмари; одразу перевіряється `VERIFY_DRILL_DIR=deploy verify-backup.sh drill` | `BACKUP_DEPLOY_KEEP` (5) у `backups/deploy/`; добові копії не витісняє |
| кожні 6 год | `verify-backup.sh fresh` — найновіша погодинна копія не старша за `VERIFY_MAX_AGE_HOURS` (3) | — |
| кожні 6 год (:25) | `verify-backup.sh disk`: диск з даними заповнений менше ніж на `DISK_WARN_PCT` (80%); алерт у Telegram інакше. Потрібен, бо гаманці завантажують шари PNG і генерують картинки | — |
| неділя 05:00 | `verify-backup.sh drill` — найновіша добова копія відкривається, `integrity_check` ок, є таблиці `users`, `payments`, `transactions`, `wallet_nonces` | — |
| щодня 04:40 | `verify-backup.sh offsite` — нічний повний запуск дійшов до хмари і не старший за `VERIFY_OFFSITE_MAX_HOURS` (30); інакше алерт у Telegram. Мовчить, якщо `BACKUP_RCLONE_REMOTE` порожній | — |
| кожні 6 год (:15) | сповіщення про низький баланс провайдера (`node src/platform/resource-catalog.mjs --alerts`, `/etc/cron.d/series-lab-report`): лише для введених балансів нижче порога | — |
| понеділок 08:00 | тижневий звіт у Telegram (`/etc/cron.d/series-lab-report`: `docker exec serieslab node src/platform/decision.mjs --report`): платники, повторні, дохід зовнішніх, прогрес правила рішення | — |
| неділя 05:30 | `verify-backup.sh cloud` — найновіша хмарна копія скачується, розшифровується `BACKUP_PASSPHRASE` і проходить той самий drill (доводить, що копія в хмарі справді відкривається); алерт, якщо вона старша за `VERIFY_CLOUD_MAX_AGE_HOURS` (50) | — |

Копія, яку ніхто не пробував відкрити, не є бекапом, тому перевірки не пропускайте. За збою `verify-backup.sh` завершується з кодом 1 і пише в `logs/verify.log`; якщо в `backup.env` задано `SERIES_TELEGRAM_BOT_TOKEN` і `SERIES_TELEGRAM_CHAT_ID`, надсилає алерт у Telegram. Локально те саме робить `npm run backup` ([GUIDE.md](./GUIDE.md#бекап)); окрему копію перевіряє `node scripts/verify-backup.mjs --path users.db`.

**Копія на ПК оператора без ключів хмари.** `npm run backup:pull` на вашому ПК по SSH забирає найновішу погодинну копію з VPS у `backups/offsite/`, перевіряє її (`integrity_check`, таблиці) і лишає 14 останніх (`BACKUP_PULL_HOST`, `BACKUP_PULL_REMOTE`, `BACKUP_PULL_DEST`, `BACKUP_PULL_KEEP`). Потрібен вхід по SSH-ключу (`ssh -o BatchMode=yes user@<vps-host> true` має проходити). Щоденний запуск у Планувальнику завдань Windows: `schtasks /Create /SC DAILY /ST 21:00 /TN "SeriesLab-Offsite-Pull" /TR "cmd /c cd /d C:\Projects\Gremlins\series-studio && npm run backup:pull >> backups\offsite.log 2>&1"`.

Копії лежать на тому ж диску, що й жива база. Вивантаження назовні вмикає одноразовий скрипт (на сервері, від root):

```bash
# Cloudflare R2 (безкоштовні 10 ГБ), ключ на один bucket:
REMOTE=series-r2 PROVIDER=Cloudflare ENDPOINT=https://<account-id>.r2.cloudflarestorage.com REGION=auto NO_CHECK_BUCKET=1 BUCKET=<назва-bucket> bash /opt/series-lab/src/deploy/series-lab/setup-offsite.sh
# Hetzner Object Storage (платно, до $7.99/міс): ENDPOINT=fsn1.your-objectstorage.com PROVIDER=Other REGION=fsn1 BUCKET=<назва-bucket> ...
```

**Cloudflare R2** (використовується на хості з 10.10.2026): підписка R2 на акаунті ($0 за межі 10 ГБ/міс, потрібна картка), bucket класу Standard, API-токен «Object Read & Write» лише на цей bucket (Access Key ID і Secret показуються один раз). Токен на один bucket не може створювати чи перелічувати bucket'и, тому `NO_CHECK_BUCKET=1`; `KEEP_PASSPHRASE=1` лишає чинний пароль шифрування при зміні сховища. Новоактивований акаунт кілька хвилин відхиляє TLS на своєму S3-домені (`handshake failure`): зачекайте й повторіть. `rclone` 1.60 на першій спробі завантаження отримує `501 NotImplemented` від R2, повторна спроба проходить (`--retries 3`).

**Hetzner Object Storage** (до 10.10.2026): потрібен `REGION` (`fsn1`, `nbg1`, `hel1`; інакше `LocationConstraintConflict`), `PROVIDER=Other` (rclone 1.60 не знає «Hetzner»), базова плата до $7.99/міс. Щойно створені ключі й об'єкти кілька секунд відповідають 403: скрипт повторює читання назад. Переїзд на R2 зекономив ≈ $96 на рік.

Він приховано питає ключі S3, створює remote (`REMOTE`, типово `series-offsite`, на хості `series-r2`), перевіряє досяжність (невдалий remote видаляється), заливає зашифрований знімок, завантажує його назад, розшифровує й лише тоді записує `BACKUP_RCLONE_REMOTE` та випадкову `BACKUP_PASSPHRASE` у `backup.env`. **Збережіть фразу в менеджері паролів:** без неї хмарні копії не розшифрувати. Підходить будь-яке S3-сховище з ключами API (Hetzner Object Storage, Backblaze B2, Cloudflare R2); OAuth-сховища (Proton, Drive) не беріть: токен спливає, і бекап мовчки зупиняється. Cloudflare R2 вимагає окремої підписки на картку (безкоштовно в межах 10 ГБ), тому типовий вибір — Hetzner Object Storage у тому ж дата-центрі.

Хмарні копії `users-*.tar.gz.enc` старші за `BACKUP_REMOTE_KEEP_DAYS` (15; `0` = не чистити, змінна в `backup.env`; до 05.12.2026 типово було 60) `backup.sh` видаляє сам, але лише після вдалого завантаження свіжої копії й лише файли з таким іменем. Статус для адмінки (`data-next/backup-status.json`) тепер має поле `offsiteAt` (час останньої вдалої хмарної копії); погодинний запуск його не скидає (раніше щогодини «Зовнішня копія» ставала «Ні»).

**Правила самого bucket `w3ir-series-lab-backups`** (кабінет Cloudflare → R2 → bucket → Settings, перевірено 05.12.2026): Bucket Lock `retain-14-days` (усі об'єкти, 14 днів: свіжу копію не можна ні перезаписати, ні видалити, зокрема й скомпрометованим ключем; `rclone delete` такої копії дає `409 ObjectLockedByBucketPolicy`) і Lifecycle `delete-after-30-days` (запасна межа, якщо скрипт перестане чистити). Тож скрипт може видалити копію не раніше ніж через 14 днів, і `BACKUP_REMOTE_KEEP_DAYS` має бути більшим за 14. Ключ rclone має доступ лише до цього bucket (список bucket-ів дає 403, це нормально). Інші bucket-и акаунта (`w3ir-backups`, `gremlin-engage-backups`) належать іншим проєктам.

Відновлення: `openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in users-YYYYMMDD-HHMM.tar.gz.enc | tar -xz` (копії, зроблені до 05.12.2026, відкриваються без `-iter 200000`; `verify-backup.sh cloud` пробує обидва варіанти), потім знайдіть `users.db` у розпакованому й перевірте `PRAGMA integrity_check` (або `verify-backup.mjs`).

## Staging на `lab.w3ir.io`

Усе робить один скрипт — з ПК, з кореня репозиторію:

```bash
bash deploy/series-lab/upload.sh user@<vps-host>   # або через змінну SERIES_DEPLOY_HOST
# з власними секретами (передаються по ssh один раз і ставляться як lab.env):
LAB_ENV_FILE=./.env SERIES_ALLOWED_WALLETS=0x…,So1… bash deploy/series-lab/upload.sh
```

Він завантажує поточний коміт і запускає на сервері `deploy/series-lab/phase3.sh`, який:

1. розпаковує код у **`/opt/series-lab`**;
2. збирає образ `series-lab:<коміт>`;
3. створює **власну порожню** теку даних `data-next` (леджер Lab створює сам при першому запуску; жодного копіювання чужих даних);
4. будує `.env.series-lab` із **власного** `lab.env` + перевизначення для staging: без прийому оплат (`SOLANA_PAY_RECIPIENT` порожній), без Telegram, без сейфу, SIWE-домен `lab.w3ir.io`, **вхід лише для `ADMIN_WALLETS`** (або `SERIES_ALLOWED_WALLETS=…`), межа витрат $5/день. Якщо `lab.env` немає, скрипт створює його з `.env.example` і зупиняється, щоб ви заповнили секрети;
5. запускає контейнер `serieslab` (ліміт пам'яті 1024 МБ; перевірка здоров'я — `node`, не `wget`);
6. додає блок `lab.w3ir.io` у reverse-proxy (`Caddyfile.staging`), перевіряє конфіг і перезавантажує Caddy; якщо перевірка не пройшла — повертає попередній Caddyfile. `SKIP_CADDY=1` лише друкує блок;
7. ставить власний бекап (cron);
8. перевіряє `next` через proxy (і, за бажанням, `SMOKE_OTHER=host/path` для іншого сайту за тим самим proxy);
9. видаляє старі образи `series-lab:<коміт>`, лишаючи `KEEP_IMAGES` (5) найновіших для повернення попереднього образу і ніколи не чіпаючи щойно задеплоєний. Образи інших проєктів і спільний кеш збирання Docker не чіпає.

Повторний запуск оновлює образ і конфіг; **дані не чіпає**. Відкат: `ssh user@<vps-host> bash /tmp/series-lab-phase3-rollback.sh` (зупиняє контейнер і повертає Caddyfile; `PURGE=1` — ще й видаляє `/opt/series-lab`). Чистий аркуш (порожній леджер, свій `lab.env`): `CONFIRM=yes bash /tmp/series-lab-reset-staging.sh` — торкається лише `/opt/series-lab`.

Після скрипту — DNS: запис `next` → IP сервера (proxied) у зоні `w3ir.io`.

Перевірка: 2–3 запрошені користувачі (їхні гаманці в `SERIES_ALLOWED_WALLETS`) проходять звичний сценарій на `lab.w3ir.io/login`. Оплати на staging вимкнені, кредити там тестові.

## Власний домен

Series Lab не перебирає чужі хости: для власного домену додайте до proxy блок за зразком `Caddyfile.staging`, задайте `SERIES_ALLOWED_HOSTS`, `AUTH_DOMAIN`, `AUTH_URI` і (для прийому оплат) `SOLANA_PAY_RECIPIENT` у `lab.env`. Перед відкриттям — `npm run backup` / `backup.sh` і перевірка: `/health`, вхід, тестовий переказ USDC (Solana), одна зі сторінок `/c/<slug>`.

## Користувач контейнера

Образ працює не від root, а як користувач `node` (**uid/gid 1000**). Леджер, `users/` і `render-log.jsonl` пишуться в том `/data` (на хості — `data-next` або `SERIES_LAB_DATA`). Зразок `docker-compose.yml` не монтує Sugar: сейф вимкнений, а відсутній `/opt/sugar` не має заважати старту.

Порожній каталог, який створює Docker, наслідує власника з образу. Каталог, який раніше наповнював root, процес у контейнері не зможе оновити.

Один раз на сервері, до перезапуску нового образу:

```bash
sudo chown -R 1000:1000 /opt/series-lab/data-next
```

`phase3.sh` робить цей `chown` сам після `chown` дерева на користувача хоста. Якщо дані лежать в іншій теці — та сама команда на неї. Опційний `/opt/sugar` змонтовано лише для читання: каталог має бути читабельним для uid 1000 (типово `755`).

## Відомі обмеження

**NFT-сейф.** Вебхук Helio, який запускав видачу NFT, прибрано, тож `src/platform/vault.mjs` і таблиця `nft_fulfillments` не мають тригера. Окрім того, `vault_token_mints` приймає відповідь RPC лише у вигляді списку, а стандартний `getTokenAccountsByOwner` повертає `{context, value: [...]}` — перевірка сейфу відхилятиме реальні відповіді (fail-closed). Якщо сейф знадобиться, це виправлення в одному рядку; рішення за вами.
