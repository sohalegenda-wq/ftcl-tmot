# FTCL TMOT

Telegram bot for club rosters, match protocols, fixtures and league statistics.

## Cloudflare deployment

- Worker: `ftcl-tmot`
- D1 database: `ftcl-tmot-db`
- D1 binding: `DB`
- Webhook path: `/telegram/webhook`
- Health endpoint: `/health`

The production D1 database is provisioned with 20 editable club slots and tables for players, matches, match statistics and fixtures.

## Required Telegram setup

1. In Cloudflare Dashboard, open Workers & Pages → `ftcl-tmot` → Settings → Variables and Secrets.
2. Add a **secret** named `BOT_TOKEN` with the token from BotFather. Never commit the token to GitHub.
3. The `ADMIN_IDS` variable is configured for Telegram IDs `5728363870` and `8704961764`. Update it in Worker variables if the league administrators differ.
4. Register the webhook by opening this Telegram API URL after replacing `<BOT_TOKEN>` with the actual bot token:

```
https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=https://ftcl-tmot.damal-mas123456789.workers.dev/telegram/webhook
```

5. Open the bot in Telegram and send `/start`.

## Admin commands

- `/clubset ID | Название`
- `/playeradd ID клуба | Имя | Позиция | Рейтинг | Стоимость`
- `/playeredit ID клуба | Старое имя | Новое имя | Позиция | Рейтинг | Стоимость`
- `/playertransfer ID клуба | Имя | Новый ID клуба`
- `/playerdelete ID клуба | Имя`
- `/fixtureadd Тур | ID дома | ID гостей | Дата/время`
- `/tour [номер]`
- `/pending`

## Match protocol

Send the complete text protocol. The parser reads the match header, score, goal summary and individual player lines. A protocol with mismatches is marked for correction and cannot be approved. Approved matches update player statistics and fixture results.

## Tests

Run `npm test`.
