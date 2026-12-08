// Dyżury, dni nieczynne i święta (src/holidays.ts, src/days.ts) oraz ich wpisy w kalendarzu telefonu.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dayMarks, type DaysConfig } from "../src/days.js";
import { holidayName, isPolishHoliday, polishHolidays } from "../src/holidays.js";
import { dayMarkEvents } from "../web/src/calendar.js";
import { dateList } from "../web/src/dates.js";

test("święta z nazwami, także ruchome i wypadające w niedzielę", () => {
  assert.equal(holidayName("2027-03-28"), "Wielkanoc");
  assert.equal(holidayName("2027-03-29"), "Poniedziałek Wielkanocny");
  assert.equal(holidayName("2027-05-16"), "Zielone Świątki");
  assert.equal(holidayName("2027-05-27"), "Boże Ciało");
  assert.equal(holidayName("2026-12-24"), "Wigilia");
  assert.equal(holidayName("2027-01-06"), "Trzech Króli");
  assert.equal(holidayName("2026-12-23"), null);
  assert.ok(isPolishHoliday("2026-11-11"));
  assert.equal(polishHolidays(2027).length, 14);
});

const CONFIG: DaysConfig = {
  duty: [
    { name: "Przerwa świąteczna", dates: ["2026-12-23", "2026-12-28", "2027-01-04"], note: "Zgłoszenia do 16.12" },
    { name: "Ferie zimowe", from: "2027-01-18", to: "2027-01-31" },
    { name: "Wiosenna przerwa świąteczna", from: "2027-03-25", to: "2027-03-30" },
  ],
  closed: [{ date: "2026-12-31", name: "Dzień wolny" }],
};

test("dyżur tylko w dni robocze bez świąt; dzień wolny i święta jako nieczynne", () => {
  const { marks, problems } = dayMarks(CONFIG, "2026-12", "2027-06");
  assert.deepEqual(problems, []);
  const of = (kind: string, name?: string) => marks.filter((m) => m.kind === kind && (!name || m.name === name)).map((m) => m.date);
  assert.deepEqual(of("duty", "Ferie zimowe"), ["2027-01-18", "2027-01-19", "2027-01-20", "2027-01-21", "2027-01-22", "2027-01-25", "2027-01-26", "2027-01-27", "2027-01-28", "2027-01-29"]);
  // 27–28.03 weekend, 29.03 Poniedziałek Wielkanocny.
  assert.deepEqual(of("duty", "Wiosenna przerwa świąteczna"), ["2027-03-25", "2027-03-26", "2027-03-30"]);
  assert.ok(of("closed").includes("2026-12-31"));
  assert.ok(of("closed").includes("2026-12-26"), "święto w sobotę też jest oznaczone");
  assert.equal(marks.find((m) => m.date === "2026-12-23")?.note, "Zgłoszenia do 16.12");
  assert.equal(new Set(marks.map((m) => m.date)).size, marks.length, "najwyżej jedno oznaczenie na dzień");
});

test("tylko wskazane miesiące; dzień wolny wygrywa z dyżurem", () => {
  const { marks } = dayMarks({ duty: [{ name: "X", dates: ["2026-12-31", "2027-01-04"] }], closed: [{ date: "2026-12-31", name: "Dzień wolny" }] }, "2026-12", "2026-12");
  assert.equal(marks.find((m) => m.date === "2026-12-31")?.kind, "closed");
  assert.ok(!marks.some((m) => m.date.startsWith("2027")));
});

test("zła data w config/days.json to problem, a nie błąd", () => {
  const { problems } = dayMarks({ duty: [{ name: "X", from: "2027-02-10", to: "2027-02-01" }], closed: [{ date: "31.12", name: "?" }] }, "2026-12", "2027-06");
  assert.equal(problems.length, 2);
});

test("kalendarz w telefonie: kolejne dni łączone, święta w weekend pominięte", () => {
  const { marks } = dayMarks(CONFIG, "2026-12", "2027-01");
  const events = dayMarkEvents(marks, "Wilczki", "https://x");
  const summary = events.map((e) => `${e.date}–${e.allDay?.endDate} ${e.title}`);
  assert.ok(summary.includes("2027-01-18–2027-01-22 Dyżur w przedszkolu (Wilczki)"));
  assert.ok(summary.includes("2026-12-24–2026-12-24 Przedszkole nieczynne: Wigilia (Wilczki)"));
  assert.ok(!summary.some((s) => s.startsWith("2026-12-26")), "sobota 26.12 nie trafia do telefonu");
  assert.equal(new Set(events.map((e) => e.uid)).size, events.length);
});

test("lista dni w skrócie", () => {
  assert.equal(dateList(["2026-12-23", "2026-12-28", "2026-12-29", "2026-12-30", "2027-01-04", "2027-01-05"]), "23.12, 28–30.12, 4–5.01");
  assert.equal(dateList(["2026-12-31", "2027-01-01"]), "31.12–1.01");
});
