const NUMBER = /^-?\d+(?:[.,]\d+)?$/;
function number(value) {
  if (!NUMBER.test(String(value ?? "").trim())) return null;
  return Number(String(value).replace(",", "."));
}
function cleanName(value) {
  return String(value ?? "").trim().replace(/^["«]|["»]$/g, "").trim();
}
function parsePlayerLine(line, teamName) {
  const match = line.match(/^\s*[*•-]\s*(.+?)\s*\(([^)]+)\)\s*[—–-]\s*(.+)$/);
  if (!match) return null;
  const tail = match[3].split("|").map((part) => part.trim());
  if (tail.length < 5) return null;
  const values = tail.slice(0, 5).map(number);
  if (values.some((value) => value === null)) return null;
  return {
    team: teamName, name: cleanName(match[1]), position: cleanName(match[2]),
    goals: values[0], assists: values[1], tackles: values[2], saves: values[3], rating: values[4],
    yellowCards: /желт(?:ая|ую)\s+карточк/i.test(match[3]) ? 1 : 0,
    redCards: /красн(?:ая|ую)\s+карточк/i.test(match[3]) ? 1 : 0,
  };
}
function extractTeams(text) {
  const header = text.match(/Протокол матча:\s*(.+?)\s*[—–-]\s*(.+?)\s*(?:\r?\n|$)/i);
  const score = text.match(/Счет:\s*(\d+)\s*:\s*(\d+)/i);
  if (!header || !score) throw new Error("Не удалось определить команды или счёт матча.");
  return { home: cleanName(header[1]), away: cleanName(header[2]), homeScore: Number(score[1]), awayScore: Number(score[2]) };
}
function extractPlayerStats(text) {
  const sections = [...text.matchAll(/Команда\s+«([^»]+)»\s*:\s*([\s\S]*?)(?=\r?\n\s*Команда\s+«|$)/gi)];
  const players = [];
  for (const section of sections) {
    const team = cleanName(section[1]);
    for (const line of section[2].split(/\r?\n/)) {
      const player = parsePlayerLine(line, team);
      if (player) players.push(player);
    }
  }
  const seen = new Set();
  return players.filter((player) => {
    const key = player.team.toLocaleLowerCase("ru-RU") + "|" + player.name.toLocaleLowerCase("ru-RU");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function extractGoalEvents(text) {
  const section = text.match(/Сводка голов\s*([\s\S]*?)(?=\r?\n\s*(?:Медицинский|Командная статистика|Анализ матча|Действия абсолютно всех игроков|$))/i);
  if (!section) return [];
  const events = [];
  for (const line of section[1].split(/\r?\n/)) {
    const match = line.match(/^\s*[*•-]\s*\d+\s*['′]?\s*[—–-]\s*(.+?)\s*\(Ассистент:\s*(.+?)\)\s*[—–-]\s*«(.+?)»\s*$/i);
    if (match) {
      events.push({ scorer: cleanName(match[1]), assist: cleanName(match[2]), team: cleanName(match[3]) });
      continue;
    }
    const noAssist = line.match(/^\s*[*•-]\s*\d+\s*['′]?\s*[—–-]\s*(.+?)\s*[—–-]\s*«(.+?)»\s*$/i);
    if (noAssist) events.push({ scorer: cleanName(noAssist[1]), assist: null, team: cleanName(noAssist[2]) });
  }
  return events;
}
function sumByTeam(players, key, team) {
  return players.filter((player) => player.team.toLocaleLowerCase("ru-RU") === team.toLocaleLowerCase("ru-RU"))
    .reduce((sum, player) => sum + player[key], 0);
}
export function parseMatchProtocol(text) {
  if (typeof text !== "string" || text.trim().length < 20) throw new Error("Протокол слишком короткий или пустой.");
  const match = extractTeams(text);
  const players = extractPlayerStats(text);
  if (!players.length) throw new Error("Не найдены индивидуальные строки игроков. Проверь раздел «Действия абсолютно всех игроков».");
  const goalEvents = extractGoalEvents(text);
  const warnings = [];
  const teamNames = [match.home, match.away];
  for (const player of players) {
    if (!teamNames.some((team) => team.toLocaleLowerCase("ru-RU") === player.team.toLocaleLowerCase("ru-RU"))) {
      warnings.push("Игрок " + player.name + ": команда «" + player.team + "» не совпадает с заголовком матча.");
    }
  }
  if (goalEvents.length) {
    for (const player of players) {
      const teamKey = player.team.toLocaleLowerCase("ru-RU");
      const playerKey = player.name.toLocaleLowerCase("ru-RU");
      const eventGoals = goalEvents.filter((event) => event.team.toLocaleLowerCase("ru-RU") === teamKey && event.scorer.toLocaleLowerCase("ru-RU") === playerKey).length;
      const eventAssists = goalEvents.filter((event) => event.team.toLocaleLowerCase("ru-RU") === teamKey && event.assist?.toLocaleLowerCase("ru-RU") === playerKey).length;
      if (player.goals !== eventGoals) warnings.push(player.name + ": в индивидуальной строке " + player.goals + " голов, в сводке " + eventGoals + ".");
      if (player.assists !== eventAssists) warnings.push(player.name + ": в индивидуальной строке " + player.assists + " ассистов, в сводке " + eventAssists + ".");
      player.goals = eventGoals;
      player.assists = eventAssists;
    }
    for (const event of goalEvents) {
      const scorerExists = players.some((player) => player.team.toLocaleLowerCase("ru-RU") === event.team.toLocaleLowerCase("ru-RU") && player.name.toLocaleLowerCase("ru-RU") === event.scorer.toLocaleLowerCase("ru-RU"));
      if (!scorerExists) warnings.push("Автор гола " + event.scorer + " не найден в составе «" + event.team + "».");
      if (event.assist && !players.some((player) => player.team.toLocaleLowerCase("ru-RU") === event.team.toLocaleLowerCase("ru-RU") && player.name.toLocaleLowerCase("ru-RU") === event.assist.toLocaleLowerCase("ru-RU"))) {
        warnings.push("Ассистент " + event.assist + " не найден в составе «" + event.team + "».");
      }
    }
  } else {
    warnings.push("Сводка голов отсутствует: голы и ассисты взяты из индивидуальных строк игроков.");
  }
  const homeGoals = goalEvents.length ? goalEvents.filter((event) => event.team.toLocaleLowerCase("ru-RU") === match.home.toLocaleLowerCase("ru-RU")).length : sumByTeam(players, "goals", match.home);
  const awayGoals = goalEvents.length ? goalEvents.filter((event) => event.team.toLocaleLowerCase("ru-RU") === match.away.toLocaleLowerCase("ru-RU")).length : sumByTeam(players, "goals", match.away);
  if (homeGoals !== match.homeScore || awayGoals !== match.awayScore) {
    warnings.push("Счёт не совпадает со сводкой голов: по событиям " + match.home + " " + homeGoals + ":" + awayGoals + " " + match.away + ", в заголовке " + match.homeScore + ":" + match.awayScore + ".");
  }
  for (const team of teamNames) {
    if (!players.some((player) => player.team.toLocaleLowerCase("ru-RU") === team.toLocaleLowerCase("ru-RU"))) warnings.push("Не найдены индивидуальные показатели команды «" + team + "».");
  }
  return {
    ...match, players, goalEvents,
    totals: Object.fromEntries(teamNames.map((team) => [team, {
      goals: sumByTeam(players, "goals", team), assists: sumByTeam(players, "assists", team),
      tackles: sumByTeam(players, "tackles", team), saves: sumByTeam(players, "saves", team),
    }])),
    warnings, readyForApproval: warnings.length === 0,
  };
}
