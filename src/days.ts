// Oznaczenia dni w kalendarzu: dyżur w przedszkolu (przerwy w nauce w szkole) i dni, gdy przedszkole
// jest nieczynne (święta liczone automatycznie + dodatkowe dni wolne z config/days.json).
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.js";
import { polishHolidays } from "./holidays.js";
import type { DayMark } from "./published.js";

export const DAYS_CONFIG_PATH = path.join(ROOT, "config", "days.json");

/**
 * Dyżur: wprost podane dni („dates”) albo okres („from”–„to”), z którego kod bierze dni robocze
 * bez świąt i dni wolnych. Closed: dodatkowe dni wolne przedszkola (święta są dopisywane same).
 */
export interface DaysConfig {
  duty: { name: string; dates?: string[]; from?: string; to?: string; note?: string }[];
  closed: { date: string; name: string }[];
}

export function loadDaysConfig(): DaysConfig {
  if (!fs.existsSync(DAYS_CONFIG_PATH)) return { duty: [], closed: [] };
  return JSON.parse(fs.readFileSync(DAYS_CONFIG_PATH, "utf8")) as DaysConfig;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function isWeekend(iso: string): boolean {
  const day = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

/**
 * Oznaczenia dni od początku miesiąca `from` do końca miesiąca `to` (RRRR-MM), rosnąco, najwyżej jedno na dzień.
 * Dzień nieczynny ma pierwszeństwo przed dyżurem; dyżuru nie ma w weekend.
 */
export function dayMarks(config: DaysConfig, from: string, to: string): { marks: DayMark[]; problems: string[] } {
  const problems: string[] = [];
  const inRange = (d: string) => d.slice(0, 7) >= from && d.slice(0, 7) <= to;
  const closed = new Map<string, string>();
  for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
    for (const h of polishHolidays(year)) closed.set(h.date, h.name);
  }
  for (const c of config.closed) {
    if (!ISO.test(c.date)) problems.push(`config/days.json: zła data dnia wolnego „${c.date}”`);
    else closed.set(c.date, c.name);
  }

  const marks = new Map<string, DayMark>();
  for (const [date, name] of closed) if (inRange(date)) marks.set(date, { date, kind: "closed", name, note: null });

  for (const period of config.duty) {
    let dates = period.dates ?? [];
    if (period.from && period.to) {
      if (!ISO.test(period.from) || !ISO.test(period.to) || period.from > period.to) {
        problems.push(`config/days.json: zły okres dyżuru „${period.name}”`);
        continue;
      }
      dates = [];
      for (let d = period.from; d <= period.to; d = addDays(d, 1)) dates.push(d);
    }
    for (const date of dates) {
      if (!ISO.test(date)) {
        problems.push(`config/days.json: zła data dyżuru „${date}”`);
        continue;
      }
      if (!inRange(date) || isWeekend(date) || closed.has(date)) continue;
      marks.set(date, { date, kind: "duty", name: period.name, note: period.note ?? null });
    }
  }
  return { marks: [...marks.values()].sort((a, b) => a.date.localeCompare(b.date)), problems };
}
