import { parseMatchProtocol } from "./parser.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8" },
});

function isAdmin(env, userId) {
  return (env.ADMIN_IDS || "").split(",").map((id) => id.trim()).filter(Boolean).includes(String(userId));
}

async function telegram(env, method, payload) {
  const response = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.description || "Telegram API request failed");
  return result.result;
}

function mainKeyboard(admin) {
  const rows = [
    [{ text: "Состав тура", callback_data: "tour" }, { text: "Клубы", callback_data: "clubs" }],
    [{ text: "Статистика", callback_data: "stats" }, { text: "Отправить протокол", callback_data: "protocol" }],
  ];
  if (admin) rows.push([{ text: "Админ-панель", callback_data: "admin" }]);
  return { inline_keyboard: rows };
}

async function send(env, chatId, text, replyMarkup) {
  return telegram(env, "sendMessage", {
    chat_id: chatId,
    text,
    reply_markup: replyMarkup,
    disable_web_page_preview: true,
  });
}

async function showClubs(env, chatId) {
  const result = await env.DB.prepare(
    "SELECT c.id, c.name, COUNT(p.id) AS players FROM clubs c LEFT JOIN players p ON p.club_id = c.id GROUP BY c.id ORDER BY c.id"
  ).all();
  const buttons = result.results.map((club) => [{ text: club.name + " · " + club.players, callback_data: "club:" + club.id }]);
  buttons.push([{ text: "В меню", callback_data: "home" }]);
  await send(env, chatId, "КЛУБЫ\n\nВыбери клуб.", { inline_keyboard: buttons });
}

async function showClub(env, chatId, clubId) {
  const club = await env.DB.prepare("SELECT id, name FROM clubs WHERE id = ?").bind(clubId).first();
  if (!club) return send(env, chatId, "Клуб не найден.");
  const players = await env.DB.prepare(
    "SELECT p.name, p.position, p.rating, p.market_value, COALESCE(SUM(s.goals),0) goals, COALESCE(SUM(s.assists),0) assists " +
    "FROM players p LEFT JOIN match_player_stats s ON s.player_id = p.id LEFT JOIN matches m ON m.id = s.match_id AND m.status = 'approved' " +
    "WHERE p.club_id = ? GROUP BY p.id ORDER BY p.name"
  ).bind(clubId).all();
  const lines = players.results.map((p) =>
    p.name + " · " + (p.position || "—") + " · Рейт " + p.rating + " · $" + p.market_value +
    " · Г " + p.goals + " · А " + p.assists
  );
  await send(env, chatId, club.name + "\n\n" + (lines.length ? lines.join("\n") : "Состав пока пуст."), {
    inline_keyboard: [[{ text: "Назад к клубам", callback_data: "clubs" }], [{ text: "В меню", callback_data: "home" }]],
  });
}

async function showStats(env, chatId) {
  const sections = [
    ["БОМБАРДИРЫ", "goals"],
    ["АССИСТЕНТЫ", "assists"],
    ["ОТБОРЫ", "tackles"],
    ["СЕЙВЫ", "saves"],
  ];
  const output = [];
  for (const [title, field] of sections) {
    const rows = await env.DB.prepare(
      "SELECT p.name, c.name club, SUM(s." + field + ") total FROM match_player_stats s " +
      "JOIN matches m ON m.id=s.match_id AND m.status='approved' JOIN players p ON p.id=s.player_id " +
      "JOIN clubs c ON c.id=p.club_id GROUP BY p.id ORDER BY total DESC, p.name LIMIT 5"
    ).all();
    output.push(title);
    output.push(...rows.results.map((row, i) => (i + 1) + ". " + row.name + " (" + row.club + ") — " + row.total));
    if (!rows.results.length) output.push("Пока нет данных.");
    output.push("");
  }
  const expensive = await env.DB.prepare(
    "SELECT p.name, c.name club, p.market_value value FROM players p JOIN clubs c ON c.id=p.club_id ORDER BY p.market_value DESC LIMIT 5"
  ).all();
  output.push("САМЫЕ ДОРОГИЕ ИГРОКИ");
  output.push(...expensive.results.map((p, i) => (i + 1) + ". " + p.name + " (" + p.club + ") — $" + p.value));
  const clubs = await env.DB.prepare(
    "SELECT c.name, COALESCE(SUM(p.market_value),0) value FROM clubs c LEFT JOIN players p ON p.club_id=c.id GROUP BY c.id ORDER BY value DESC LIMIT 5"
  ).all();
  output.push("", "САМЫЕ ДОРОГИЕ КЛУБЫ");
  output.push(...clubs.results.map((c, i) => (i + 1) + ". " + c.name + " — $" + c.value));
  await send(env, chatId, output.join("\n"), { inline_keyboard: [[{ text: "В меню", callback_data: "home" }]] });
}

async function showAdmin(env, chatId) {
  await send(env, chatId,
    "АДМИН-ПАНЕЛЬ\n\n" +
    "/clubset ID Название — переименовать клуб\n" +
    "/playeradd ID Имя | Позиция | Рейтинг | Стоимость — добавить игрока\n" +
    "/playeredit ID Имя | Позиция | Рейтинг | Стоимость — изменить игрока\n" +
    "/playertransfer ID Имя | Новый ID клуба — перевести игрока\n" +
    "Отправь полный протокол матча, чтобы создать заявку на обновление статистики.\n\n" +
    "Результаты попадают в общую статистику только после подтверждения.",
    { inline_keyboard: [[{ text: "В меню", callback_data: "home" }]] }
  );
}

function formatPreview(parsed) {
  const lines = [
    "ПРОТОКОЛ РАСПОЗНАН",
    parsed.home + " " + parsed.homeScore + ":" + parsed.awayScore + " " + parsed.away,
    "",
    "Голы: " + parsed.players.reduce((sum, p) => sum + p.goals, 0),
    "Ассисты: " + parsed.players.reduce((sum, p) => sum + p.assists, 0),
    "Отборы: " + parsed.players.reduce((sum, p) => sum + p.tackles, 0),
    "Сейвы: " + parsed.players.reduce((sum, p) => sum + p.saves, 0),
    "Игроков распознано: " + parsed.players.length,
  ];
  if (parsed.warnings.length) lines.push("", "ПРОВЕРИТЬ:", ...parsed.warnings.map((warning) => "• " + warning));
  return lines.join("\n");
}

async function submitProtocol(env, message) {
  let parsed;
  try {
    parsed = parseMatchProtocol(message.text);
  } catch (error) {
    return send(env, message.chat.id, "Не удалось обработать протокол.\n" + error.message);
  }

  const home = await env.DB.prepare("SELECT id FROM clubs WHERE lower(name)=lower(?)").bind(parsed.home).first();
  const away = await env.DB.prepare("SELECT id FROM clubs WHERE lower(name)=lower(?)").bind(parsed.away).first();
  if (!home || !away) {
    return send(env, message.chat.id,
      "Команды из протокола не найдены в базе.\n" +
      "Домашняя: " + (home ? "найдена" : "не найдена: " + parsed.home) + "\n" +
      "Гостевая: " + (away ? "найдена" : "не найдена: " + parsed.away) +
      "\nАдминистратор должен сначала настроить названия клубов."
    );
  }
  if (home.id === away.id) return send(env, message.chat.id, "В протоколе указана одна и та же команда дважды.");

  const result = await env.DB.prepare(
    "INSERT INTO matches (home_club_id, away_club_id, home_score, away_score, status, protocol, parsed_json, submitted_by) " +
    "VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)"
  ).bind(home.id, away.id, parsed.homeScore, parsed.awayScore, message.text, JSON.stringify(parsed), message.from.id).run();
  const matchId = result.meta.last_row_id;
  const admins = (env.ADMIN_IDS || "").split(",").map((id) => id.trim()).filter(Boolean);
  const keyboard = { inline_keyboard: [[
    { text: "Подтвердить", callback_data: "approve:" + matchId },
    { text: "Отклонить", callback_data: "reject:" + matchId },
  ]] };
  const preview = formatPreview(parsed) + "\n\nЗаявка №" + matchId + ".";
  await send(env, message.chat.id, preview + "\nОжидает подтверждения администратора.", parsed.warnings.length ? undefined : keyboard);
  if (admins.length) {
    const adminText = "НОВАЯ ЗАЯВКА №" + matchId + "\nОтправитель: " + message.from.id + "\n\n" + preview;
    for (const adminId of admins) await send(env, adminId, adminText, keyboard);
  }
}

async function approveMatch(env, chatId, matchId, approve) {
  const match = await env.DB.prepare("SELECT * FROM matches WHERE id = ?").bind(matchId).first();
  if (!match || match.status !== "pending") return send(env, chatId, "Заявка уже обработана или не найдена.");
  if (!approve) {
    await env.DB.prepare("UPDATE matches SET status='rejected' WHERE id=? AND status='pending'").bind(matchId).run();
    return send(env, chatId, "Заявка №" + matchId + " отклонена.");
  }

  const parsed = JSON.parse(match.parsed_json);
  const clubRows = await env.DB.prepare("SELECT id, name FROM clubs WHERE id IN (?, ?)").bind(match.home_club_id, match.away_club_id).all();
  const clubByName = new Map(clubRows.results.map((club) => [club.name.toLocaleLowerCase("ru-RU"), club.id]));
  const inserts = [];

  for (const player of parsed.players) {
    const clubId = clubByName.get(player.team.toLocaleLowerCase("ru-RU"));
    if (!clubId) throw new Error("Не найдена команда игрока " + player.name + ".");
    await env.DB.prepare(
      "INSERT INTO players (club_id, name, position, rating) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(club_id, name) DO UPDATE SET position=excluded.position, rating=excluded.rating"
    ).bind(clubId, player.name, player.position, player.rating).run();
    const stored = await env.DB.prepare("SELECT id FROM players WHERE club_id=? AND name=?").bind(clubId, player.name).first();
    inserts.push(env.DB.prepare(
      "INSERT OR IGNORE INTO match_player_stats (match_id, player_id, goals, assists, tackles, saves, rating, yellow_cards, red_cards) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(matchId, stored.id, player.goals, player.assists, player.tackles, player.saves, player.rating, player.yellowCards, player.redCards));
  }

  await env.DB.batch(inserts);
  await env.DB.prepare("UPDATE matches SET status='approved', approved_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").bind(matchId).run();
  await send(env, chatId, "Заявка №" + matchId + " подтверждена. Статистика обновлена.");
}

async function handleCallback(env, callback) {
  const chatId = callback.message.chat.id;
  const data = callback.data || "";
  await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
  if (data === "home") return send(env, chatId, "FTCL TMOT\n\nГлавное меню.", mainKeyboard(isAdmin(env, callback.from.id)));
  if (data === "clubs") return showClubs(env, chatId);
  if (data === "stats") return showStats(env, chatId);
  if (data === "tour") return send(env, chatId, "Состав тура пока не опубликован.", { inline_keyboard: [[{ text: "В меню", callback_data: "home" }]] });
  if (data === "protocol") return send(env, chatId, "Отправь следующим сообщением полный протокол матча текстом.");
  if (data === "admin") return isAdmin(env, callback.from.id) ? showAdmin(env, chatId) : send(env, chatId, "Нет доступа.");
  if (data.startsWith("club:")) return showClub(env, chatId, Number(data.slice(5)));
  if (data.startsWith("approve:") || data.startsWith("reject:")) {
    if (!isAdmin(env, callback.from.id)) return send(env, chatId, "Подтверждать результаты может только администратор.");
    const approve = data.startsWith("approve:");
    return approveMatch(env, chatId, Number(data.split(":")[1]), approve);
  }
}

async function handleMessage(env, message) {
  const text = message.text || "";
  if (!text) return;
  if (text.startsWith("/start")) {
    return send(env, message.chat.id, "FTCL TMOT\n\nУправление клубами, составами и статистикой лиги.", mainKeyboard(isAdmin(env, message.from.id)));
  }
  if (text === "/clubs") return showClubs(env, message.chat.id);
  if (text === "/stats") return showStats(env, message.chat.id);
  if (text.startsWith("/clubset")) {
    if (!isAdmin(env, message.from.id)) return send(env, message.chat.id, "Нет доступа.");
    const match = text.match(/^\/clubset\s+(\d+)\s+(.+)$/);
    if (!match) return send(env, message.chat.id, "Формат: /clubset ID Название");
    const result = await env.DB.prepare("UPDATE clubs SET name=? WHERE id=?").bind(match[2].trim(), Number(match[1])).run();
    return send(env, message.chat.id, result.meta.changes ? "Название клуба обновлено." : "Клуб с таким ID не найден.");
  }
  if (text.startsWith("/playeradd")) {
    if (!isAdmin(env, message.from.id)) return send(env, message.chat.id, "Нет доступа.");
    const parts = text.replace(/^\/playeradd\s*/, "").split("|").map((part) => part.trim());
    if (parts.length !== 4) return send(env, message.chat.id, "Формат: /playeradd ID Имя | Позиция | Рейтинг | Стоимость");
    const clubId = Number(parts[0].split(/\s+/)[0]);
    const name = parts[0].replace(/^\d+\s*/, "");
    const rating = Number(parts[2]);
    const value = Number(parts[3]);
    if (!clubId || !name || !Number.isFinite(rating) || !Number.isFinite(value)) return send(env, message.chat.id, "Проверь ID, имя, рейтинг и стоимость.");
    await env.DB.prepare("INSERT INTO players (club_id,name,position,rating,market_value) VALUES (?,?,?,?,?)")
      .bind(clubId, name, parts[1], rating, value).run();
    return send(env, message.chat.id, "Игрок добавлен.");
  }
  if (text.startsWith("/playeredit")) {
    if (!isAdmin(env, message.from.id)) return send(env, message.chat.id, "Нет доступа.");
    const parts = text.replace(/^\\/playeredit\\s*/, "").split("|").map((part) => part.trim());
    if (parts.length !== 4) return send(env, message.chat.id, "Формат: /playeredit ID Имя | Позиция | Рейтинг | Стоимость");
    const clubId = Number(parts[0].split(/\\s+/)[0]);
    const name = parts[0].replace(/^\\d+\\s*/, "");
    const result = await env.DB.prepare("UPDATE players SET position=?,rating=?,market_value=? WHERE club_id=? AND name=?")
      .bind(parts[1], Number(parts[2]), Number(parts[3]), clubId, name).run();
    return send(env, message.chat.id, result.meta.changes ? "Данные игрока обновлены." : "Игрок не найден.");
  }
  if (text.startsWith("/playertransfer")) {
    if (!isAdmin(env, message.from.id)) return send(env, message.chat.id, "Нет доступа.");
    const parts = text.replace(/^\\/playertransfer\\s*/, "").split("|").map((part) => part.trim());
    if (parts.length !== 2) return send(env, message.chat.id, "Формат: /playertransfer ID Имя | Новый ID клуба");
    const identity = parts[0].match(/^(\\d+)\\s+(.+)$/);
    const fromClub = Number(identity?.[1]);
    const name = identity?.[2]?.trim();
    const toClub = Number(parts[1]);
    if (!fromClub || !toClub || !name) return send(env, message.chat.id, "Проверь ID клубов и имя игрока.");
    const destination = await env.DB.prepare("SELECT id FROM clubs WHERE id=?").bind(toClub).first();
    if (!destination) return send(env, message.chat.id, "Клуб назначения не найден.");
    const player = await env.DB.prepare("SELECT id FROM players WHERE club_id=? AND name=?").bind(fromClub, name).first();
    if (!player) return send(env, message.chat.id, "Игрок не найден в исходном клубе.");
    const duplicate = await env.DB.prepare("SELECT id FROM players WHERE club_id=? AND name=?").bind(toClub, name).first();
    if (duplicate) return send(env, message.chat.id, "В клубе назначения уже есть игрок с таким именем.");
    await env.DB.prepare("UPDATE players SET club_id=? WHERE id=?").bind(toClub, player.id).run();
    return send(env, message.chat.id, "Игрок переведён. Его прежняя статистика сохранена.");
  }
  if (text.startsWith("/")) return send(env, message.chat.id, "Команда не распознана.");
  return submitProtocol(env, message);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") return json({ ok: true, service: "ftcl-tmot" });
    if (request.method !== "POST" || url.pathname !== "/telegram/webhook") return new Response("Not found", { status: 404 });
    if (!env.BOT_TOKEN || !env.DB) return json({ error: "Worker is not configured" }, 503);
    if (env.WEBHOOK_SECRET && request.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET) {
      return new Response("Unauthorized", { status: 401 });
    }
    let update;
    try {
      update = await request.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }
    try {
      if (update.callback_query) await handleCallback(env, update.callback_query);
      else if (update.message) await handleMessage(env, update.message);
      return json({ ok: true });
    } catch (error) {
      console.error(JSON.stringify({ event: "telegram_update_failed", message: error.message }));
      const chatId = update.message?.chat?.id || update.callback_query?.message?.chat?.id;
      if (chatId) {
        try { await send(env, chatId, "Ошибка обработки. Проверь данные и попробуй ещё раз."); } catch {}
      }
      return json({ ok: false }, 500);
    }
  },
};
