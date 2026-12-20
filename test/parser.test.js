import test from "node:test";
import assert from "node:assert/strict";
import { parseMatchProtocol } from "../src/parser.js";
const protocol = [
"Протокол матча: Ренти Сити — Сибирь",
"Счет: 1 : 2",
"Сводка голов",
" * 31′ — Джаст (Ассистент: Торнадо) — «Сибирь»",
" * 59′ — Педриньо (Ассистент: Майкл Соп) — «Ренти Сити»",
" * 78′ — Торнадо (Ассистент: Джаст) — «Сибирь»",
"Действия абсолютно всех игроков",
"Команда «Ренти Сити»:",
" * Нейтрал Йонг (ГК) — 0 | 0 | 0 | 6 | 6.8 | Усталость: +5%",
" * Бубрик (ЛЦЗ) — 0 | 0 | 4 | 0 | 6.5 | Усталость: +6% (Желтая карточка)",
" * Майкл Соп (ПП) — 0 | 1 | 3 | 0 | 7.1 | Усталость: +6%",
" * Педриньо (ФРВ) — 1 | 0 | 1 | 0 | 7.5 | Усталость: +6%",
"Команда «Сибирь»:",
" * Серрано (Врт) — 0 | 0 | 0 | 5 | 7.6 | Усталость: +4%",
" * Торнадо (ЦАП) — 1 | 1 | 2 | 0 | 8.1 | Усталость: +6%",
" * Джаст (ЦФД) — 1 | 1 | 1 | 0 | 8.3 | Усталость: +6%"
].join("\n");
test("extracts score and player metrics", () => {
  const result = parseMatchProtocol(protocol);
  assert.equal(result.home, "Ренти Сити");
  assert.equal(result.away, "Сибирь");
  assert.equal(result.homeScore, 1);
  assert.equal(result.awayScore, 2);
  assert.equal(result.players.find((p) => p.name === "Джаст").goals, 1);
  assert.equal(result.players.find((p) => p.name === "Джаст").assists, 1);
  assert.equal(result.players.find((p) => p.name === "Серрано").saves, 5);
  assert.equal(result.players.find((p) => p.name === "Бубрик").yellowCards, 1);
  assert.equal(result.totals["Ренти Сити"].tackles, 8);
  assert.equal(result.warnings.length, 0, result.warnings.join(" || "));
});
test("flags score discrepancies", () => {
  const result = parseMatchProtocol(protocol.replace("Счет: 1 : 2", "Счет: 2 : 2"));
  assert.equal(result.readyForApproval, false);
  assert.match(result.warnings.join(" "), /Счёт не совпадает/);
});
test("rejects protocols without header or player lines", () => {
  assert.throws(() => parseMatchProtocol("неполный протокол матча"), /команды или счёт/i);
});