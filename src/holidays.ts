// Święta w Polsce z nazwami – wspólne dla jadłospisu (dni bez sprawdzania) i oznaczeń w kalendarzu.
// Bez Node, bez sieci.

function utcNoon(iso: string): Date {
  return new Date(`${iso}T12:00:00Z`);
}

function addDays(iso: string, days: number): string {
  const d = utcNoon(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Wielkanoc (algorytm Meeusa/Jonesa/Butchera). */
export function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Dni ustawowo wolne od pracy w danym roku (od 2025 r. także Wigilia), rosnąco. */
export function polishHolidays(year: number): { date: string; name: string }[] {
  const fixed: [string, string][] = [
    ["01-01", "Nowy Rok"],
    ["01-06", "Trzech Króli"],
    ["05-01", "Święto Pracy"],
    ["05-03", "Święto Konstytucji 3 Maja"],
    ["08-15", "Wniebowzięcie NMP"],
    ["11-01", "Wszystkich Świętych"],
    ["11-11", "Święto Niepodległości"],
    ["12-25", "Boże Narodzenie"],
    ["12-26", "Drugi dzień świąt"],
  ];
  if (year >= 2025) fixed.push(["12-24", "Wigilia"]);
  const e = easter(year);
  const days = [
    ...fixed.map(([md, name]) => ({ date: `${year}-${md}`, name })),
    { date: e, name: "Wielkanoc" },
    { date: addDays(e, 1), name: "Poniedziałek Wielkanocny" },
    { date: addDays(e, 49), name: "Zielone Świątki" },
    { date: addDays(e, 60), name: "Boże Ciało" },
  ];
  return days.sort((x, y) => x.date.localeCompare(y.date));
}

/** Nazwa święta albo null. */
export function holidayName(iso: string): string | null {
  return polishHolidays(Number(iso.slice(0, 4))).find((h) => h.date === iso)?.name ?? null;
}

/** Dzień ustawowo wolny od pracy. */
export function isPolishHoliday(iso: string): boolean {
  return holidayName(iso) !== null;
}
