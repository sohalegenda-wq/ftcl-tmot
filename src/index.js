import { parseMatchProtocol } from "./parser.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8" },
});
const splitArgs = (value) => value.split("|").map((part) => part.trim());
const asNumber = (value) => Number.isFinite(Number(value)) ? Number(value) : null;

function isAdmin(env, userId) {
  return (env.ADMIN_IDS || "").split(",").map((id) => id.trim()).filter(Boolean).includes(String(userId));
}
async function tg(env, method, payload) {
  const response = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/" + method, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.description || "Telegram API error");
  return data.result;
}
async function send(env, chatId, text, keyboard) {
  const payload = { chat_id: chatId, text: String(text).slice(0, 4000), disable_web_page_preview: true };
  if (keyboard) payload.reply_markup = keyboard;
  return tg(env, "sendMessage", payload);
}
const back = (callback = "home", label = "В меню") => ({ inline_keyboard: [[{ text: label, callback_data: callback }]] });
function menu(env, userId) {
  const rows = [
    [{ text: "Состав тура", callback_data: "tour" }, { text: "Клубы", callback_data: "clubs" }],
    [{ text: "Статистика", callback_data: "stats" }, { text: "Отправить протокол", callback_data: "protocol" }],
  ];
  if (isAdmin(env, userId)) rows.push([{ text: "Админ-панель", callback_data: "admin" }]);
  return { inline_keyboard: rows };
}
async function showClubs(env, chatId) {
  const { results } = await env.DB.prepare(
    "SELECT c.id,c.name,COUNT(p.id) players FROM clubs c LEFT JOIN players p ON p.club_id=c.id GROUP BY c.id ORDER BY c.id"
  ).all();
  const rows = results.map((c) => [{ text: c.name + " · " + c.players, callback_data: "club:" + c.id }]);
  rows.push([{ text: "В меню", callback_data: "home" }]);
  return send(env, chatId, "КЛУБЫ\nВыбери клуб.", { inline_keyboard: rows });
}
async function showClub(env, chatId, id) {
  const club = await env.DB.prepare("SELECT id,name FROM clubs WHERE id=?").bind(id).first();
  if (!club) return send(env, chatId, "Клуб не найден.", back("clubs", "К клубам"));
  const { results } = await env.DB.prepare(
    "SELECT p.id,p.name,p.position,p.rating,p.market_value,COALESCE(SUM(s.goals),0) goals," +
    "COALESCE(SUM(s.assists),0) assists,COALESCE(SUM(s.tackles),0) tackles,COALESCE(SUM(s.saves),0) saves " +
    "FROM players p LEFT JOIN match_player_stats s ON s.player_id=p.id " +
    "LEFT JOIN matches m ON m.id=s.match_id AND m.status='approved' WHERE p.club_id=? GROUP BY p.id ORDER BY p.name"
  ).bind(id).all();
  const lines = results.map((p) => p.name + " (" + (p.position || "—") + ") · Рейт " + p.rating +
    " · $" + p.market_value + " · Г " + p.goals + " · А " + p.assists +
    " · Отб " + p.tackles + " · Сейвы " + p.saves);
  return send(env, chatId, club.name + "\n\n" + (lines.join("\n") || "Состав пока пуст."),
    { inline_keyboard: [[{ text: "Назад к клубам", callback_data: "clubs" }], [{ text: "В меню", callback_data: "home" }]] });
}
async function showStats(env, chatId) {
  const output = [];
  for (const [title, field] of [["БОМБАРДИРЫ","goals"],["АССИСТЕНТЫ","assists"],["ОТБОРЫ","tackles"],["СЕЙВЫ","saves"]]) {
    const { results } = await env.DB.prepare(
      "SELECT p.name,c.name club,SUM(s." + field + ") total FROM match_player_stats s " +
      "JOIN matches m ON m.id=s.match_id AND m.status='approved' JOIN players p ON p.id=s.player_id " +
      "JOIN clubs c ON c.id=p.club_id GROUP BY p.id ORDER BY total DESC,p.name LIMIT 5"
    ).all();
    output.push(title);
    output.push(...(results.length ? results.map((p,i)=>(i+1)+". "+p.name+" ("+p.club+") — "+p.total) : ["Пока нет данных."]));
    output.push("");
  }
  const { results: expensive } = await env.DB.prepare(
    "SELECT p.name,c.name club,p.market_value value FROM players p JOIN clubs c ON c.id=p.club_id ORDER BY p.market_value DESC LIMIT 5"
  ).all();
  output.push("САМЫЕ ДОРОГИЕ ИГРОКИ");
  output.push(...(expensive.length ? expensive.map((p,i)=>(i+1)+". "+p.name+" ("+p.club+") — $"+p.value) : ["Пока нет данных."]));
  const { results: clubs } = await env.DB.prepare(
    "SELECT c.name,COALESCE(SUM(p.market_value),0) value FROM clubs c LEFT JOIN players p ON p.club_id=c.id GROUP BY c.id ORDER BY value DESC LIMIT 5"
  ).all();
  output.push("", "САМЫЕ ДОРОГИЕ КЛУБЫ");
  output.push(...clubs.map((c,i)=>(i+1)+". "+c.name+" — $"+c.value));
  return send(env, chatId, output.join("\n"), back());
}
async function showTour(env, chatId, round) {
  const selected = round || (await env.DB.prepare("SELECT MAX(round) round FROM fixtures").first())?.round;
  if (!selected) return send(env, chatId, "Расписание пока не добавлено.", back());
  const { results } = await env.DB.prepare(
    "SELECT f.kickoff,f.status,h.name home,a.name away,m.home_score,m.away_score " +
    "FROM fixtures f JOIN clubs h ON h.id=f.home_club_id JOIN clubs a ON a.id=f.away_club_id " +
    "LEFT JOIN matches m ON m.id=f.match_id WHERE f.round=? ORDER BY f.id"
  ).bind(selected).all();
  const lines = results.map((m) => m.home+" — "+m.away+
    (m.status==="completed" ? " · "+m.home_score+":"+m.away_score : " · Ожидается")+
    (m.kickoff ? " · "+m.kickoff : ""));
  return send(env, chatId, "ТУР "+selected+"\n\n"+(lines.join("\n") || "В этом туре матчей нет."), back());
}
function preview(parsed) {
  const sum = (key) => parsed.players.reduce((n,p)=>n+p[key],0);
  const lines = [
    "ПРОТОКОЛ РАСПОЗНАН",
    parsed.home+" "+parsed.homeScore+":"+parsed.awayScore+" "+parsed.away,
    "Игроков: "+parsed.players.length,
    "Голы: "+sum("goals")+" · Ассисты: "+sum("assists"),
    "Отборы: "+sum("tackles")+" · Сейвы: "+sum("saves"),
  ];
  if (parsed.warnings.length) lines.push("", "ОШИБКИ ПРОВЕРКИ:", ...parsed.warnings.map((w)=>"• "+w));
  return lines.join("\n");
}
async function submitProtocol(env, message) {
  let parsed;
  try { parsed = parseMatchProtocol(message.text); }
  catch (error) { return send(env,message.chat.id,"Не удалось разобрать протокол:\n"+error.message); }
  const home = await env.DB.prepare("SELECT id FROM clubs WHERE lower(name)=lower(?)").bind(parsed.home).first();
  const away = await env.DB.prepare("SELECT id FROM clubs WHERE lower(name)=lower(?)").bind(parsed.away).first();
  if (!home || !away) return send(env,message.chat.id,
    "Клубы из заголовка не найдены. Домашний: "+(home?"OK":parsed.home)+". Гостевой: "+(away?"OK":parsed.away)+
    ". Администратор должен настроить названия через /clubset.");
  if (home.id===away.id) return send(env,message.chat.id,"В протоколе указан один клуб дважды.");
  const result = await env.DB.prepare(
    "INSERT INTO matches(home_club_id,away_club_id,home_score,away_score,status,protocol,parsed_json,submitted_by) " +
    "VALUES(?,?,?,?,'pending',?,?,?)"
  ).bind(home.id,away.id,parsed.homeScore,parsed.awayScore,message.text,JSON.stringify(parsed),message.from.id).run();
  const id = result.meta.last_row_id;
  const kb = parsed.readyForApproval ? {inline_keyboard:[[
    {text:"Подтвердить",callback_data:"approve:"+id},{text:"Отклонить",callback_data:"reject:"+id}
  ]]} : undefined;
  await send(env,message.chat.id,preview(parsed)+"\n\nЗаявка №"+id+
    (parsed.readyForApproval ? "\nОтправлена администратору на подтверждение." : "\nАвтоподтверждение заблокировано: исправьте протокол и отправьте заново."),kb);
  const admins=(env.ADMIN_IDS||"").split(",").map(x=>x.trim()).filter(Boolean);
  for (const adminId of admins) {
    await send(env,adminId,"НОВАЯ ЗАЯВКА №"+id+"\nОтправитель: "+message.from.id+"\n\n"+preview(parsed),
      kb || back("reject:"+id,"Отклонить заявку"));
  }
}
async function approveMatch(env, chatId, id, approve) {
  const match=await env.DB.prepare("SELECT * FROM matches WHERE id=?").bind(id).first();
  if (!match || match.status!=="pending") return send(env,chatId,"Заявка уже обработана или не найдена.");
  if (!approve) {
    await env.DB.prepare("UPDATE matches SET status='rejected' WHERE id=? AND status='pending'").bind(id).run();
    return send(env,chatId,"Заявка №"+id+" отклонена.");
  }
  const parsed=JSON.parse(match.parsed_json);
  if (!parsed.readyForApproval || parsed.warnings?.length) return send(env,chatId,"Подтверждение запрещено: в протоколе есть несоответствия.");
  const clubs=await env.DB.prepare("SELECT id,name FROM clubs WHERE id IN (?,?)").bind(match.home_club_id,match.away_club_id).all();
  const byName=new Map(clubs.results.map(c=>[c.name.toLocaleLowerCase("ru-RU"),c.id]));
  const statements=[];
  for (const p of parsed.players) {
    const clubId=byName.get(p.team.toLocaleLowerCase("ru-RU"));
    if (!clubId) throw new Error("Команда игрока не совпадает с командами матча.");
    await env.DB.prepare(
      "INSERT INTO players(club_id,name,position,rating) VALUES(?,?,?,?) " +
      "ON CONFLICT(club_id,name) DO UPDATE SET position=excluded.position,rating=excluded.rating"
    ).bind(clubId,p.name,p.position,p.rating).run();
    const stored=await env.DB.prepare("SELECT id FROM players WHERE club_id=? AND name=?").bind(clubId,p.name).first();
    statements.push(env.DB.prepare(
      "INSERT INTO match_player_stats(match_id,player_id,goals,assists,tackles,saves,rating,yellow_cards,red_cards) VALUES(?,?,?,?,?,?,?,?,?)"
    ).bind(id,stored.id,p.goals,p.assists,p.tackles,p.saves,p.rating,p.yellowCards,p.redCards));
  }
  await env.DB.batch(statements);
  await env.DB.prepare("UPDATE matches SET status='approved',approved_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").bind(id).run();
  await env.DB.prepare(
    "UPDATE fixtures SET status='completed',match_id=? WHERE id=(SELECT id FROM fixtures WHERE home_club_id=? AND away_club_id=? AND status='scheduled' ORDER BY round,id LIMIT 1)"
  ).bind(id,match.home_club_id,match.away_club_id).run();
  return send(env,chatId,"Заявка №"+id+" подтверждена. Статистика обновлена.");
}
async function showAdmin(env,chatId) {
  return send(env,chatId,
    "АДМИН-ПАНЕЛЬ\n\n"+
    "Команды:\n"+
    "/clubset ID | Название\n"+
    "/playeradd ID клуба | Имя | Позиция | Рейтинг | Стоимость\n"+
    "/playeredit ID игрока | Имя | Позиция | Рейтинг | Стоимость\n"+
    "/playertransfer ID клуба | Имя | Новый ID клуба\n"+
    "/playerdelete ID клуба | Имя\n"+
    "/fixtureadd Тур | ID дома | ID гостей | Дата/время\n"+
    "/tour [номер]\n"+
    "/pending — заявки на проверке\n\n"+
    "Названия клубов сейчас временные: Клуб 01–20.",
    back());
}
async function handleCallback(env,cb) {
  const chatId=cb.message.chat.id,data=cb.data||"";
  await tg(env,"answerCallbackQuery",{callback_query_id:cb.id});
  if (data==="home") return send(env,chatId,"FTCL TMOT\nГлавное меню.",menu(env,cb.from.id));
  if (data==="clubs") return showClubs(env,chatId);
  if (data==="stats") return showStats(env,chatId);
  if (data==="tour") return showTour(env,chatId);
  if (data==="protocol") return send(env,chatId,"Отправь полный протокол матча одним текстовым сообщением.");
  if (data==="admin") return isAdmin(env,cb.from.id)?showAdmin(env,chatId):send(env,chatId,"Нет доступа.");
  if (data.startsWith("club:")) return showClub(env,chatId,Number(data.slice(5)));
  if (data.startsWith("approve:")||data.startsWith("reject:")) {
    if (!isAdmin(env,cb.from.id)) return send(env,chatId,"Нет доступа.");
    return approveMatch(env,chatId,Number(data.split(":")[1]),data.startsWith("approve:"));
  }
}
async function handleMessage(env,m) {
  const text=m.text||"";
  if (!text) return;
  if (text.startsWith("/start")) return send(env,m.chat.id,"FTCL TMOT\nБаза клубов, составы и статистика матчей.",menu(env,m.from.id));
  if (text==="/clubs") return showClubs(env,m.chat.id);
  if (text==="/stats") return showStats(env,m.chat.id);
  if (text==="/tour") return showTour(env,m.chat.id);
  if (text.startsWith("/tour ")) return showTour(env,m.chat.id,Number(text.split(/\s+/)[1]));
  if (text==="/pending") {
    if (!isAdmin(env,m.from.id)) return send(env,m.chat.id,"Нет доступа.");
    const {results}=await env.DB.prepare("SELECT id,home_club_id,away_club_id,home_score,away_score,created_at FROM matches WHERE status='pending' ORDER BY id DESC LIMIT 15").all();
    const lines=[];
    for (const row of results) {
      const names=await env.DB.prepare("SELECT id,name FROM clubs WHERE id IN (?,?)").bind(row.home_club_id,row.away_club_id).all();
      lines.push("№"+row.id+" · "+names.results.map(x=>x.name).join(" — ")+" · "+row.home_score+":"+row.away_score);
    }
    return send(env,m.chat.id,lines.join("\n")||"Ожидающих заявок нет.");
  }
  if (text.startsWith("/clubset")) {
    if (!isAdmin(env,m.from.id)) return send(env,m.chat.id,"Нет доступа.");
    const p=splitArgs(text.replace(/^\/clubset\s*/,""));
    if (p.length!==2||!asNumber(p[0])||!p[1]) return send(env,m.chat.id,"Формат: /clubset ID | Название");
    const r=await env.DB.prepare("UPDATE clubs SET name=? WHERE id=?").bind(p[1],Number(p[0])).run();
    return send(env,m.chat.id,r.meta.changes?"Название клуба изменено.":"Клуб не найден.");
  }
  if (text.startsWith("/playeradd")) {
    if (!isAdmin(env,m.from.id)) return send(env,m.chat.id,"Нет доступа.");
    const p=splitArgs(text.replace(/^\/playeradd\s*/,""));
    if (p.length!==5) return send(env,m.chat.id,"Формат: /playeradd ID клуба | Имя | Позиция | Рейтинг | Стоимость");
    const [club,name,pos,rating,value]=[Number(p[0]),p[1],p[2],asNumber(p[3]),asNumber(p[4])];
    if (!club||!name||rating===null||value===null) return send(env,m.chat.id,"Проверь данные игрока.");
    const exists=await env.DB.prepare("SELECT id FROM clubs WHERE id=?").bind(club).first();
    if (!exists) return send(env,m.chat.id,"Клуб не найден.");
    await env.DB.prepare("INSERT INTO players(club_id,name,position,rating,market_value) VALUES(?,?,?,?,?)").bind(club,name,pos,rating,value).run();
    return send(env,m.chat.id,"Игрок добавлен.");
  }
  if (text.startsWith("/playeredit")) {
    if (!isAdmin(env,m.from.id)) return send(env,m.chat.id,"Нет доступа.");
    const p=splitArgs(text.replace(/^\/playeredit\s*/,""));
    if (p.length!==5) return send(env,m.chat.id,"Формат: /playeredit ID клуба | Имя | Позиция | Рейтинг | Стоимость");
    const rating=asNumber(p[3]),value=asNumber(p[4]);
    if (rating===null||value===null) return send(env,m.chat.id,"Рейтинг и стоимость должны быть числами.");
    const r=await env.DB.prepare("UPDATE players SET name=?,position=?,rating=?,market_value=? WHERE club_id=? AND name=?")
      .bind(p[1],p[2],rating,value,Number(p[0]),p[1]).run();
    return send(env,m.chat.id,r.meta.changes?"Данные обновлены.":"Игрок не найден. Для смены имени укажи прежнее имя первым полем после ID.");
  }
  if (text.startsWith("/playertransfer")) {
    if (!isAdmin(env,m.from.id)) return send(env,m.chat.id,"Нет доступа.");
    const p=splitArgs(text.replace(/^\/playertransfer\s*/,""));
    if (p.length!==3) return send(env,m.chat.id,"Формат: /playertransfer ID клуба | Имя | Новый ID клуба");
    const oldId=Number(p[0]),newId=Number(p[2]);
    const dest=await env.DB.prepare("SELECT id FROM clubs WHERE id=?").bind(newId).first();
    const player=await env.DB.prepare("SELECT id FROM players WHERE club_id=? AND name=?").bind(oldId,p[1]).first();
    if (!dest||!player) return send(env,m.chat.id,"Исходный игрок или клуб назначения не найден.");
    const duplicate=await env.DB.prepare("SELECT id FROM players WHERE club_id=? AND name=?").bind(newId,p[1]).first();
    if (duplicate) return send(env,m.chat.id,"В клубе назначения уже есть игрок с таким именем.");
    await env.DB.prepare("UPDATE players SET club_id=? WHERE id=?").bind(newId,player.id).run();
    return send(env,m.chat.id,"Трансфер выполнен. Статистика игрока сохранена.");
  }
  if (text.startsWith("/playerdelete")) {
    if (!isAdmin(env,m.from.id)) return send(env,m.chat.id,"Нет доступа.");
    const p=splitArgs(text.replace(/^\/playerdelete\s*/,""));
    if (p.length!==2) return send(env,m.chat.id,"Формат: /playerdelete ID клуба | Имя");
    const player=await env.DB.prepare("SELECT id FROM players WHERE club_id=? AND name=?").bind(Number(p[0]),p[1]).first();
    if (!player) return send(env,m.chat.id,"Игрок не найден.");
    const stats=await env.DB.prepare("SELECT COUNT(*) count FROM match_player_stats WHERE player_id=?").bind(player.id).first();
    if (stats.count) return send(env,m.chat.id,"Игрок имеет историю матчей. Переведи его в архивный клуб, чтобы не потерять статистику.");
    await env.DB.prepare("DELETE FROM players WHERE id=?").bind(player.id).run();
    return send(env,m.chat.id,"Игрок удалён.");
  }
  if (text.startsWith("/fixtureadd")) {
    if (!isAdmin(env,m.from.id)) return send(env,m.chat.id,"Нет доступа.");
    const p=splitArgs(text.replace(/^\/fixtureadd\s*/,""));
    if (p.length!==4) return send(env,m.chat.id,"Формат: /fixtureadd Тур | ID дома | ID гостей | Дата/время");
    const round=Number(p[0]),home=Number(p[1]),away=Number(p[2]);
    if (!Number.isInteger(round)||round<1||!home||!away||home===away) return send(env,m.chat.id,"Проверь номер тура и ID клубов.");
    const found=await env.DB.prepare("SELECT COUNT(*) count FROM clubs WHERE id IN (?,?)").bind(home,away).first();
    if (found.count!==2) return send(env,m.chat.id,"Один из клубов не найден.");
    await env.DB.prepare("INSERT INTO fixtures(round,home_club_id,away_club_id,kickoff) VALUES(?,?,?,?)").bind(round,home,away,p[3]).run();
    return send(env,m.chat.id,"Матч добавлен в тур "+round+".");
  }
  if (text.startsWith("/")) return send(env,m.chat.id,"Команда не распознана. Открой /start.");
  return submitProtocol(env,m);
}
export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    if (request.method==="GET"&&url.pathname==="/health") return json({ok:true,service:"ftcl-tmot",database:"connected"});
    if (request.method!=="POST"||url.pathname!=="/telegram/webhook") return new Response("Not found",{status:404});
    if (!env.DB) return json({error:"D1 binding is missing"},503);
    if (!env.BOT_TOKEN) return json({error:"Set BOT_TOKEN secret in Worker settings"},503);
    if (env.WEBHOOK_SECRET&&request.headers.get("x-telegram-bot-api-secret-token")!==env.WEBHOOK_SECRET) return new Response("Unauthorized",{status:401});
    let update;
    try { update=await request.json(); } catch { return json({error:"Invalid JSON"},400); }
    try {
      if (update.callback_query) await handleCallback(env,update.callback_query);
      else if (update.message) await handleMessage(env,update.message);
      return json({ok:true});
    } catch (error) {
      console.error(JSON.stringify({event:"telegram_update_failed",message:error.message}));
      const chatId=update.message?.chat?.id||update.callback_query?.message?.chat?.id;
      if (chatId) { try { await send(env,chatId,"Ошибка обработки. Проверь протокол или данные."); } catch {} }
      return json({ok:false},500);
    }
  },
};
