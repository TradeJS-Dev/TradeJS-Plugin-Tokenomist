# @tradejs/plugin-tokenomist

[English](README.md)

Плагин показывает, какие разовые разблокировки токенов были известны в момент решения. Использует [Token List v5](https://docs.tokenomist.ai/api-documents/token-list/v5) и [Unlock Events v5](https://docs.tokenomist.ai/api-documents/unlock-events/v5). Разблокировка даёт возможность распоряжаться токенами. Продажа требует отдельного подтверждения.

В первой версии доступны `ARBUSDT` (`arbitrum`) и `OPUSDT` (`optimism`) с 13 декабря 2026 года, 21:00 UTC. При сборе плагин сверяет идентификаторы и обозначения токенов со справочником. Для других инструментов возвращается `unmapped`. Данные в режиме `observe` доступны для анализа в `decision.inputs['tokenomist.cliffUnlocks'].values` и не влияют на сигналы и заявки.

| Поле                     | Что оно показывает                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `hoursToNextUnlock`      | Число часов до ближайшего известного события за следующие семь суток. Если событий нет, значение равно `null`       |
| `unlock7dTokens`         | Общий объём в токенах. При полном покрытии пустого окна равен нулю                                                  |
| `teamAndPrivateSharePct` | Доля команды, основателей и частных инвесторов в процентах. При неизвестной разбивке или нулевой сумме равна `null` |

В расчёт входят события строго после момента решения и до конца седьмых суток включительно. Расписание устаревает через 24 часа после проверки. При расхождении сумм или неизвестной категории плагин сохраняет общий объём и ставит статус `partial`. Оценки в долларах исключены. Для расчёта доли от оборотного предложения потребуется отдельный источник.

## Сборка и подключение

Нужны Node.js 24 и Yarn 4. Для сборки достаточно зависимостей из npm. Для импорта и воспроизведения нужна сборка [TradeJS](https://github.com/TradeJS-Dev/TradeJS) с поставщиками данных версии 1 и поддержкой расписаний по ADR 0011. В версии 3.1.30 этих возможностей ещё нет.

```sh
corepack enable
yarn install --immutable
yarn checks
yarn pack -o tradejs-plugin-tokenomist-0.1.0.tgz
```

Установите архив в тестовом Project командой `yarn add file:../tradejs-plugin-tokenomist/tradejs-plugin-tokenomist-0.1.0.tgz`. Добавьте `'@tradejs/plugin-tokenomist'` в `dataProviders` файла `tradejs.config.ts`. Импортируйте `observeInputs` из пакета и укажите `dataInputs: observeInputs` в привязке свечной стратегии.

## Сбор из Project

Нужна PostgreSQL. Передайте `TRADEJS_DATA_TOKENOMIST_API_KEY` только процессу сбора. Перед запуском проверьте доступные даты, права на хранение архива и лимит запросов. Пример расходует кредиты API. Восьмидневный диапазон даёт запас для расчёта следующих семи суток.

```sh
from=$(node -p 'Date.now()')
to=$((from + 8 * 86400000 + 1))
yarn exec tradejs data:sync --dataset tokenomist.cliffUnlocks --subjects arbitrum --from "$from" --to "$to" --maxRequests 5
yarn exec tradejs data:coverage --dataset tokenomist.cliffUnlocks --subjects arbitrum --from "$from" --to "$to"
```

- Для одной страницы нужны два запроса с учётом справочника. Если страниц несколько, плагин читает их дважды и при изменении состава один раз повторяет обход в пределах бюджета. Сбой сохраняет прежний снимок.
- `planCollection(symbols, asOf)` возвращает задания и неизвестные тикеры. `planRefresh(asOf, {from, to}, {full, near})` принимает время последних успешных проверок в миллисекундах UTC. Функция предлагает полное обновление раз в сутки и проверку ближайшей недели каждые шесть часов. Автоматического запуска нет.
- Права на прошлые и будущие даты задаются отдельно через `historyDays` и `futureDays` от полуночи UTC. При смене прав увеличьте `accessVersion`, даже если лимит кредитов остался тем же. В `--params` и `createObserveInputs(options)` используйте одинаковые параметры, например `{"accessVersion":2,"historyDays":0,"futureDays":30}`.
- Для повтора закрепите `snapshot` из отчёта. Снятие события означает его отсутствие в проверенном окне при прежних правах и фильтрах. Оно не подтверждает публичную отмену эмитентом. `data:backfill` помечает восстановленную историю как `reconstructed`. Она доступна только с `diagnostic: true`.

## Интеграционный тест

Запускайте из Project с подключением к тестовой PostgreSQL в `.env`. Тест использует временные таблицы, подменяет HTTP и сверяет типы с собранным фреймворком.

```sh
export TRADEJS_FRAMEWORK_REPOSITORY_ROOT=/path/to/TradeJS
node --env-file=.env --test ../tradejs-plugin-tokenomist/test/archive.integration.mjs
```

## Лицензия

[MIT](LICENSE).
