# Series Lab

> **English Overview (for Solana reviewers & international developers):**
> **Series Lab** (`series-lab`, v1.26.0, MIT) is a non-custodial local studio and CLI for creating, quality-checking, and launching generative NFT collections (**Lab → Studio → Release**). Live web app: [lab.w3ir.io](https://lab.w3ir.io) · Documentation site (EN/UA): [studio.w3ir.io](https://studio.w3ir.io).
> - **Verify tests locally:** `npm install && npm test` (**1060+ automated tests** in 165+ test files, including browser end-to-end runs in real Chrome) · `npm run ci`.
> - **Solana & Metaplex Core modules** (foundation for the standalone `solana-launch-kit` package): [`src/core-flow.mjs`](src/core-flow.mjs) (Metaplex Core Candy Machine pipeline: `release-init`, `upload`, `guards`, `mint`, `reveal`, `verify`), [`src/arweave-upload.mjs`](src/arweave-upload.mjs) (permanent Arweave storage via Irys), [`src/deploy-kit.mjs`](src/deploy-kit.mjs) & [`src/release-config.mjs`](src/release-config.mjs) (`cm-config.json` generation, devnet-first defaults, royalty configuration), [`src/candy-verify.mjs`](src/candy-verify.mjs) (read-only on-chain check of a deployed Candy Machine v3 / Core Candy Machine and its Candy Guard), [`src/allowlist.mjs`](src/allowlist.mjs) (Merkle allowlist for the Core Candy Guard `allowList` guard), [`src/marketplace-kit.mjs`](src/marketplace-kit.mjs) (Tensor / Magic Eden / OpenSea listing checklists, copy and banner/avatar sizes), [`src/compress.mjs`](src/compress.mjs) (optional, shrinks frames to Metaplex's recommended ≤ 1 MB), and [`src/imageqa.mjs`](src/imageqa.mjs) / [`src/checklist.mjs`](src/checklist.mjs) (automated collection QC).
> - **Non-custodial by design:** Private keys and seed phrases are never requested or stored by the server; all on-chain actions use local CLI keypairs or client-side Wallet Standard signing.

**Series Lab** від [W3IR](https://w3ir.io) — майстерня для генеративних NFT-серій і LoRA-датасетів: **Lab → Studio → Release**.

- **Версія**: `1.26.0` — нове: складання шарів у фоні з прогресом, «Зупинити» й продовженням з місця зупинки (лише шари й гібрид), ціна складання за кадри (етап `compose`, ≈ 3 кредити за 1000 кадрів), оцінка місця на диску перед складанням і ZIP, нова серія з нуля, мініатюри у Відборі, переписана Довідка з пошуком, чесна беззбитковість в Адмін → Економіка, аудит-хвилі F0–F4 ([FIX-PLAN](docs/FIX-PLAN.md)) та CI `.github/workflows/ci.yml`; з 1.20.0: правдива Довідка з розділом «Підтримка», `/terms/` і `/privacy/` на хості Lab, ID латиницею з транслітерацією, видалення риси й поле «хто» в Конструкторі, тираж N + 1 і префікс імені з назви серії в Експорті, живий баланс у шапці, відсутній архів це 404, а не 500, ціль 44 px на сенсорних екранах і класи замість інлайн-стилів, гібрид як явний сценарій і `series doctor --release`, підгонка шару PNG під обличчя на кадрі моделі (`layerAlign`), зсув шару на кадр, походження набору з шарами у Відборі, перевірка «архів збігається з пресетом» перед платною генерацією, чекліст «риси видно на кадрах» із підтвердженням автора, довідка по одному розділу, розбиття `server/index.mjs` (16 модулів маршрутів у `server/routes/`) і `server/ui/app.js` на модулі; з 1.12.0: проєкти (власні активи, кошик, перенесення наборів), позначка «створено ШІ» й підпис C2PA, CSP і власні бібліотеки замість CDN, гібридні шари «ШІ + ручні», вкладки `8 · Деплой` і `9 · Маркет`, Arweave (Irys) і шлях випуску `upload → guards → verify`, публічний хост lab.w3ir.io (вхід гаманцем, оплата USDC, бекапи) ([CHANGELOG](CHANGELOG.md) · [бачення](docs/PRODUCT.md))
- **Папка на диску**: `series-studio` · npm-пакет `series-lab` · ліцензія MIT
- **Розміщення розробки**: `127.0.0.1`. Ключі API не потрапляють у браузер; приватні ключі гаманців і сид-фрази майстерня не запитує й не зберігає.

> **Новачок?** Почніть з [посібника](docs/GUIDE.md) або вкладки **❓ Довідка**. З тієї ж вкладки відкриваються сторінки для автора на цьому ПК: http://127.0.0.1:5344/studio/docs/ (англійською `/studio/docs/en/`) — етапи, вкладки, основа, риси, експорт і короткий пресет. Окремий сайт для цього не потрібен. Вхід — лише гаманець (MetaMask / Coinbase / Phantom); сторінка `/login`.

Сервер розробки стоїть на `127.0.0.1` — це адреса процесу на ПК, не окремий продукт. Вхід, кредити, дані по гаманцю й адмін — повний режим (`SERIES_MODE=public` за замовчуванням). `SERIES_MODE=local` — теки репозиторію без акаунтів, лише loopback. Той самий сервер на хості — [docs/HOSTING.md](docs/HOSTING.md): що задати, що лишається на ПК (keypair, `series mint`, `series reveal`), і що https://studio.w3ir.io лишається статичним сайтом. Живий виклад цим репозиторієм не робиться.

---

## Що вміє

**пресет + seed** → унікальні детерміновані рецепти (DNA + промпти) → **базова картинка серії** (+ Vision Assist) → рендер у кілька потоків з живим прогресом або складання шарів PNG (на базу чи гібридно поверх кадрів ШІ) → **відбір** (keep/redo, AI Triage, версії) → **експорт** (перевірений архів, ERC-721 / Metaplex / Ordinals ZIP, CSV, Arweave через Irys, хеш походження, позначка «створено ШІ» в метаданих, вітрина, датасет LoRA) → **набір деплою** (типово Core Candy Machine; Sugar — застарілий; EVM: Thirdweb; Ordinals: інструкція) → на цьому ПК `release-init`, `upload`, `hidden`, `guards`, `mplx cm create`, `verify`, `series mint --keypair`, `series reveal --keypair` → **набір маркетплейсу** (продаж: Solana — Magic Eden і Tensor; EVM — OpenSea; Bitcoin — Ordinals). Майстерня ключ не бере. Розкриття EVM лишається в кабінеті Thirdweb.

**Страховка для грошей і файлів** (працює автоматично):

| Механізм | Що робить |
|---|---|
| Версії рендерів | Перегенерація не затирає оплачену картинку — попередня йде в `out/<набір>/versions/<N>/`, у Відборі її можна повернути. |
| Кошик | Видалення проєктів переносить їх у кошик проєктів, а заміна бази, шарів і трейтів — у `out/trash/` (відновлення: **Адмін → Ресурси**). У Відборі «Видалити» стирає кадр назавжди (другий клік), а «Прибрати з набору» лишає файл у версіях. |
| Денна межа витрат (локальний режим) | `SERIES_SPEND_CAP_USD` блокує запуск понад межу ще до виклику платного API. На публічному хості вимкнена. |
| Журнал витрат | Кожен платний виклик: `out/render-log.jsonl` у `SERIES_MODE=local`; у public — `data/render-log.jsonl` (спільний журнал сервера). |
| Автостоп batch | Після 5 помилок рушія поспіль решта черги не запускається. |
| DNA / оцінка | Пакетна генерація блокується при збіжній DNA; «Згенерувати» — лише після безкоштовної оцінки. |
| Захист API | Сервер відхиляє запити з інших сайтів (CSRF) і чужі `Host` (DNS rebinding). |
| Заголовки безпеки й CSP | Кожна відповідь має `nosniff`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, а по HTTPS `Strict-Transport-Security`. `Content-Security-Policy` типово лише в режимі звітів (`SERIES_CSP`, [docs/HOSTING.md](docs/HOSTING.md)). Код сторінок оплати й входу не береться зі сторонніх CDN. |
| Позначка «створено ШІ» | Експорт записує її в метадані PNG (`ai-disclosure.json` у ZIP); необов'язковий підпис C2PA робить `series c2pa` на вашому ПК ([docs/C2PA.md](docs/C2PA.md)). |

---

## Швидкий запуск

Вимоги: **Node ≥ 22.13**.

```bash
npm install
npm test
npm start       # http://127.0.0.1:5344/studio/  (або /login у public)
# Windows: start-lab.bat / stop-lab.bat · без браузера: npm run lab:serve
# зовнішнє тестування з ПК через тунель Cloudflare: npm run lab:tunnel (docs/HOSTING.md)
# власний бекап (леджер + дані гаманців) у backups/: npm run backup
```

**Спробувати без ключів:** двигун **mock** на «5 · Генерація». `SERIES_MODE=local` — без входу, лише для тек репо.

### Ключі та налаштування

Скопіюйте `.env.example` у `.env` і перезапустіть.

| Змінна | Призначення |
|---|---|
| `SERIES_MODE` | `public` (типово) — вхід гаманцем; `local` — без акаунтів, лише loopback |
| `AUTH_SESSION_SECRET`, `ADMIN_WALLETS`, `TEAM_WALLETS` | Сесія, адміни й командні гаманці. Якщо `ADMIN_WALLETS` / `TEAM_WALLETS` не задані — лишаються типові адреси; заданий список їх замінює |
| `FAL_KEY`, `REPLICATE_API_TOKEN`, `OPENAI_API_KEY`, `STABILITY_API_KEY`, `RUNWARE_API_KEY`, `POLLINATIONS_API_KEY` | Хмарні рушії |
| `COMFYUI_URL`, `A1111_URL`, `LOCAL_GPU_CREDIT_COST` | Local GPU на ПК; у public — плата підтримки Lab (кр/кадр) |
| `ANTHROPIC_API_KEY` | Vision Assist / AI Triage через Claude (опційно) |
| `ANTHROPIC_MODEL` | Модель Claude для Vision Assist і AI-критика (типово `claude-sonnet-5-5`) |
| `IRYS_MAX_PRICE_SOL` | Ліміт ціни серверного завантаження в Arweave, SOL (0.05); вище — відмова до оплати, нестача на Irys поповнюється з гаманця |
| `IRYS_PRIVATE_KEY` | Серверна кнопка Arweave в Експорті (окремий гаманець з малим балансом). Для випуску краще `series upload --keypair` — ключ лишається на ПК |
| `IRYS_NETWORK` | Мережа Irys для CLI-завантаження випуску: `mainnet` (типово) або `devnet` (репетиція за тестові SOL; те саме, що прапорець `--devnet`) |
| `SERIES_TELEGRAM_BOT_TOKEN`, `SERIES_TELEGRAM_CHAT_ID` | Сповіщення від імені Series Lab |
| `SOLANA_PAY_RECIPIENT` (+ `SOLANA_RPC_URL`) | Поповнення кредитів: USDC у Solana переказом напряму, без посередника; публічна адреса-отримувач, ключ не потрібен |
| `RESOURCE_COVER_DAYS`, `RESOURCE_LIABILITY_SHARE`, `RESOURCE_MIN_USD`, `RESOURCE_BALANCE_STALE_DAYS`, `RESOURCE_ALERT_REPEAT_HOURS` | Рекомендований баланс по провайдерах (Адмін → Ресурси): дні покриття (14), частка вартості вже виданих кредитів у резерві (0,25), мінімум на провайдера ($5), днів до застарілого ручного балансу (14) |
| `DECISION_START`, `DECISION_DAYS`, `DECISION_TARGET_PAYERS`, `DECISION_TARGET_REPEAT` | Правило рішення про розвиток (типово 90 днів від 2026-10-10, 10 зовнішніх платників, 2 повторні): картка в Адмін → Економіка й тижневий звіт у Telegram |
| `HOSTING_MONTHLY_USD`, `SAAS_MONTHLY_USD`, `PAYMENT_FEE_PCT`, `FX_FEE_PCT`, `RESOURCE_FX_PCT` | Адмін → Економіка (накладні + комісії; див. [docs/ECONOMY.md](docs/ECONOMY.md)) |
| `STAGE_*`, `DEPLOY_*`, `MARKETPLACE_IMAGE_SIZES`, `PREFLIGHT_MAX_IMAGE_BYTES` | Ціна етапів, оцінка деплою, розміри майданчиків, стеля файлу — [docs/PRODUCT.md](docs/PRODUCT.md) |
| `SERIES_DATA_DIR`, `AUTH_COOKIE_INSECURE` | Каталог даних; прапорець для входу по http (лише тест) |
| `COMFYUI_ENABLED`, `A1111_ENABLED`, `MOCK_ENABLED` | Увімкнути локальні рушії й mock |
| `WELCOME_CREDITS`, `EARLY_WELCOME_LIMIT`, `GENERATION_RATE_LIMIT_PER_MINUTE` | Разові вітальні кредити (типово 20) і ліміт перших. Денної безкоштовної стелі немає. Гаманець без оплати і без гранту — до 10 генерацій на хвилину; оплата або грант цю стелю знімає |
| `CONTENT_SAFETY_ENABLED`, `MODERATION_API_ENABLED` | Фільтр вмісту й зовнішня модерація |
| `SOLANA_PAY_USDC_MINT`, `SOLANA_PAY_COMMITMENT` | Mint USDC і рівень підтвердження (типово mainnet; міняти лише для тесту) |
| `TUNNEL_HOST`, `TUNNEL_NAME`, `TUNNEL_PORT`, `TUNNEL_WELCOME_REQUIRE_BALANCE` | Зовнішнє тестування через тунель (`npm run lab:tunnel`, [docs/HOSTING.md](docs/HOSTING.md)) |
| `HOLDER_SYNC_INTERVAL_SECONDS`, `SUGAR_PROJECT_PATH` | Синхронізація власників і шлях до проєкту Sugar |
| `PUBLIC_COLLECTIONS_SINCE` | Дата, раніше якої колекції не показуються на `/c/<назва>` і в галереї (типово `2026-10-04T00:00:00Z`): лише зображення, створені в Series Lab; старі колекції з попередньої платформи лишаються на диску, але не віддаються |
| `PROJECTS_FREE` | Безкоштовних проєктів-колекцій на гаманець (типово `3`): далі кожен новий коштує `PROJECT_EXTRA_CREDITS` разово |
| `PROJECT_EXTRA_CREDITS` | Ціна нового проєкту понад безкоштовні, кредити (типово `30`; `0` вимикає плату; адміни без ліміту) |
| `WALLET_DISK_QUOTA_MB` | Ліміт диска на гаманець, МБ (типово `2048`; `0` вимикає; адміни без ліміту). Рахуються базові картинки, шари, набори кадрів, бандли й кошик |
| `PRESET_MAX_SIZE` | Макс. NFT в одній серії (типово `10000`; `0` вимикає) |
| `PRESET_MAX_TRAITS` | Макс. трейтів у пресеті (типово `40`) |
| `PRESET_MAX_OPTIONS` | Макс. опцій в одному трейті (типово `200`) |
| `PRESET_MAX_BYTES` | Макс. розмір файлу пресету, байт (типово `1048576`)
| `SERIES_CSP` | Content-Security-Policy: `report` (типово: лише звіти порушень у журнал), `enforce` (блокує), `off`; див. docs/HOSTING.md |
| `SERIES_SPEND_CAP_USD` | Денна межа витрат, $ (або `off`); на публічному хості типово `off` |
| `SERIES_MAX_CONSECUTIVE_FAILURES` | Автостоп batch (5) |
| `SERIES_TRASH_DAYS` | Кошик, включно з видаленими проєктами (30 днів; 0 = не чистити); чиститься при старті і раз на добу |
| `PORT`, `HOST`, `SERIES_ALLOWED_HOSTS` | Адреса сервера / Host allowlist |

---

## Етапи майстерні

| # | Вкладка | Що робите |
|---|---|---|
| 1 | **Огляд** | Назва, ID, кількість, seed → «Почати серію». У шляху новачка «Спін-оф» і «Зберегти пресет» сховані; «Далі» зберігає змінену серію і лише попереджає, якщо ID новий поверх уже відкритого власного проєкту. Сценарій: гібрид (типовий), лише ШІ або лише шари. Рушій і сила у згорнутому «Додатково»; Генерація їх підхоплює. Рекомендація гібриду — Kontext і 0,35, кнопкою; типове 0,45 саме не змінюється. |
| 2 | **Основа** | Головна базова картинка (рядок, чи призначено головну); 🤖 Vision Assist. |
| 3 | **Конструктор** | Шість кроків: старт (шаблон або пак), варіанти рис (і PNG-шари з перевіркою покриття), що змінюється, єдиний стиль, перегляд промпту для рушія, перевірити й зберегти («Далі» записує незбережене). У «Лише шари PNG» картка шарів стоїть вище, блоки «Що змінюється» і «Єдиний стиль» згорнуті. |
| 4 | **Рецепти** | Три кроки: «Зібрати тексти», список і правка номера, рідкість. «Далі · Генерація» збирає тексти, якщо архів відсутній або застарів. «Додатково»: diff зерна, порівняння архівів, хвилі. |
| 5 | **Генерація** | «Пілот (N) — порахувати» (типово 5 кадрів, не більше розміру серії) → оцінка → генерація. Без зібраних рецептів — плашка з переходом на «4». У шляху новачка повний список рушія схований, лишається перемикач mock (0 кр) / робочий рушій, а кнопки читаються «1. Порахувати вартість» → «2. Згенерувати». |
| 6 | **Відбір** | ✓ / ↻, «Позначити всі без мітки як Лишити», «Далі · Експорт». У шляху новачка лишається одна кнопка «Перегенерувати відхилені». «Видалити» стирає кадр назавжди (другий клік; кошик лише для проєктів), «Прибрати з набору» лишає файл у версіях. |
| 7 | **Експорт** | Спершу «Перевірити чекліст», потім «Зібрати ZIP». У шляху новачка це єдина платна кнопка ZIP: картка «Архів випуску» схована. Метадані за обраним профілем. |
| 8 | **Деплой** | Спершу форма й «Зібрати набір деплою», під нею картка команд для цього ПК. Типово Solana (Core Candy Machine, спочатку devnet). Sugar — пункт «застарілий». Підказка про окремий ключ, готові команди (копіювання): `series doctor --release`, `series hidden` після upload, `series guards`. Файл ключа не читається. У шляху новачка порадник запуску прихований. |
| 9 | **Маркет** | «Зібрати набір маркетплейсу». Solana: Magic Eden і Tensor. EVM: OpenSea. Bitcoin: Ordinals. |
| — | **Адмін** | **Система** (тривоги, пам'ять, диск, бекапи, запити), Ресурси, **Економіка**, статистика, помилки — лише адмін-гаманець. |
| — | **Довідка** | Путівник, швидкий старт, словник, FAQ. |

На опціях — підказки при наведенні. Інтерфейс uk / en.

---

## CLI (`bin/series.mjs`)

```bash
node bin/series.mjs doctor
node bin/series.mjs doctor --release --keypair deployer.json
node bin/series.mjs engines
node bin/series.mjs validate presets/demo-series.json
node bin/series.mjs build presets/demo-series.json -o out/demo-archive.json
node bin/series.mjs diff-seed presets/demo-series.json
node bin/series.mjs render presets/demo-series.json --engine mock --limit 5
node bin/series.mjs triage out/mock-s0.45 --provider heuristic --apply
node bin/series.mjs provenance out/fal-s0.45 -o out/provenance.json
node bin/series.mjs dataset out/demo-archive.json --images out/fal-s0.45 --trigger my_hero -o out/dataset.zip
node bin/series.mjs upscale out/fal-s0.45            # результат в out/fal-s0.45-2x, оригінали не чіпає
node bin/series.mjs repair-png out/pollinations-s0.45 --dry-run
node bin/series.mjs c2pa out/fal-s0.45 --cert signer-chain.pem --key signer-key.pem
node bin/series.mjs pin out/fal-s0.45 --dry-run
node bin/series.mjs release-init out/demo-archive.json -o release.json --creator <адреса> --price 0.2
node bin/series.mjs upload <тека-набору> --keypair deployer.json --max-price 1
node bin/series.mjs upload <тека-набору> --keypair deployer.json --devnet   # репетиція за тестові SOL, посилання тимчасові
node bin/series.mjs guards release.json -o guard-config.json
node bin/series.mjs guards release.json --allowlist wallets.txt
node bin/series.mjs hidden <тека-набору> --uri <посилання-на-hidden.json>
node bin/series.mjs mint release.json --keypair minter.json
node bin/series.mjs reveal <тека-набору> --keypair creator.json
node bin/series.mjs compose out/demo-archive.json --layers layers --base input/primary.png -o out/layers
node bin/series.mjs compose out/demo-archive.json --layers layers --over out/fal-s0.35 --only hat,scarf
node bin/series.mjs compose out/demo-archive.json --layers layers --over out/fal-s0.35 --base input/primary.png   # риси з layerAlign підганяються під кадр
node bin/series.mjs compose out/demo-archive.json --layers layers --base input/primary.png --preview 7 -o out/preview-7.png
node bin/series.mjs verify release.json
node bin/series.mjs notify "Готово"
node bin/series.mjs manifest out/demo-archive.json --profile opensea
node bin/series.mjs showcase out/demo-archive.json -o out/showcase.html
node bin/series.mjs release-config out/demo-archive.json --profile magiceden -o out/cm-config.json
# --legacy пише застарілий Sugar у файл з -o (типово sugar.json); без прапорця — Core Candy Machine
```

---

## Структура

| Шлях | Призначення |
|---|---|
| `presets/` | Пресети серій |
| `libraries/traits/` | Паки рис |
| `templates/` | Шаблони пресетів і ComfyUI |
| `input/` | Базові картинки |
| `out/` | Архіви, набори, `versions/`, `trash/`, бандли; у local ще `render-log.jsonl` |
| `data/` | Леджер, дані гаманців і (у public) `render-log.jsonl` (gitignored) |
| `workspace/` | Автозбереження UI |
| `src/` | Ядро + `platform/` (вхід, кредити) |
| `server/` | HTTP, `/login`, guard; `routes/` (`admin`, `kits`, `review`, `export`, `generate`, `base`, `projects`, `presets`, `recipes`, `layers`, `versions-trash`, `credits`, `platform`, `storage`, `archives`, `tools`); Studio UI: `ui/app.js` (стан, `boot()`) і модулі вкладок `ui/app-*.js` |
| `deploy/series-lab/` | Staging / бекап (за командою хостингу) |
| `.github/workflows/` | `ci.yml` (`npm run ci` на PR/push), `health.yml`, `deploy-site.yml` |
| `bin/series.mjs` | CLI |
| `scripts/` | Перевірки документів, збір сайту, `build-vendor.mjs` (бібліотеки для браузера) |
| `server/ui/vendor/` | Зібрані з наших залежностей `solana-tx.js` і `evm-address.js` (`npm run vendor`) |
| `test/` | Автотести (`npm test`; `npm run coverage` — з порогом покриття `src/`; `npm run test:repeat` — пошук нестабільних) |
| `docs/` | Документація, індекс [docs/README.md](docs/README.md) |

---

## Документація

- [docs/PRODUCT.md](docs/PRODUCT.md) — бачення: місія, етапи, економіка, що поза продуктом
- [docs/QUALITY-REVIEW.md](docs/QUALITY-REVIEW.md) — огляд якості після запитів #1–#9
- [docs/RECOMMENDATIONS.md](docs/RECOMMENDATIONS.md) — план і поточний статус пунктів R1–R21
- [docs/GUIDE.md](docs/GUIDE.md) — початківцям
- [docs/ENGINES.md](docs/ENGINES.md) — вибір рушія, сили референсу й бази за живими тестами
- [docs/C2PA.md](docs/C2PA.md) — маркування ШІ-зображень (ст. 50 AI Act): що зроблено, що ні
- [docs/README.md](docs/README.md) — індекс
- [docs/ECONOMY.md](docs/ECONOMY.md) — кредити, маржа, хостинг, обмін crypto→USD
- [docs/ROADMAP.md](docs/ROADMAP.md) · [CHANGELOG.md](CHANGELOG.md)
- [docs/HOSTING.md](docs/HOSTING.md) — перенос процесу майстерні на хост (чекліст; живий деплой не входить)
- [docs/DEPLOY.md](docs/DEPLOY.md) — https://studio.w3ir.io (статичний сайт, без API майстерні)
- [docs/STANDALONE.md](docs/STANDALONE.md) · [docs/DEPLOY-PLATFORM.md](docs/DEPLOY-PLATFORM.md) — окремий продукт і розгортання

Термінологія: **базова картинка(и) серії**; `primary` = головна базова. Мінт Solana Core — `series mint` на цьому ПК. Продаж — на майданчику. Розкриття EVM — кабінет Thirdweb.

## Ліцензія

MIT © 2026 W3IR
