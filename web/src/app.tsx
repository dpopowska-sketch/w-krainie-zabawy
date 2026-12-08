import { createContext, type ComponentChildren } from "preact";
import { useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { DayMark, Notice, PublishedActivity, PublishedSchedule, SchoolEvent, SyncStatus } from "../../src/published";
import {
  calendarEvent,
  googleCalendarUrl,
  icsDataUrl,
  icsFileName,
  schoolCalendarEvent,
  type CalendarEvent,
} from "./calendar";
import {
  calendarGrid,
  currentMonth,
  dateList,
  dayMonth,
  daysBetween,
  formatCheck,
  formatDay,
  formatMonth,
  formatMonthGenitive,
  formatMonthShort,
  formatShortDay,
  formatTimeRange,
  formatTimestamp,
  isoWeek,
  mondayOf,
  monthKey,
  todayIso,
  warsawDate,
  weekRangeLabel,
  visibleMonths,
  weekdayLong,
  type Month,
} from "./dates";
import { feedUrl, selectionCodes } from "./feed";
import {
  AddToCalendarIcon,
  BusIcon,
  CancelIcon,
  CheckIcon,
  ChevronIcon,
  ClosedIcon,
  DutyIcon,
  FlagIcon,
  InfoIcon,
  KNOWN_KINDS,
  KindIcon,
  MegaphoneIcon,
  PaletteIcon,
  PhoneIcon,
  StarIcon,
  WarnIcon,
  WolfLogo,
  kindOf,
  shortName,
  tinyName,
  type KindKey,
} from "./kinds";
import {
  activityKey,
  activityTypes,
  isSelected,
  loadSelection,
  sameKind,
  saveSelection,
  selectionFromCodes,
  unseenTypes,
  type ActivityType,
  type Selection,
} from "./selection";
import { MENU_CHECK_SCHEDULE, MenuNavIcon, MenuPage, PlanNavIcon, isMenuStale, useMenuData } from "./menu";
import { applyTheme, loadTheme, type Theme } from "./theme";
import { STATS_TOKEN } from "./stats";

type View = "list" | "calendar";

/** Moduły strony: plan zajęć (adres #grupa=…&widok=…) i jadłospis (#/jadlospis albo #/jadlospis/RRRR-MM-DD). */
type Module = "plan" | "menu";

interface Route {
  module: Module;
  /** Dzień jadłospisu z adresu; null = dziś. */
  menuDate: string | null;
}

function readRoute(): Route {
  const m = location.hash.match(/^#\/jadlospis(?:\/(\d{4}-\d{2}-\d{2}))?/);
  return m ? { module: "menu", menuDate: m[1] ?? null } : { module: "plan", menuDate: null };
}

/** Adres modułu (a nie kotwica w treści, np. #wyglad). */
function isRouteHash(hash: string): boolean {
  return hash === "" || hash === "#" || hash.startsWith("#/") || hash.includes("=");
}

/** Przełącznik modułów w nagłówku: który jest otwarty i link powrotny do planu (z grupą i widokiem). */
const NavContext = createContext<{ module: Module; planHref: string }>({ module: "plan", planHref: "#" });

/** Wpis na liście dnia: termin albo „ślad” po terminie przeniesionym na inny dzień. */
interface DayItem {
  activity: PublishedActivity;
  movedAway: boolean;
}

/** Wpis dnia: zajęcia projektu, wydarzenie w grupie albo oznaczenie dnia (dyżur, przedszkole nieczynne). */
type DayEntry = DayItem | { event: SchoolEvent } | { mark: DayMark };

function markOf(items: DayEntry[] | undefined): DayMark | null {
  return items?.find((i): i is { mark: DayMark } => "mark" in i)?.mark ?? null;
}

/** Sobota albo niedziela. */
function isWeekendDay(iso: string): boolean {
  return [0, 6].includes(new Date(`${iso}T12:00:00Z`).getUTCDay());
}

/** Zmiany wykryte po podmianie pliku tabeli na stronie przedszkola. */
const SCHEDULE_CHANGE: Record<NonNullable<PublishedActivity["scheduleChange"]>["kind"], string> = {
  removed: "Usunięte z harmonogramu przy aktualizacji tabeli",
  moved: "Zmienione przy aktualizacji tabeli",
  added: "Dodane przy aktualizacji tabeli",
};

const STORAGE_VIEW = "wkz.view";
/** Harmonogram sprawdzeń strony przedszkola – jak w .github/workflows/sync.yml. */
export const PLAN_CHECK_SCHEDULE = "codziennie co godzinę od 7:00 do 17:00";
const STALE_AFTER_HOURS = 36;
const SOURCE_FALLBACK = "https://przedszkole-zspzernica.pilchowice.pl/harmonogram-zajec-w-krainie-zabawy/";
/** Domyślny widok zależy od wyglądu; wybór rodzica (zapamiętany) ma pierwszeństwo. */
const DEFAULT_VIEW: Record<Theme, View> = { nowoczesny: "list", przyjazny: "calendar" };

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* tryb prywatny – bez zapamiętywania */
  }
}

/**
 * Grupa i widok w adresie (#grupa=wilczki&widok=lista) – można wysłać link innemu rodzicowi.
 * „moje” to wybór zajęć udostępniony linkiem (kody rodzajów zajęć).
 */
function readHash(): { group: string | null; view: View | null; myCodes: string | null } {
  const params = new URLSearchParams(location.hash.slice(1));
  const view = params.get("widok");
  return {
    group: params.get("grupa"),
    view: view === "kalendarz" ? "calendar" : view === "lista" ? "list" : null,
    myCodes: params.get("moje"),
  };
}

function storedView(): View | null {
  const v = readStorage(STORAGE_VIEW);
  return v === "calendar" || v === "list" ? v : null;
}

function useData() {
  const [schedule, setSchedule] = useState<PublishedSchedule | null>(null);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = async (file: string) => {
      const res = await fetch(`./data/${file}`, { cache: "no-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    load("schedule.json")
      .then(setSchedule)
      .catch(() => setError("Nie udało się wczytać harmonogramu. Sprawdź połączenie z internetem i odśwież stronę."));
    load("status.json").then(setStatus).catch(() => setStatus(null));
  }, []);
  return { schedule, status, error };
}

function isStale(status: SyncStatus | null): boolean {
  if (!status?.lastChecked) return false;
  const hoursSinceSuccess = status.lastSuccess ? (Date.now() - Date.parse(status.lastSuccess)) / 36e5 : Infinity;
  return status.errors.length > 0 || hoursSinceSuccess >= STALE_AFTER_HOURS;
}

/** 1 → one, 2–4 (bez 12–14) → few, reszta → many. */
function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const tens = n % 100;
  return n % 10 >= 2 && n % 10 <= 4 && (tens < 12 || tens > 14) ? few : many;
}

const pageUrl = () => location.origin + location.pathname;

export function App() {
  const { schedule, status, error } = useData();
  const [theme, setThemeState] = useState<Theme>(loadTheme);
  const initial = readHash();
  // Odczytujemy raz – po pierwszym renderze adres jest nadpisywany (bez „moje”).
  const [linkCodes, setLinkCodes] = useState(() => ({ group: initial.group, codes: initial.myCodes }));
  const [route, setRoute] = useState<Route>(readRoute);
  const menu = useMenuData(route.module === "menu");
  const [view, setViewState] = useState<View>(() => initial.view ?? storedView() ?? DEFAULT_VIEW[loadTheme()]);
  // Strona otwiera się na bieżącym miesiącu; kolejne (do czerwca) rodzic przełącza w GroupPage.
  const month = currentMonth();

  const setTheme = (t: Theme) => {
    applyTheme(t);
    setThemeState(t);
    // Bez własnego wyboru widoku rodzic dostaje domyślny widok nowego wyglądu.
    if (!storedView()) setViewState(DEFAULT_VIEW[t]);
  };
  const setView = (v: View) => {
    writeStorage(STORAGE_VIEW, v);
    setViewState(v);
  };

  // MVP: jedna udostępniona grupa (config/groups.json → publicGroups); kod przyjmie kolejne z adresu.
  const groups = schedule?.groups ?? [];
  const group = groups.find((g) => g.id === initial.group) ?? groups[0] ?? null;

  const planHref = group ? `#${new URLSearchParams({ grupa: group.id, widok: view === "calendar" ? "kalendarz" : "lista" })}` : "#";

  useEffect(() => {
    if (!group || route.module !== "plan") return;
    history.replaceState(null, "", planHref);
  }, [group?.id, view, route.module]);

  useEffect(() => {
    // Przełączanie modułów linkami w nagłówku i przyciskiem „Wstecz”.
    const onHash = () => {
      if (!isRouteHash(location.hash)) return;
      const next = readRoute();
      // Wybór zajęć z linku został już zapisany przy pierwszym otwarciu planu – nie nakładamy go ponownie.
      if (next.module === "menu") setLinkCodes({ group: null, codes: null });
      setRoute(next);
      if (next.module === "menu") window.scrollTo(0, 0);
    };
    // Kotwice w treści (#wyglad, #alergeny…) przewijają stronę bez zmiany adresu – adres zostaje adresem modułu.
    const onClick = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.("a[href^=\"#\"]");
      const href = link?.getAttribute("href");
      if (!href || isRouteHash(href)) return;
      const target = document.getElementById(href.slice(1));
      if (!target) return;
      e.preventDefault();
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    window.addEventListener("hashchange", onHash);
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("hashchange", onHash);
      document.removeEventListener("click", onClick);
    };
  }, []);

  const nav = { module: route.module, planHref };

  if (route.module === "menu") {
    const today = todayIso();
    const setMenuDate = (date: string) => {
      history.replaceState(null, "", date === today ? "#/jadlospis" : `#/jadlospis/${date}`);
      setRoute({ module: "menu", menuDate: date === today ? null : date });
    };
    return (
      <NavContext.Provider value={nav}>
        <Shell module="menu" status={menu.status} stale={isMenuStale(menu.status)}>
          <MenuPage data={menu} date={route.menuDate ?? today} onDate={setMenuDate} />
          <ThemePicker theme={theme} onChange={setTheme} />
        </Shell>
      </NavContext.Provider>
    );
  }

  if (error || !schedule || !group) {
    return (
      <NavContext.Provider value={nav}>
      <Shell status={status} groupName={group?.name ?? "Wilczki"} sourcePage={schedule?.sourcePage}>
        {error ? (
          <div class="alert alert-error" role="alert">
            <WarnIcon />
            <div>
              <strong>Ups, brak danych.</strong> {error}
            </div>
          </div>
        ) : (
          <p class="message">{schedule ? "Brak opublikowanej grupy." : "Wczytywanie…"}</p>
        )}
        <ThemePicker theme={theme} onChange={setTheme} />
      </Shell>
      </NavContext.Provider>
    );
  }

  return (
    <NavContext.Provider value={nav}>
    <GroupPage
      key={group.id}
      schedule={schedule}
      status={status}
      group={group}
      month={month}
      theme={theme}
      setTheme={setTheme}
      view={view}
      setView={setView}
      linkCodes={linkCodes.codes && (!linkCodes.group || linkCodes.group === group.id) ? linkCodes.codes : null}
    />
    </NavContext.Provider>
  );
}

function Shell(props: {
  status: SyncStatus | null;
  /** Grupa w podtytule – tylko plan zajęć (jadłospis nie zależy od grupy). */
  groupName?: string;
  sourcePage?: string;
  myCount?: number;
  onMine?: () => void;
  module?: Module;
  /** Domyślnie według reguł planu zajęć; jadłospis ma własne. */
  stale?: boolean;
  children: ComponentChildren;
}) {
  const plan = (props.module ?? "plan") === "plan";
  return (
    <>
      <Header
        status={props.status}
        stale={props.stale ?? isStale(props.status)}
        subtitle={plan ? `Grupa ${props.groupName ?? "Wilczki"} · Słoneczne Przedszkole w Żernicy` : "Słoneczne Przedszkole w Żernicy"}
        myCount={props.myCount}
        onMine={props.onMine}
      />
      <main class="container">
        {plan && <StaleBanner status={props.status} sourcePage={props.sourcePage} />}
        {props.children}
        {plan && <Footer status={props.status} sourcePage={props.sourcePage} />}
      </main>
    </>
  );
}

/** Plan zajęć | Co dziś dobrego? – w nagłówku; na telefonie pod logo, na całą szerokość. */
function ModuleNav() {
  const { module, planHref } = useContext(NavContext);
  return (
    <nav class="module-nav" aria-label="Moduły">
      <a href={planHref} aria-current={module === "plan" ? "page" : undefined}>
        <PlanNavIcon />
        Plan zajęć
      </a>
      <a href="#/jadlospis" aria-current={module === "menu" ? "page" : undefined}>
        <MenuNavIcon />
        Co dziś dobrego?
      </a>
    </nav>
  );
}

/**
 * Przycisk „Aktualne” w nagłówku. Po kliknięciu: kiedy sprawdzamy źródło i kiedy ostatnio zmieniły się dane.
 */
function Freshness(props: { status: SyncStatus; stale: boolean; checked: string; success: string | null }) {
  const { module } = useContext(NavContext);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const menu = module === "menu";

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [open]);

  return (
    <div class="freshness-wrap" ref={wrap} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      <button
        type="button"
        class={`freshness${props.stale ? " freshness-stale" : ""}`}
        aria-expanded={open}
        aria-controls="fresh-pop"
        onClick={() => setOpen(!open)}
      >
        {props.stale ? (
          <>
            <span class="fresh-dot" aria-hidden="true" />
            <span class="fresh-label">Sprawdzone</span> <span class="fresh-time">{props.success ?? props.checked}</span>
          </>
        ) : (
          <>
            <span class="fresh-dot" aria-hidden="true" />
            <span class="fresh-check" aria-hidden="true">
              <CheckIcon />
            </span>
            <span class="fresh-label">Aktualne</span>
          </>
        )}
        <span class="fresh-chev" aria-hidden="true">
          <ChevronIcon dir={open ? "up" : "down"} />
        </span>
      </button>
      {open && (
        <div class="fresh-pop" id="fresh-pop" role="region" aria-label="Harmonogram sprawdzeń">
          <strong>Harmonogram sprawdzeń</strong>
          <p>
            Sprawdzamy {menu ? "stronę stołówki szkoły" : "stronę przedszkola"}:
            {menu ? (
              MENU_CHECK_SCHEDULE.map((line) => <span class="fresh-pop-line">{line}</span>)
            ) : (
              <>
                {" "}
                <strong>{PLAN_CHECK_SCHEDULE}</strong> (ze względów technicznych, sprawdzanie czasem może odbywać się z lekkim opóźnieniem).
              </>
            )}
          </p>
          <p>
            {menu ? "Ostatnia zmiana w jadłospisie" : "Ostatnia zmiana w harmonogramie"}:{" "}
            {props.status.lastDataChange ? formatTimestamp(props.status.lastDataChange) : "brak danych"}
          </p>
        </div>
      )}
    </div>
  );
}

function Header(props: { status: SyncStatus | null; stale: boolean; subtitle: string; myCount?: number; onMine?: () => void }) {
  const { module } = useContext(NavContext);
  const stale = props.stale;
  const about = module === "menu" ? { href: "#o-jadlospisie", label: "O jadłospisie" } : { href: "#o-harmonogramie", label: "O harmonogramie" };
  const checked = props.status?.lastChecked ? formatCheck(props.status.lastChecked) : null;
  const success = props.status?.lastSuccess ? formatCheck(props.status.lastSuccess) : null;
  return (
    <header class="site-header">
      <div class="header-inner">
        <span class="logo">
          <WolfLogo />
        </span>
        <div class="brand">
          <span class="brand-name">Plan przedszkolaka</span>
          <span class="brand-sub">{props.subtitle}</span>
        </div>
        <ModuleNav />
        <div class="header-spacer" />
        {checked && <Freshness status={props.status!} stale={stale} checked={checked} success={success} />}
        <a href="#wyglad" class="header-link">
          <PaletteIcon size={16} />
          Wygląd
        </a>
        <a href={about.href} class="header-link header-about">
          {about.label}
        </a>
        <a href={about.href} class="icon-btn header-info" aria-label={about.label}>
          <InfoIcon />
        </a>
        {props.onMine && (
          <button type="button" class="btn btn-accent header-mine" onClick={props.onMine}>
            <StarIcon filled size={17} />
            Moje zajęcia{props.myCount ? <span class="count-pill">{props.myCount}</span> : null}
          </button>
        )}
      </div>
    </header>
  );
}

/** Ostrzeżenie, gdy ostatnia synchronizacja się nie udała albo dane są stare. */
function StaleBanner({ status, sourcePage }: { status: SyncStatus | null; sourcePage?: string }) {
  if (!isStale(status)) return null;
  return (
    <div class="alert alert-warn" role="status">
      <span class="alert-icon">
        <WarnIcon />
      </span>
      <div class="alert-body">
        <strong>Dane mogą być nieaktualne</strong>
        <span>
          Nie udało się ostatnio w pełni sprawdzić strony przedszkola
          {status?.lastSuccess ? ` (ostatnio udało się: ${formatCheck(status.lastSuccess)})` : ""}. Pokazujemy ostatnie sprawdzone dane – w
          razie wątpliwości zajrzyj na stronę przedszkola.
        </span>
        <a href={sourcePage ?? SOURCE_FALLBACK} target="_blank" rel="noopener">
          Otwórz stronę przedszkola
        </a>
      </div>
    </div>
  );
}

function Footer({ status, sourcePage }: { status: SyncStatus | null; sourcePage?: string }) {
  return (
    <footer class="site-footer" id="o-harmonogramie">
      <p class="footer-about">
        <strong>O harmonogramie.</strong> Zajęcia dodatkowe z projektu „W krainie zabawy” są odczytywane automatycznie z{" "}
        <a href={sourcePage ?? SOURCE_FALLBACK} target="_blank" rel="noopener">
          oficjalnej strony przedszkola
        </a>{" "}
        – w razie rozbieżności obowiązuje strona przedszkola. Wydarzenia w grupie pochodzą z wiadomości od wychowawczyni.
      </p>
      <p class="footer-dates">
        Sprawdzamy stronę przedszkola: {PLAN_CHECK_SCHEDULE}.
        {status?.lastDataChange && (
          <>
            <br />
            Ostatnia zmiana w harmonogramie: {formatTimestamp(status.lastDataChange)}
          </>
        )}
        {status?.lastSuccess && (
          <>
            <br />
            Ostatnio potwierdzona aktualność: {formatTimestamp(status.lastSuccess)}
          </>
        )}
      </p>
      {STATS_TOKEN !== "" && <p class="footer-stats">Statystyka odwiedzin bez ciasteczek (Cloudflare)</p>}
    </footer>
  );
}

function ThemePicker({ theme, onChange }: { theme: Theme; onChange: (t: Theme) => void }) {
  const options: { value: Theme; name: string; desc: string }[] = [
    { value: "nowoczesny", name: "Nowoczesny minimalistyczny", desc: "Prosty układ, stonowane kolory, oszczędne elementy." },
    { value: "przyjazny", name: "Ciepły i przyjazny", desc: "Pastelowe kolory, zaokrąglone karty, łagodne kształty." },
  ];
  return (
    <section class="panel theme-picker" id="wyglad" aria-labelledby="wyglad-title">
      <div class="panel-head">
        <h2 id="wyglad-title">Wygląd strony</h2>
        <span class="muted">
          Wybierz wygląd, który najbardziej Ci odpowiada. Zapamiętamy go na tym urządzeniu – przy kolejnym otwarciu strona pokaże się w tym samym
          wyglądzie.
        </span>
      </div>
      <div class="theme-options" role="radiogroup" aria-label="Wygląd strony">
        {options.map((o) => (
          <label class={`theme-option${theme === o.value ? " checked" : ""}`}>
            <input type="radio" name="wyglad" value={o.value} checked={theme === o.value} onChange={() => onChange(o.value)} />
            <span class={`theme-thumb thumb-${o.value}`} aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span class="theme-text">
              <span class="theme-name">{o.name}</span>
              <span class="muted">{o.desc}</span>
            </span>
          </label>
        ))}
      </div>
    </section>
  );
}

/** Ta sama wycieczka w kilku możliwych dniach (do potwierdzenia) liczy się raz. */
function tripKey(e: SchoolEvent): string {
  return e.tentative ? `${e.title}|${e.date.slice(0, 7)}` : e.id;
}

/** Wpisy dni jednego miesiąca: wydarzenia (zawsze) i zajęcia przepuszczone przez `keep` (wybór „Moje”). */
function buildByDay(
  activities: PublishedActivity[],
  events: SchoolEvent[],
  marks: DayMark[],
  prefix: string,
  keep: (a: PublishedActivity) => boolean,
): Map<string, DayEntry[]> {
  const map = new Map<string, DayEntry[]>();
  const add = (day: string, item: DayEntry) => map.set(day, [...(map.get(day) ?? []), item]);
  // Dyżur i dni nieczynne – zawsze, niezależnie od wyboru „Moje zajęcia”.
  for (const m of marks) if (m.date.startsWith(prefix)) add(m.date, { mark: m });
  // Wydarzenia w grupie zawsze – niezależnie od wyboru w „Moich zajęciach”; wielodniowe w każdym dniu.
  for (const e of events) for (const day of daysBetween(e.date, e.endDate ?? e.date)) if (day.startsWith(prefix)) add(day, { event: e });
  for (const a of activities) {
    if (!keep(a)) continue;
    if (a.date.startsWith(prefix)) add(a.date, { activity: a, movedAway: false });
    // Na pierwotny dzień przeniesionych zajęć zostawiamy informację „przeniesione na…”.
    if (a.status === "rescheduled" && a.previous && a.previous.date !== a.date && a.previous.date.startsWith(prefix)) {
      add(a.previous.date, { activity: a, movedAway: true });
    }
  }
  // Oznaczenie dnia, wycieczki, potem wydarzenia na początku dnia, potem zajęcia według godziny.
  const startOf = (i: DayEntry) =>
    "mark" in i ? "" : "event" in i ? (i.event.kind === "trip" ? "!" : "0") : ((i.movedAway ? i.activity.previous?.start : i.activity.start) ?? "99:99");
  for (const items of map.values()) items.sort((x, y) => startOf(x).localeCompare(startOf(y)));
  return new Map([...map.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

function GroupPage(props: {
  schedule: PublishedSchedule;
  status: SyncStatus | null;
  group: { id: string; name: string };
  month: Month;
  theme: Theme;
  setTheme: (t: Theme) => void;
  view: View;
  setView: (v: View) => void;
  /** Wybór zajęć z udostępnionego linku (do zapisania na tym urządzeniu). */
  linkCodes: string | null;
}) {
  const { schedule, theme } = props;
  const group = props.group.id;
  const groupName = props.group.name;
  const months = useMemo(() => visibleMonths(props.month), [monthKey(props.month)]);
  const [month, setMonthState] = useState<Month>(props.month);
  const prefix = monthKey(month);
  const today = todayIso();
  const friendly = theme === "przyjazny";

  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const setMonth = (m: Month) => {
    setMonthState(m);
    setSelectedDay(null);
  };
  /** Z karty „Wycieczki w tym roku”: miesiąc wycieczki, w kalendarzu zaznaczony jej dzień, na liście przewinięcie do niego. */
  const goToDay = (day: string) => {
    const [year, m] = day.split("-").map(Number);
    setMonthState({ year: year!, month: m! });
    setSelectedDay(day);
    setTimeout(() => {
      const target = props.view === "list" ? document.getElementById(`d-${day}`) : document.querySelector(".primary");
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  };

  const allGroupActivities = useMemo(() => schedule.activities.filter((a) => a.group === group), [schedule, group]);
  const groupActivities = useMemo(
    () => schedule.activities.filter((a) => a.group === group && (a.date.startsWith(prefix) || a.previous?.date.startsWith(prefix))),
    [schedule, group, prefix],
  );
  const groupEvents = useMemo(
    () => (schedule.events ?? []).filter((e) => e.group === group && daysBetween(e.date, e.endDate ?? e.date).some((d) => d.startsWith(prefix))),
    [schedule, group, prefix],
  );
  // Rodzaje zajęć ze wszystkich opublikowanych miesięcy – wybór „Moje” nie znika w miesiącu bez planu.
  const types = useMemo(() => activityTypes(allGroupActivities), [allGroupActivities]);
  const trips = useMemo(
    () => (schedule.events ?? []).filter((e) => e.group === group && e.kind === "trip" && (e.endDate ?? e.date) >= today),
    [schedule, group, today],
  );
  /** Miesiące z wydarzeniami i wycieczkami – znaczki na pasku miesięcy. */
  const marks = useMemo(() => {
    const result = new Map<string, { events: boolean; trips: boolean }>();
    for (const e of schedule.events ?? []) {
      if (e.group !== group) continue;
      for (const d of daysBetween(e.date, e.endDate ?? e.date)) {
        const key = d.slice(0, 7);
        const mark = result.get(key) ?? { events: false, trips: false };
        if (e.kind === "trip") mark.trips = true;
        else mark.events = true;
        result.set(key, mark);
      }
    }
    return result;
  }, [schedule, group]);

  const [selection, setSelection] = useState<Selection | null>(() => loadSelection(group));
  // Domyślnie (przy każdym otwarciu strony) widać tylko wybrane zajęcia.
  const [showAll, setShowAll] = useState(false);
  const [editing, setEditing] = useState(false);
  const [info, setInfo] = useState<string | null>(null);

  // Wybór z linku zapisujemy na tym urządzeniu.
  useEffect(() => {
    if (!props.linkCodes) return;
    const fromLink = selectionFromCodes(props.linkCodes, types);
    if (fromLink) {
      saveSelection(group, fromLink);
      setSelection(fromLink);
      setInfo(`Zapisano wybór zajęć z linku (${fromLink.selected.length}). Możesz go zmienić przyciskiem „Zmień wybór”.`);
    } else {
      setInfo("Link z wyborem zajęć nie pasuje do obecnego harmonogramu – wybierz zajęcia ponownie.");
    }
  }, []);

  const save = (next: Selection | null) => {
    saveSelection(group, next);
    setSelection(next);
    setEditing(false);
    setShowAll(false);
    setInfo(next ? null : "Wybór zajęć usunięty – widać wszystkie zajęcia grupy.");
  };

  /** Gwiazdka „Moje” przy zajęciach: dodaje albo usuwa cały rodzaj zajęć. */
  const toggleMine = (a: PublishedActivity) => {
    const key = activityKey(a.activity);
    const known = [...new Set([...(selection?.known ?? []), ...types.map((t) => t.key)])];
    const selected = selection?.selected ?? [];
    const next = isSelected({ selected, known }, a) ? selected.filter((s) => !sameKind(s, key)) : [...selected, key];
    saveSelection(group, next.length ? { selected: next, known } : null);
    setSelection(next.length ? { selected: next, known } : null);
    if (!next.length) setShowAll(false);
  };

  const openEditor = () => {
    setEditing(true);
    requestAnimationFrame(() => document.getElementById("moje-zajecia")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  const filtering = selection !== null && !showAll;
  const unseen = selection ? unseenTypes(selection, types) : [];
  const mine = (a: PublishedActivity) => selection !== null && isSelected(selection, a);

  const allGroupEvents = useMemo(() => (schedule.events ?? []).filter((e) => e.group === group), [schedule, group]);
  const dayMarks = schedule.days ?? [];
  const keep = (a: PublishedActivity) => !filtering || isSelected(selection!, a);
  const byDay = useMemo(() => buildByDay(allGroupActivities, allGroupEvents, dayMarks, prefix, keep), [allGroupActivities, allGroupEvents, dayMarks, filtering, selection, prefix]);
  // Powitanie („Dziś…”, „Jutro…”) zawsze dotyczy bieżącego miesiąca, niezależnie od oglądanego.
  const currentPrefix = monthKey(props.month);
  const todayByDay = useMemo(
    () => (currentPrefix === prefix ? byDay : buildByDay(allGroupActivities, allGroupEvents, dayMarks, currentPrefix, keep)),
    [byDay, allGroupActivities, allGroupEvents, dayMarks, filtering, selection, prefix, currentPrefix],
  );

  // Wszystkie komunikaty ze strony przedszkola z całego miesiąca – także o minionych dniach i o innych grupach
  // (te są oznaczone „nie dotyczy grupy”).
  const notices = schedule.notices.filter((n) => !n.removedAt && (n.dates.length === 0 || n.dates.some((d) => d.startsWith(prefix))));

  // W kalendarzu domyślnie zaznaczony jest dziś albo najbliższy dzień z zajęciami.
  const days = [...byDay.keys()];
  const day = selectedDay ?? (byDay.has(today) ? today : (days.find((d) => d >= today) ?? days.at(-1) ?? null));

  const ctx: CardContext = { groupName, mine, toggleMine };
  const monthActivities = groupActivities.filter((a) => a.date.startsWith(prefix)).length;
  // Miesiąc bez żadnych zajęć dodatkowych (także odwołanych): planu jeszcze nie ma.
  const noPlan = monthActivities === 0 && prefix > currentPrefix;
  const summary = {
    activities: monthActivities,
    events: groupEvents.filter((e) => e.kind !== "trip").length,
    trips: new Set(groupEvents.filter((e) => e.kind === "trip").map(tripKey)).size,
    cancelled: groupActivities.filter((a) => a.status === "cancelled" && a.date.startsWith(prefix)).length,
    duty: dayMarks.filter((m) => m.kind === "duty" && m.date.startsWith(prefix)).length,
    // Dni wolne liczymy tylko w tygodniu – niedziela wielkanocna nic rodzicom nie zmienia.
    closed: dayMarks.filter((m) => m.kind === "closed" && m.date.startsWith(prefix) && !isWeekendDay(m.date)).length,
    noPlan,
  };

  const monthBar = (
    <MonthBar
      month={month}
      months={months}
      marks={marks}
      onMonth={setMonth}
      summary={summary}
      view={props.view}
      setView={props.setView}
      filtering={filtering}
      selectionCount={selection?.selected.length ?? 0}
      onAll={() => setShowAll(true)}
      onMine={() => (selection ? setShowAll(false) : openEditor())}
      onEdit={openEditor}
    />
  );

  const planNote = noPlan && (
    <p class="plan-note">
      <InfoIcon />
      <span>
        Plan zajęć dodatkowych na {formatMonth(month).split(" ")[0]!.toLocaleLowerCase("pl")} pojawi się tutaj, gdy przedszkole go opublikuje. Na
        razie widać tylko wydarzenia i wycieczki.
      </span>
    </p>
  );
  const empty =
    byDay.size === 0 ? (
      <p class="message">
        {noPlan
          ? "W tym miesiącu nie ma jeszcze zapowiedzianych wydarzeń ani wycieczek."
          : filtering
            ? "W tym miesiącu nie ma terminów wybranych zajęć."
            : "Brak opublikowanych zajęć tej grupy w tym miesiącu."}
      </p>
    ) : null;

  const selectedPanel = props.view === "calendar" && day && (
    <SelectedDay day={day} items={byDay.get(day) ?? []} ctx={ctx} friendly={friendly} />
  );

  return (
    <Shell
      status={props.status}
      groupName={groupName}
      sourcePage={schedule.sourcePage}
      myCount={friendly ? (selection?.selected.length ?? 0) : undefined}
      onMine={friendly ? openEditor : undefined}
    >
      {friendly && <Greeting byDay={todayByDay} groupName={groupName} groupEvents={allGroupEvents} ctx={ctx} />}
      {!friendly && monthBar}

      {info && (
        <p class="alert alert-info" role="status">
          <span>{info}</span>
          <button type="button" class="icon-btn alert-close" aria-label="Zamknij" onClick={() => setInfo(null)}>
            ×
          </button>
        </p>
      )}
      {unseen.length > 0 && (
        <div class="alert alert-info" role="note">
          <span>
            <strong>Nowe zajęcia w harmonogramie:</strong> {unseen.map((t) => shortName(t.name)).join("; ")}. Sprawdź, czy dotyczą Twojego dziecka.
          </span>
          <button type="button" class="btn btn-small" onClick={openEditor}>
            Przejrzyj wybór
          </button>
        </div>
      )}
      {notices.length > 0 && <NoticesBar notices={notices} group={group} groupName={groupName} sourcePage={schedule.sourcePage} />}

      <div class={`layout view-${props.view}`}>
        <section class={`primary${friendly ? " panel" : ""}`} aria-label={`Zajęcia – ${groupName}`}>
          {friendly && monthBar}
          {planNote}
          {empty ??
            (props.view === "list" ? (
              <WeekList key={`${group}-${prefix}`} byDay={byDay} ctx={ctx} />
            ) : (
              <>
                <CalendarGrid month={month} byDay={byDay} selected={day} onSelect={setSelectedDay} big={friendly} ctx={ctx} />
                {!friendly && selectedPanel}
              </>
            ))}
        </section>

        <aside class="side">
          {friendly && selectedPanel}
          {!friendly && props.view === "list" && byDay.size > 0 && (
            <div class="panel">
              <div class="panel-head panel-head-row">
                <h2>{formatMonth(month).split(" ")[0]}</h2>
                <span class="muted">{groupName}</span>
              </div>
              <CalendarGrid
                month={month}
                byDay={byDay}
                selected={null}
                onSelect={(d) => d && document.getElementById(`d-${d}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
                big={false}
                ctx={ctx}
              />
            </div>
          )}
          {groupEvents.some((e) => e.kind !== "trip") && <EventsCard events={groupEvents.filter((e) => e.kind !== "trip")} />}
          {trips.length > 0 && <TripsCard trips={trips} onPick={goToDay} />}
          <DaysCard marks={dayMarks} prefix={prefix} />
          {types.length > 0 && (
            <MyActivitiesCard
              types={types}
              selection={selection}
              editing={editing || !friendly}
              friendly={friendly}
              onSave={save}
              onEdit={openEditor}
              onCancel={() => setEditing(false)}
            />
          )}
          <PhoneCalendarCard group={group} selection={selection} types={types} />
        </aside>
      </div>

      <ThemePicker theme={theme} onChange={props.setTheme} />
    </Shell>
  );
}

interface CardContext {
  groupName: string;
  mine: (a: PublishedActivity) => boolean;
  toggleMine: (a: PublishedActivity) => void;
}

function MonthBar(props: {
  month: Month;
  /** Miesiące do obejrzenia: od bieżącego do czerwca. */
  months: Month[];
  marks: Map<string, { events: boolean; trips: boolean }>;
  onMonth: (m: Month) => void;
  summary: { activities: number; events: number; trips: number; cancelled: number; duty: number; closed: number; noPlan: boolean };
  view: View;
  setView: (v: View) => void;
  filtering: boolean;
  selectionCount: number;
  onAll: () => void;
  onMine: () => void;
  onEdit: () => void;
}) {
  const { activities, events, trips, cancelled, duty, closed, noPlan } = props.summary;
  const parts = [
    !noPlan && `${activities} ${plural(activities, "zajęcia dodatkowe", "zajęcia dodatkowe", "zajęć dodatkowych")}`,
    events > 0 && `${events} ${plural(events, "wydarzenie", "wydarzenia", "wydarzeń")} w grupie`,
    trips > 0 && `${trips} ${plural(trips, "wycieczka", "wycieczki", "wycieczek")}`,
    cancelled > 0 && `${cancelled} ${plural(cancelled, "odwołane", "odwołane", "odwołanych")}`,
    duty > 0 && `${duty} ${plural(duty, "dzień dyżuru", "dni dyżuru", "dni dyżuru")}`,
    closed > 0 && `${closed} ${plural(closed, "dzień wolny", "dni wolne", "dni wolnych")}`,
    noPlan && "plan zajęć dodatkowych jeszcze nieopublikowany",
  ].filter(Boolean);
  const key = monthKey(props.month);
  const index = props.months.findIndex((m) => monthKey(m) === key);
  const prev = index > 0 ? props.months[index - 1] : null;
  const next = index >= 0 && index < props.months.length - 1 ? props.months[index + 1] : null;
  const first = props.months[0]!;
  const many = props.months.length > 1;
  return (
    <div class="month-bar">
      <div class="month-title">
        <div class="month-nav">
          {many && (
            <button type="button" class="month-arrow" aria-label={prev ? `Poprzedni miesiąc: ${formatMonth(prev)}` : "Poprzedni miesiąc"} disabled={!prev} onClick={() => prev && props.onMonth(prev)}>
              <ChevronIcon dir="left" />
            </button>
          )}
          <div class="month-name">
            <h1 aria-live="polite">{formatMonth(props.month)}</h1>
            <span class="muted month-summary">{parts.join(" · ")}</span>
          </div>
          {many && (
            <button type="button" class="month-arrow" aria-label={next ? `Następny miesiąc: ${formatMonth(next)}` : "Następny miesiąc"} disabled={!next} onClick={() => next && props.onMonth(next)}>
              <ChevronIcon dir="right" />
            </button>
          )}
          {index > 0 && (
            <button type="button" class="month-back" onClick={() => props.onMonth(first)}>
              Wróć do {formatMonthGenitive(first)}
            </button>
          )}
        </div>
      </div>
      <div class="month-controls">
        <div class="segmented" role="group" aria-label="Widok">
          <button type="button" aria-pressed={props.view === "list"} onClick={() => props.setView("list")}>
            Lista
          </button>
          <button type="button" aria-pressed={props.view === "calendar"} onClick={() => props.setView("calendar")}>
            Kalendarz
          </button>
        </div>
        <div class="segmented" role="group" aria-label="Pokazywane zajęcia">
          <button type="button" aria-pressed={!props.filtering} onClick={props.onAll}>
            Wszystkie
          </button>
          <button type="button" aria-pressed={props.filtering} onClick={props.onMine}>
            <StarIcon filled size={15} />
            <span class="mine-label">Moje zajęcia</span>
            {props.selectionCount > 0 && <span class="count-pill">{props.selectionCount}</span>}
          </button>
        </div>
      </div>
      {many && (
        <nav class="month-strip" aria-label="Miesiące roku szkolnego">
          {props.months.map((m) => {
            const k = monthKey(m);
            const mark = props.marks.get(k);
            const label = [formatMonth(m), mark?.events && "wydarzenia w grupie", mark?.trips && "wycieczki"].filter(Boolean).join(", ");
            return (
              <button
                type="button"
                class={`month-chip${k === monthKey(first) ? " now" : ""}`}
                aria-current={k === key ? "true" : undefined}
                aria-label={label}
                onClick={() => props.onMonth(m)}
              >
                <span>{formatMonthShort(m)}</span>
                <span class="month-marks" aria-hidden="true">
                  {mark?.events && <span class="dot-event" />}
                  {mark?.trips && <span class="mark-trip" />}
                </span>
              </button>
            );
          })}
        </nav>
      )}
      {props.filtering && (
        <p class="filter-note muted">
          Moje zajęcia dodatkowe ({props.selectionCount}) + wydarzenia grupy ·{" "}
          <button type="button" class="link-btn" onClick={props.onEdit}>
            Zmień wybór
          </button>
        </p>
      )}
    </div>
  );
}

const READ_KEY = "przeczytaneKomunikaty";

function loadRead(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(READ_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function saveRead(ids: string[]) {
  try {
    localStorage.setItem(READ_KEY, JSON.stringify(ids.slice(-200)));
  } catch {
    /* tryb prywatny – licznik wróci po odświeżeniu */
  }
}

/** Data komunikatu z początku treści („02.11.2026 r. – …”), a gdy jej brak – kiedy pojawił się na stronie. */
function noticeDate(n: Notice): string {
  const m = n.text.match(/^[\s–-]*(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  return m ? `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}` : warsawDate(n.firstSeen);
}

const APPLIED_LABEL: Record<NonNullable<Notice["change"]>, string> = {
  cancelled: "Odwołano",
  rescheduled: "Przeniesiono",
  time_changed: "Zmieniono godzinę",
  additional: "Dodatkowe zajęcia",
};

/**
 * Komunikat o aktualizacji tabeli albo o wprowadzonej zmianie skracamy do nazw zajęć
 * (pełne nazwy zamiast skrótów z ogłoszenia, np. „KK”); inne pokazujemy bez zmian.
 */
function noticeNames(n: Notice): string[] | null {
  return (n.kind === "info" || n.kind === "applied") && n.activities?.length ? [...new Set(n.activities.map(shortName))] : null;
}

function noticeLabel(n: Notice): string {
  return n.kind === "applied" && n.change ? APPLIED_LABEL[n.change] : "Zaktualizowano terminy";
}

function NoticeText({ notice }: { notice: Notice }) {
  const names = noticeNames(notice);
  // Treść ze strony przedszkola: jedna linia, bez średnika na końcu (przed dopiskiem „Nie dotyczy…”).
  if (!names) return <>{notice.text.replace(/\s+/g, " ").replace(/[\s;,.]+$/, "")}.</>;
  return (
    <>
      {noticeLabel(notice)}:{" "}
      {names.map((name, i) => (
        <>
          {i > 0 && ", "}
          <strong>{name}</strong>
        </>
      ))}
      .
    </>
  );
}

/** Komunikaty przedszkola: jeden zwijany pasek z najnowszym komunikatem i licznikiem nieprzeczytanych. */
function NoticesBar(props: { notices: Notice[]; group: string; groupName: string; sourcePage: string }) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState(loadRead);
  // Kropki „nowy” zostają do zwinięcia listy, choć komunikaty są już zapisane jako przeczytane.
  const [freshOnOpen, setFreshOnOpen] = useState<string[]>([]);
  const ours = (n: Notice) => n.groups === "all" || n.groups.includes(props.group);
  const sorted = [...props.notices].sort((a, b) => noticeDate(b).localeCompare(noticeDate(a)) || b.firstSeen.localeCompare(a.firstSeen));
  // Licznik „nowe” i podgląd w zwiniętym pasku – tylko komunikaty dotyczące tej grupy.
  const relevant = sorted.filter(ours);
  const unread = relevant.filter((n) => !read.includes(n.id));
  const latest = relevant[0] ?? sorted[0]!;
  const latestNames = noticeNames(latest);

  useEffect(() => {
    if (!open) {
      setFreshOnOpen([]);
      return;
    }
    const fresh = props.notices.filter((n) => ours(n) && !read.includes(n.id)).map((n) => n.id);
    if (!fresh.length) return;
    setFreshOnOpen(fresh);
    const next = [...read, ...fresh];
    saveRead(next);
    setRead(next);
  }, [open, props.notices]);

  return (
    <section class={`notices${open ? " open" : ""}`} id="komunikaty" aria-labelledby="komunikaty-tytul">
      <div class="notices-head">
        <span class="notices-icon">
          <MegaphoneIcon />
        </span>
        <div class="notices-main">
          <span class="notices-title-line">
            <strong id="komunikaty-tytul" class="notices-title">
              Komunikaty<span class="notices-title-extra"> przedszkola</span>
            </strong>
            {!open && unread.length > 0 && (
              <span class="notices-count">
                {unread.length} {plural(unread.length, "nowy", "nowe", "nowych")}
              </span>
            )}
          </span>
          {!open && (
            <span class="notices-latest">
              <span class="notices-date">{dayMonth(noticeDate(latest))}</span>
              <span class="notices-sep"> · </span>
              {latestNames ? `${noticeLabel(latest)}: ${latestNames.join(", ")}` : latest.text}
            </span>
          )}
        </div>
        <button
          type="button"
          class="notices-toggle"
          aria-expanded={open}
          aria-controls="komunikaty-lista"
          aria-label={open ? "Zwiń komunikaty" : "Pokaż wszystkie komunikaty"}
          onClick={() => setOpen(!open)}
        >
          <span class="notices-toggle-label">{open ? "Zwiń" : "Pokaż wszystkie"}</span>
          <ChevronIcon dir={open ? "up" : "down"} />
        </button>
      </div>
      {open && (
        <div id="komunikaty-lista" class="notices-body">
          <ul class="notices-list">
            {sorted.map((n) => (
              <li class={`notice-item${ours(n) ? "" : " other-group"}`}>
                <span class={`notice-dot${freshOnOpen.includes(n.id) ? " on" : ""}`}>
                  {freshOnOpen.includes(n.id) && <span class="sr-only">Nowy: </span>}
                </span>
                <span class="notice-date">{dayMonth(noticeDate(n))}</span>
                <span class="notice-text">
                  <NoticeText notice={n} />
                  {ours(n) ? (
                    n.kind === "review" && <span class="muted"> Nie udało się automatycznie przypisać go do konkretnego terminu.</span>
                  ) : (
                    <span class="notice-other"> Nie dotyczy grupy „{props.groupName}”.</span>
                  )}
                </span>
                <a href={props.sourcePage} target="_blank" rel="noopener" class="notice-source">
                  Źródło
                </a>
              </li>
            ))}
          </ul>
          {sorted.some((n) => n.kind === "info" || n.kind === "applied") && (
            <p class="notices-ok">
              <CheckIcon />
              Harmonogram już uwzględnia te zmiany.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/** „Dzień dobry!” – wygląd przyjazny: co dziś i przypomnienie o jutrzejszym wydarzeniu. */
function Greeting(props: { byDay: Map<string, DayEntry[]>; groupName: string; groupEvents: SchoolEvent[]; ctx: CardContext }) {
  const today = todayIso();
  const tomorrowDate = new Date(`${today}T12:00:00Z`);
  tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1);
  const tomorrow = tomorrowDate.toISOString().slice(0, 10);

  const activitiesOn = (d: string) =>
    (props.byDay.get(d) ?? []).filter((i): i is DayItem => "activity" in i && !i.movedAway);
  const todays = activitiesOn(today);
  const count = todays.filter((i) => i.activity.status !== "cancelled").length;
  const next = count ? null : [...props.byDay.keys()].find((d) => d > today && activitiesOn(d).some((i) => i.activity.status !== "cancelled"));
  // Odwołanych zajęć nie pokazujemy w powitaniu – są na liście i w kalendarzu.
  const shown = (count ? todays : next ? activitiesOn(next) : []).filter((i) => i.activity.status !== "cancelled");
  const tomorrowEvent = props.groupEvents.find((e) => e.date <= tomorrow && (e.endDate ?? e.date) >= tomorrow);
  const todayMark = markOf(props.byDay.get(today));
  const tomorrowMark = markOf(props.byDay.get(tomorrow));

  const headline =
    todayMark?.kind === "closed"
      ? `Dzień dobry! Dziś przedszkole jest nieczynne – ${todayMark.name}.`
      : count === 0 && todayMark?.kind === "duty"
        ? "Dzień dobry! Dziś w przedszkolu jest dyżur."
        : count === 0
      ? "Dzień dobry! Dziś nie ma zajęć dodatkowych."
      : count === 1
        ? "Dzień dobry! Dziś dzieci czekają jedne zajęcia."
        : `Dzień dobry! Dziś dzieci ${plural(count, "czekają", "czekają", "czeka")} ${count} ${plural(count, "zajęcia", "zajęcia", "zajęć")}.`;

  // Jutro bez wydarzenia: przypomnienie o dyżurze albo o dniu nieczynnym (w tygodniu).
  const markReminder = !tomorrowEvent && tomorrowMark && (tomorrowMark.kind === "duty" || !isWeekendDay(tomorrow)) && (
    <div class="reminder">
      <span class={`event-tile mark-tile mark-tile-${tomorrowMark.kind}`}>{tomorrowMark.kind === "duty" ? <DutyIcon /> : <ClosedIcon />}</span>
      <span class="reminder-text">
        <strong>
          Jutro, {dayMonth(tomorrow)}: {tomorrowMark.kind === "duty" ? "dyżur w przedszkolu" : `przedszkole nieczynne – ${tomorrowMark.name}`}.
        </strong>{" "}
        {tomorrowMark.kind === "duty" ? [tomorrowMark.name, tomorrowMark.note].filter(Boolean).join(" · ") : ""}
      </span>
    </div>
  );

  const reminder = markReminder || (tomorrowEvent && (
    <div class="reminder">
      <span class="event-tile">
        <FlagIcon />
      </span>
      <span class="reminder-text">
        <strong>
          Jutro, {dayMonth(tomorrow)}
          {tomorrowEvent.start ? `, ${formatTimeRange(tomorrowEvent.start, tomorrowEvent.end)}` : ""}: {tomorrowEvent.title}.
        </strong>{" "}
        {tomorrowEvent.details}
      </span>
      <AddToCalendar event={schoolCalendarEvent(tomorrowEvent, props.groupName, pageUrl())} label={tomorrowEvent.title} />
    </div>
  ));

  return (
    <section class="panel greeting" aria-labelledby="greeting-title">
      <div class="greeting-head">
        <span class="greeting-date">
          {formatDay(today)} · grupa {props.groupName}
        </span>
        <h1 id="greeting-title">{headline}</h1>
        {!count && next && <span class="muted">Najbliższe zajęcia: {formatDay(next).toLocaleLowerCase("pl")}</span>}
      </div>
      {/* Chronologicznie: dzisiejsze zajęcia → jutrzejsze wydarzenie → najbliższe zajęcia (od jutra). */}
      {!count && reminder}
      {shown.length > 0 && (
        <ul class="greeting-cards">
          {shown.map((i) => (
            <ActivityRow item={i} ctx={props.ctx} compact />
          ))}
        </ul>
      )}
      {count > 0 && reminder}
    </section>
  );
}

/** Lista pogrupowana po tygodniach i dniach; minione dni schowane pod przyciskiem. */
function WeekList({ byDay, ctx }: { byDay: Map<string, DayEntry[]>; ctx: CardContext }) {
  const today = todayIso();
  const [showPast, setShowPast] = useState(false);
  const entries = [...byDay.entries()];
  const pastCount = entries.filter(([d]) => d < today).length;
  const visible = showPast ? entries : entries.filter(([d]) => d >= today);

  const weeks: { monday: string; days: [string, DayEntry[]][] }[] = [];
  for (const entry of visible) {
    const monday = mondayOf(entry[0]);
    const week = weeks.at(-1)?.monday === monday ? weeks.at(-1)! : (weeks.push({ monday, days: [] }), weeks.at(-1)!);
    week.days.push(entry);
  }

  return (
    <div class="week-list">
      {pastCount > 0 && (
        <button type="button" class="past-toggle" aria-expanded={showPast} onClick={() => setShowPast(!showPast)}>
          {showPast ? "Ukryj minione dni" : `Pokaż minione dni (${pastCount})`}
        </button>
      )}
      {visible.length === 0 && <p class="message">Wszystkie zajęcia w tym miesiącu już się odbyły.</p>}
      {weeks.map((w) => {
        const all = w.days.flatMap(([, items]) => items);
        const acts = all.filter((i) => "activity" in i && !i.movedAway).length;
        const weekEvents = all.flatMap((i) => ("event" in i ? [i.event] : []));
        const evs = new Set(weekEvents.filter((e) => e.kind !== "trip").map((e) => e.id)).size;
        const trips = new Set(weekEvents.filter((e) => e.kind === "trip").map(tripKey)).size;
        const weekMarks = all.flatMap((i) => ("mark" in i ? [i.mark] : []));
        const dutyDays = weekMarks.filter((m) => m.kind === "duty").length;
        const closedDays = weekMarks.filter((m) => m.kind === "closed" && !isWeekendDay(m.date)).length;
        const countLabel = [
          acts && `${acts} ${plural(acts, "termin", "terminy", "terminów")}`,
          evs && `${evs} ${plural(evs, "wydarzenie", "wydarzenia", "wydarzeń")}`,
          trips && `${trips} ${plural(trips, "wycieczka", "wycieczki", "wycieczek")}`,
          dutyDays && "dyżur",
          closedDays && `${closedDays} ${plural(closedDays, "dzień wolny", "dni wolne", "dni wolnych")}`,
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <section class="week">
            <div class="week-head">
              <h2>
                Tydzień {isoWeek(w.monday)} · {weekRangeLabel(w.monday)}
              </h2>
              <span class="muted">{countLabel}</span>
            </div>
            <div class="week-days">
              {w.days.map(([d, items]) => (
                <DayBlock day={d} items={items} ctx={ctx} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function DayBlock({ day, items, ctx }: { day: string; items: DayEntry[]; ctx: CardContext }) {
  const today = todayIso();
  return (
    <section class={`day${day === today ? " today" : ""}${day < today ? " past" : ""}`} id={`d-${day}`} aria-label={formatDay(day)}>
      <div class="day-head">
        <span class="day-name">{weekdayLong(day)}</span>
        <span class="day-num">{Number(day.slice(8))}</span>
        <h3 class="day-full">{formatDay(day)}</h3>
        {day === today && <span class="today-badge">dziś</span>}
      </div>
      <ul class="day-items">
        {items.map((item) =>
          "mark" in item ? <MarkRow mark={item.mark} /> : "event" in item ? <EventRow event={item.event} ctx={ctx} /> : <ActivityRow item={item} ctx={ctx} />,
        )}
      </ul>
    </section>
  );
}

function SelectedDay({ day, items, ctx, friendly }: { day: string; items: DayEntry[]; ctx: CardContext; friendly: boolean }) {
  return (
    <div class={friendly ? "panel selected-day" : "selected-day"}>
      {friendly && <span class="muted selected-label">Wybrany dzień</span>}
      {items.length ? (
        <DayBlock day={day} items={items} ctx={ctx} />
      ) : (
        <>
          <h3 class="day-full">{formatDay(day)}</h3>
          <p class="message muted">Tego dnia nie ma zajęć ani wydarzeń.</p>
        </>
      )}
    </div>
  );
}

/** Zajęcia „W krainie zabawy”: godzina · kolorowy kafelek · krótka nazwa i prowadzący · akcje. */
function ActivityRow({ item, ctx, compact = false }: { item: DayItem; ctx: CardContext; compact?: boolean }) {
  const a = item.activity;
  const today = todayIso();
  const kind: KindKey = kindOf(a.activity);
  const cancelled = a.status === "cancelled";
  const ghost = cancelled || item.movedAway;
  const review = a.verification === "needs_review";
  const isMine = ctx.mine(a);
  const time = item.movedAway ? formatTimeRange(a.previous!.start, a.previous!.end) : formatTimeRange(a.start, a.end);
  const event = !ghost && a.date >= today ? calendarEvent(a, ctx.groupName, pageUrl()) : null;
  const meta = [a.teacher, a.subgroup && `podgrupa ${a.subgroup}`, a.location && `miejsce: ${a.location}`].filter(Boolean).join(" · ");

  return (
    <li class={`row act kind-${kind}${ghost ? " ghost" : ""}${cancelled ? " cancelled" : ""}${review ? " review" : ""}${isMine ? " mine" : ""}`}>
      <span class="row-time">{time}</span>
      <span class="tile" aria-hidden="true">
        {cancelled ? <CancelIcon /> : <KindIcon kind={kind} />}
      </span>
      <div class="row-body">
        <span class="row-time-inline">{time}</span>
        <div class="row-title-line">
          <span class="row-title" title={a.activity}>
            {isMine && !ghost && (
              <span class="mine-star" aria-hidden="true">
                ★{" "}
              </span>
            )}
            {shortName(a.activity)}
          </span>
          <Badges item={item} />
        </div>
        {meta && <span class="row-meta">{meta}</span>}
        {review && <span class="row-warning">Termin niepotwierdzony – sprawdź go przed zajęciami.</span>}
        {!compact && <ActivityDetails activity={a} />}
      </div>
      {!compact && (
        <div class="row-actions">
          {event ? <AddToCalendar event={event} label={shortName(a.activity)} /> : <span class="action-spacer" />}
          {!item.movedAway && (
            <button
              type="button"
              class={`mine-btn${isMine ? " on" : ""}`}
              aria-pressed={isMine}
              aria-label={isMine ? "Usuń z moich zajęć" : "Dodaj do moich zajęć"}
              onClick={() => ctx.toggleMine(a)}
            >
              <StarIcon filled={isMine} />
              Moje
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function Badges({ item }: { item: DayItem }) {
  const a = item.activity;
  if (item.movedAway) return <span class="badge badge-moved">Przeniesione na {formatShortDay(a.date)}</span>;
  return (
    <>
      {a.status === "cancelled" && (
        <span class="badge badge-cancelled">
          <span class="badge-dot" aria-hidden="true" />
          Odwołane
        </span>
      )}
      {a.status === "rescheduled" && a.previous && (
        <span class="badge badge-moved">
          Przeniesione z {a.previous.date !== a.date ? formatShortDay(a.previous.date) : formatTimeRange(a.previous.start, a.previous.end)}
        </span>
      )}
      {a.status === "additional" && <span class="badge badge-new">Dodatkowe</span>}
      {a.scheduleChange?.kind === "added" && a.status !== "cancelled" && <span class="badge badge-new">Nowy termin</span>}
    </>
  );
}

/** Pełna nazwa, zmiany i źródła – rozwijane, żeby nie zaśmiecać listy. */
function ActivityDetails({ activity: a }: { activity: PublishedActivity }) {
  return (
    <details class="details">
      <summary>Szczegóły i źródło</summary>
      <p>{a.activity}</p>
      {a.scheduleChange && (
        <p>
          {SCHEDULE_CHANGE[a.scheduleChange.kind]} ({formatShortDay(warsawDate(a.scheduleChange.at))})
        </p>
      )}
      {a.verification === "needs_review" && (
        <ul class="review-reasons">
          {a.reviewReasons.map((r) => (
            <li>{r}</li>
          ))}
        </ul>
      )}
      {a.warnings.map((w) => (
        <p class="muted">{w}</p>
      ))}
      <ul class="sources">
        {a.sources.map((s) =>
          s.type === "schedule" ? (
            <li>
              Harmonogram:{" "}
              <a href={s.url} target="_blank" rel="noopener">
                tabela (obraz)
              </a>
              {s.cellText && <span class="muted"> – „{s.cellText}”</span>}
            </li>
          ) : s.type === "announcement" ? (
            <li>
              Ogłoszenie na stronie przedszkola: „{s.text.replace(/^[–-]\s*/, "")}”
              {s.removedAt && <span class="muted"> (później usunięte ze strony)</span>}
            </li>
          ) : (
            <li>Sprawdzone ręcznie{s.note ? `: ${s.note}` : ""}</li>
          ),
        )}
      </ul>
    </details>
  );
}

/** Dyżur w przedszkolu albo dzień, gdy przedszkole jest nieczynne – cały dzień, dla wszystkich dzieci. */
function MarkRow({ mark }: { mark: DayMark }) {
  const duty = mark.kind === "duty";
  return (
    <li class={`row mark mark-${mark.kind}`}>
      {/* W kolumnie godziny nic – na komputerze „cały dzień” nachodziłby na nazwę dnia. */}
      <span class="row-time" />
      <span class={`tile mark-tile mark-tile-${mark.kind}`} aria-hidden="true">
        {duty ? <DutyIcon size={20} /> : <ClosedIcon size={20} />}
      </span>
      <div class="row-body">
        <span class="row-time-inline">cały dzień</span>
        <div class="row-title-line">
          <span class="row-title">{duty ? "Dyżur w przedszkolu" : "Przedszkole nieczynne"}</span>
        </div>
        <span class="row-details">{duty ? [mark.name, mark.note].filter(Boolean).join(" · ") : mark.name}</span>
      </div>
      <div class="row-actions">
        <span class="action-spacer" />
        <span class="action-spacer mine-spacer" />
      </div>
    </li>
  );
}

/** Najbliższe dyżury (według przerw) i dni nieczynne w oglądanym miesiącu (w tygodniu). */
function DaysCard({ marks, prefix }: { marks: DayMark[]; prefix: string }) {
  const today = todayIso();
  const duty: { name: string; note: string | null; dates: string[] }[] = [];
  for (const m of marks) {
    if (m.kind !== "duty" || m.date < today) continue;
    const group = duty.find((d) => d.name === m.name);
    if (group) group.dates.push(m.date);
    else duty.push({ name: m.name, note: m.note, dates: [m.date] });
  }
  const closed = marks.filter((m) => m.kind === "closed" && m.date >= today && m.date.startsWith(prefix) && !isWeekendDay(m.date));
  if (!duty.length && !closed.length) return null;
  return (
    <div class="panel days-card">
      <div class="panel-head">
        <h2>Dyżury i dni wolne</h2>
        <span class="muted">Dyżur w czasie przerw w nauce w szkole</span>
      </div>
      <ul class="days-list">
        {duty.map((d) => (
          <li class="days-item days-duty">
            <strong>{dateList(d.dates)}</strong>
            <span>
              Dyżur · {d.name}
              {d.note ? ` · ${d.note}` : ""}
            </span>
          </li>
        ))}
        {closed.map((m) => (
          <li class="days-item days-closed">
            <strong>{dayMonth(m.date)}</strong>
            <span>Przedszkole nieczynne · {m.name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Wydarzenie w grupie – od wychowawczyni, dla wszystkich dzieci, widoczne zawsze. Wycieczka ma własny wygląd. */
function EventRow({ event: e, ctx }: { event: SchoolEvent; ctx: CardContext }) {
  const today = todayIso();
  const cal = (e.endDate ?? e.date) >= today ? schoolCalendarEvent(e, ctx.groupName, pageUrl()) : null;
  const trip = e.kind === "trip";
  return (
    <li class={`row event${trip ? " trip" : ""}${e.tentative ? " tentative" : ""}`}>
      <span class="row-time" />
      <span class={`tile ${trip ? "trip-tile" : "event-tile"}`} aria-hidden="true">
        {trip ? <BusIcon size={20} /> : <FlagIcon />}
      </span>
      <div class="row-body">
        <span class="event-label">
          {trip ? "Wycieczka · cały dzień, poza przedszkolem" : "Wydarzenie w grupie"}
          {e.endDate ? ` · ${dayMonth(e.date)}–${dayMonth(e.endDate)}` : ""}
          {e.start ? ` · ${formatTimeRange(e.start, e.end)}` : ""}
        </span>
        <div class="row-title-line">
          <span class="row-title">{e.title}</span>
          {!trip && <span class="badge badge-event">Wydarzenie w grupie</span>}
        </div>
        {e.details && <span class="row-details">{e.details}</span>}
        {(e.project || e.tentative) && (
          <span class="trip-badges">
            {e.tentative && <span class="badge badge-tentative">Termin do potwierdzenia</span>}
            {e.project && <span class="badge badge-project">Projekt unijny: {e.project}</span>}
          </span>
        )}
      </div>
      <div class="row-actions">
        {cal ? <AddToCalendar event={cal} label={e.title} /> : <span class="action-spacer" />}
        <span class="action-spacer mine-spacer" />
      </div>
    </li>
  );
}

/** Ikona „Dodaj do kalendarza” + menu: Google (Android) albo plik .ics (iPhone, Outlook). */
function AddToCalendar({ event, label }: { event: CalendarEvent; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span class="add-cal">
      <button
        type="button"
        class="icon-btn cal-btn"
        aria-label={`Dodaj do kalendarza: ${label}`}
        title="Dodaj do kalendarza"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <AddToCalendarIcon />
      </button>
      {open && (
        <span class="cal-menu" role="menu">
          <a class="btn btn-small" role="menuitem" href={googleCalendarUrl(event)} target="_blank" rel="noopener" onClick={() => setOpen(false)}>
            Kalendarz Google
          </a>
          <a class="btn btn-small" role="menuitem" href={icsDataUrl(event)} download={icsFileName(event)} onClick={() => setOpen(false)}>
            Apple, Outlook i inne
          </a>
          <span class="muted cal-note">
            Zmiany wprowadzone później przez przedszkole nie zaktualizują się w kalendarzu.{" "}
            <a href="#kalendarz-w-telefonie" onClick={() => setOpen(false)}>
              Kalendarz w telefonie
            </a>{" "}
            aktualizuje się sam.
          </span>
        </span>
      )}
    </span>
  );
}

/** „Kalendarz w telefonie”: subskrypcja, którą telefon sam odświeża (iPhone – webcal, Android – Kalendarz Google). */
function PhoneCalendarCard({ group, selection, types }: { group: string; selection: Selection | null; types: ActivityType[] }) {
  // Kto wybrał zajęcia gwiazdką, dostaje domyślnie swój kalendarz.
  const [onlyMine, setOnlyMine] = useState(true);
  const [copied, setCopied] = useState(false);
  const mine = onlyMine && selection !== null;
  const chosen = selection ? types.filter((t) => selection.selected.some((s) => sameKind(s, t.key))).map((t) => shortName(t.name)) : [];
  const url = feedUrl(group, mine ? selectionCodes(selection.selected) : null);
  const webcal = url.replace(/^https:/, "webcal:");
  const choose = (next: boolean) => {
    setOnlyMine(next);
    setCopied(false);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      window.prompt("Skopiuj link do kalendarza:", url);
    }
  };
  return (
    <section class="panel phone-cal" id="kalendarz-w-telefonie" aria-labelledby="phone-cal-title">
      <div class="panel-head">
        <h2 id="phone-cal-title">Kalendarz w telefonie</h2>
        <span class="muted">Dodajesz raz – zmiany wprowadzone przez przedszkole pojawią się same</span>
      </div>
      <div class="segmented" role="group" aria-label="Co dodać do kalendarza">
        <button type="button" aria-pressed={!mine} onClick={() => choose(false)}>
          Wszystkie zajęcia
        </button>
        <button type="button" aria-pressed={mine} disabled={!selection} onClick={() => choose(true)}>
          <StarIcon filled size={15} />
          Moje zajęcia
          {selection && <span class="count-pill">{selection.selected.length}</span>}
        </button>
      </div>
      {!selection && <p class="muted small">Aby dodać tylko zajęcia dziecka, najpierw zaznacz je gwiazdką „Moje”.</p>}
      {mine && chosen.length > 0 && <p class="phone-cal-chosen">{chosen.join(", ")} + wydarzenia grupy</p>}
      <div class="phone-btns">
        <a class="btn phone-btn" href={webcal}>
          <PhoneIcon />
          <span>
            iPhone
            <small>Kalendarz Apple</small>
          </span>
        </a>
        <a class="btn phone-btn" href={`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`} target="_blank" rel="noopener">
          <PhoneIcon />
          <span>
            Android
            <small>Kalendarz Google</small>
          </span>
        </a>
      </div>
      <button type="button" class="link-btn" onClick={copy}>
        {copied ? "Skopiowano link" : "Kopiuj link do kalendarza"}
      </button>
      <details class="phone-cal-help">
        <summary>Jak to działa i co zrobić, jeśli nie działa</summary>
        <ul>
          <li>Telefon sam sprawdza zmiany: iPhone mniej więcej co godzinę (od razu – przeciągnij w dół listę „Kalendarze”), Kalendarz Google co kilka do 24 godzin. Najświeższe informacje są zawsze tutaj, na stronie.</li>
          <li>Odwołane zajęcia zostają w kalendarzu z dopiskiem „ODWOŁANE”.</li>
          <li>Android: jeśli przycisk nie zadziała, otwórz calendar.google.com w przeglądarce → „Inne kalendarze” → „+” → „Z adresu URL” i wklej skopiowany link. Jeśli kalendarz nie widać w aplikacji, włącz go: Ustawienia → nazwa kalendarza → Synchronizacja.</li>
          <li>„Moje zajęcia”: wybór jest zapisany w linku. Po zmianie wyboru dodaj kalendarz ponownie, a stary usuń.</li>
          <li>Po dodaniu kalendarza nie dodawaj już zajęć pojedynczo ikonką kalendarza – pojawiłyby się podwójnie.</li>
        </ul>
      </details>
    </section>
  );
}

function EventsCard({ events }: { events: SchoolEvent[] }) {
  const today = todayIso();
  return (
    <div class="panel events-card">
      <div class="events-head">
        <span class="tile event-tile" aria-hidden="true">
          <FlagIcon />
        </span>
        <div class="panel-head">
          <h2>Wydarzenia w grupie</h2>
          <span class="muted">Od wychowawczyni</span>
        </div>
      </div>
      <ul class="events-list">
        {events.map((e) => (
          <li class={(e.endDate ?? e.date) < today ? "past" : ""}>
            <span class="events-date">
              {dayMonth(e.date)}
              {e.endDate ? `–${dayMonth(e.endDate)}` : ""} <span class="events-wd">{weekdayShort(e.date)}</span>
            </span>
            <span>
              {e.title}
              {e.start && <span class="events-time"> · {formatTimeRange(e.start, e.end)}</span>}
            </span>
          </li>
        ))}
      </ul>
      <p class="muted small">Wydarzenia dotyczą wszystkich dzieci w grupie, więc są widoczne zawsze – także w widoku „Moje zajęcia”.</p>
    </div>
  );
}

/** „Wycieczki w tym roku”: wszystkie nadchodzące wycieczki; kliknięcie przenosi do ich miesiąca. */
function TripsCard({ trips, onPick }: { trips: SchoolEvent[]; onPick: (day: string) => void }) {
  // Ta sama wycieczka w kilku możliwych dniach (do potwierdzenia) – jedna pozycja z oboma dniami.
  const items: { first: SchoolEvent; dates: string[] }[] = [];
  for (const t of trips) {
    const same = t.tentative && items.find((i) => i.first.tentative && i.first.title === t.title && i.first.date.slice(0, 7) === t.date.slice(0, 7));
    if (same) same.dates.push(t.date);
    else items.push({ first: t, dates: [t.date] });
  }
  return (
    <div class="panel trips-card">
      <div class="events-head">
        <span class="tile trip-tile" aria-hidden="true">
          <BusIcon size={20} />
        </span>
        <div class="panel-head">
          <h2>Wycieczki w tym roku</h2>
          <span class="muted">
            {items.length} {plural(items.length, "zaplanowana", "zaplanowane", "zaplanowanych")} · cały dzień
          </span>
        </div>
      </div>
      <ul class="events-list trips-list">
        {items.map(({ first: t, dates }) => (
          <li>
            <button type="button" class="trip-link" onClick={() => onPick(t.date)}>
              <span class="events-date">
                {dates.map((d) => dayMonth(d)).join(" lub ")}{" "}
                <span class="events-wd">{t.tentative ? "do potwierdzenia" : weekdayShort(t.date)}</span>
              </span>
              <span class="trip-text">
                <span class="trip-title">{t.title}</span>
                {t.project && <span class="muted small">{t.project}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p class="muted small">Kliknij wycieczkę, aby przejść do jej miesiąca.</p>
    </div>
  );
}

function weekdayShort(iso: string): string {
  return ["nd", "pn", "wt", "śr", "czw", "pt", "sb"][new Date(`${iso}T12:00:00Z`).getUTCDay()]!;
}

/** „Zajęcia mojego dziecka”: lista z polami wyboru (nowoczesny) albo podsumowanie + edycja (przyjazny). */
function MyActivitiesCard(props: {
  types: ActivityType[];
  selection: Selection | null;
  editing: boolean;
  friendly: boolean;
  onSave: (s: Selection | null) => void;
  onEdit: () => void;
  onCancel: () => void;
}) {
  const chosen = props.types.filter((t) => props.selection?.selected.some((s) => sameKind(s, t.key)));
  const showEditor = props.editing || !props.selection;
  return (
    <section class="panel my-card" id="moje-zajecia" aria-labelledby="moje-title">
      <div class="panel-head">
        <h2 id="moje-title">{props.friendly ? (showEditor ? "Wybierz zajęcia dziecka" : "Moje zajęcia") : "Zajęcia mojego dziecka"}</h2>
        <span class="muted">
          Zajęcia dodatkowe „W krainie zabawy”
          {!props.friendly && props.selection ? ` · wybrane ${chosen.length} z ${props.types.length}` : ""}
        </span>
      </div>
      {showEditor ? (
        <SelectionEditor
          key={props.selection?.selected.join("|") ?? "none"}
          types={props.types}
          selection={props.selection}
          friendly={props.friendly}
          onSave={props.onSave}
          onCancel={props.friendly && props.selection ? props.onCancel : undefined}
        />
      ) : (
        <>
          <div class="chips">
            {chosen.map((t) => (
              <span class={`chip kind-${kindOf(t.name)}`}>{tinyName(t.name)}</span>
            ))}
          </div>
          <div class="btn-row">
            <button type="button" class="btn" onClick={props.onEdit}>
              Zmień wybór
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** Lista rodzajów zajęć grupy z polami do zaznaczenia. */
function SelectionEditor(props: {
  types: ActivityType[];
  selection: Selection | null;
  friendly: boolean;
  onSave: (s: Selection | null) => void;
  onCancel?: () => void;
}) {
  const initiallyChecked = props.types.filter((t) => props.selection?.selected.some((s) => sameKind(s, t.key))).map((t) => t.key);
  const [checked, setChecked] = useState<string[]>(initiallyChecked);
  const toggle = (key: string) => setChecked((c) => (c.includes(key) ? c.filter((k) => k !== key) : [...c, key]));
  const save = () => {
    // Zachowujemy wybór zajęć, których w tym miesiącu nie ma (np. wrócą w następnym).
    const absent = (props.selection?.selected ?? []).filter((s) => !props.types.some((t) => sameKind(t.key, s)));
    const selected = [...checked, ...absent];
    const known = [...new Set([...(props.selection?.known ?? []), ...props.types.map((t) => t.key)])];
    props.onSave(selected.length ? { selected, known } : null);
  };
  return (
    <div class="editor">
      {!props.selection && <p class="muted">Zaznacz zajęcia swojego dziecka – strona będzie domyślnie pokazywać tylko je.</p>}
      <ul class="editor-list">
        {props.types.map((t) => {
          const kind = kindOf(t.name);
          return (
            <li>
              <label class={`editor-row kind-${kind}${checked.includes(t.key) ? " on" : ""}`}>
                <input type="checkbox" checked={checked.includes(t.key)} onChange={() => toggle(t.key)} />
                <span class="kind-dot" aria-hidden="true">
                  <KindIcon kind={kind} size={20} />
                </span>
                <span class="editor-name" title={t.name}>
                  {shortName(t.name)}
                  {t.teachers.length > 0 && <span class="muted editor-teacher">{t.teachers.join(", ")}</span>}
                </span>
                <span class="muted editor-count" aria-label={`${t.count} ${plural(t.count, "termin", "terminy", "terminów")} w tym miesiącu`}>
                  {t.count}×
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <div class="btn-row">
        {props.onCancel && (
          <button type="button" class="btn" onClick={props.onCancel}>
            Anuluj
          </button>
        )}
        <button type="button" class="btn btn-primary btn-grow" onClick={save}>
          {props.friendly ? `Zapisz (${checked.length})` : "Zapisz wybór"}
        </button>
      </div>
      {checked.length > 0 && (
        <button type="button" class="link-btn" onClick={() => setChecked([])}>
          Odznacz wszystkie
        </button>
      )}
      <p class="muted small">Wybór zapisuje się tylko na tym urządzeniu, w tej przeglądarce – nie wysyłamy go nigdzie.</p>
    </div>
  );
}

/**
 * Kalendarz miesiąca. Kropki w kolorach zajęć (pusta = odwołane), kwadracik = wydarzenie.
 * Duża wersja (wygląd przyjazny na komputerze) pokazuje zamiast kropek etykiety zajęć.
 */
function CalendarGrid(props: {
  month: Month;
  byDay: Map<string, DayEntry[]>;
  selected: string | null;
  onSelect: (d: string | null) => void;
  big: boolean;
  ctx: CardContext;
}) {
  const today = todayIso();
  const cells = calendarGrid(props.month);
  const present = new Set<KindKey>();
  let anyCancelled = false;
  for (const items of props.byDay.values())
    for (const i of items)
      if ("activity" in i) {
        present.add(kindOf(i.activity.activity));
        if (i.activity.status === "cancelled") anyCancelled = true;
      }
  const allEvents = [...props.byDay.values()].flatMap((items) => items.filter((i): i is { event: SchoolEvent } => "event" in i));
  const anyEvent = allEvents.some((i) => i.event.kind !== "trip");
  const anyTrip = allEvents.some((i) => i.event.kind === "trip");
  const anyTentative = allEvents.some((i) => i.event.kind === "trip" && i.event.tentative);
  const dayMarksShown = [...props.byDay.values()].map(markOf).filter((m): m is DayMark => m !== null);
  const anyDuty = dayMarksShown.some((m) => m.kind === "duty");
  const anyClosed = dayMarksShown.some((m) => m.kind === "closed");

  return (
    <div class={`calendar-wrap${props.big ? " big" : ""}`}>
      <div class="calendar" role="grid" aria-label={formatMonth(props.month)}>
        {["Pn", "Wt", "Śr", "Cz", "Pt", "Sb", "Nd"].map((d, i) => (
          <div class={`cal-head${i >= 5 ? " weekend" : ""}`} role="columnheader">
            {d}
          </div>
        ))}
        {cells.map((day, index) => {
          if (!day) return <div class="cal-cell empty" />;
          const items = props.byDay.get(day) ?? [];
          const all = items.filter((i): i is { event: SchoolEvent } => "event" in i);
          const events = all.filter((i) => i.event.kind !== "trip");
          const dayTrips = all.filter((i) => i.event.kind === "trip");
          // Pewna wycieczka barwi cały dzień; sama wycieczka do potwierdzenia – przerywana ramka.
          const tripClass = dayTrips.some((i) => !i.event.tentative) ? " trip" : dayTrips.length ? " trip-tentative" : "";
          const acts = items.filter((i): i is DayItem => "activity" in i);
          const mark = markOf(items);
          const weekend = index % 7 >= 5;
          const label = `${formatDay(day)}${
            items.length
              ? `: ${[
                  mark && (mark.kind === "duty" ? "dyżur w przedszkolu" : `${mark.name}, przedszkole nieczynne`),
                  dayTrips.length &&
                    `${dayTrips.length === 1 ? "wycieczka" : `${dayTrips.length} ${plural(dayTrips.length, "wycieczka", "wycieczki", "wycieczek")}`}${
                      tripClass === " trip-tentative" ? " (do potwierdzenia)" : ""
                    }`,
                  events.length && `${events.length} ${plural(events.length, "wydarzenie", "wydarzenia", "wydarzeń")}`,
                  acts.length && `${acts.length} ${plural(acts.length, "zajęcia", "zajęcia", "zajęć")}`,
                ]
                  .filter(Boolean)
                  .join(", ")}`
              : ", brak zajęć"
          }`;
          return (
            <button
              type="button"
              class={`cal-cell${day === today ? " today" : ""}${day === props.selected ? " selected" : ""}${items.length ? " has" : ""}${weekend ? " weekend" : ""}${day < today ? " past" : ""}${tripClass}${mark ? ` ${mark.kind}` : ""}`}
              aria-label={label}
              aria-pressed={props.selected ? day === props.selected : undefined}
              disabled={items.length === 0}
              onClick={() => props.onSelect(day === props.selected ? null : day)}
            >
              <span class="cal-num">{Number(day.slice(8))}</span>
              <span class="dots" aria-hidden="true">
                {dayTrips.length > 0 && <span class="mark-trip" />}
                {events.length > 0 && <span class="dot-event" />}
                {acts.slice(0, 3).map((i) => (
                  <span class={`dot kind-${kindOf(i.activity.activity)}${i.movedAway || i.activity.status === "cancelled" ? " hollow" : ""}`} />
                ))}
              </span>
              {props.big && (
                <span class="pills" aria-hidden="true">
                  {mark?.kind === "duty" && (
                    <span class="pill pill-duty">
                      <DutyIcon size={13} />
                      Dyżur
                    </span>
                  )}
                  {mark?.kind === "closed" && <span class="cal-holiday">{mark.name}</span>}
                  {dayTrips.map((e) => (
                    <span class="pill pill-trip">
                      <BusIcon size={13} />
                      {e.event.title}
                    </span>
                  ))}
                  {events.map((e) => (
                    <span class="pill pill-event">{e.event.title}</span>
                  ))}
                  {acts.map((i) => (
                    <span class={`pill kind-${kindOf(i.activity.activity)}${i.movedAway || i.activity.status === "cancelled" ? " cancelled" : ""}`}>
                      {props.ctx.mine(i.activity) && !i.movedAway && i.activity.status !== "cancelled" ? "★ " : ""}
                      {tinyName(i.activity.activity)}
                    </span>
                  ))}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div class="legend legend-dots">
        {anyDuty && (
          <span class="legend-item">
            <span class="legend-duty" />
            Dyżur w przedszkolu
          </span>
        )}
        {anyClosed && (
          <span class="legend-item">
            <span class="legend-closed" />
            Święto, przedszkole nieczynne
          </span>
        )}
        <span class="legend-item">
          <span class="legend-weekend" />
          Sobota i niedziela
        </span>
        {anyTrip && (
          <span class="legend-item legend-strong">
            <span class="mark-trip" />
            Wycieczka – cały dzień
          </span>
        )}
        {anyTentative && (
          <span class="legend-item">
            <span class="legend-tentative" />
            do potwierdzenia
          </span>
        )}
        {anyEvent && (
          <span class="legend-item legend-strong">
            <span class="dot-event" />
            Wydarzenie w grupie
          </span>
        )}
        {KNOWN_KINDS.filter((k) => present.has(k.key)).map((k) => (
          <span class="legend-item">
            <span class={`dot kind-${k.key}`} />
            {k.tiny}
          </span>
        ))}
        {present.has("other") && (
          <span class="legend-item">
            <span class="dot kind-other" />
            Inne zajęcia
          </span>
        )}
        {anyCancelled && (
          <span class="legend-item muted">
            <span class="dot hollow kind-other" />
            pusta kropka = odwołane
          </span>
        )}
      </div>
      {props.big && (
        <div class="legend legend-pills">
          {anyDuty && (
            <span class="legend-item">
              <span class="legend-duty" />
              dyżur w przedszkolu
            </span>
          )}
          {anyClosed && (
            <span class="legend-item">
              <span class="legend-closed" />
              święto, przedszkole nieczynne
            </span>
          )}
          <span class="legend-item">
            <span class="legend-weekend" />
            sobota i niedziela
          </span>
          {anyTrip && (
            <span class="legend-item">
              <span class="pill pill-trip">
                <BusIcon size={13} />
                Wycieczka
              </span>
              cały dzień, poza przedszkolem
            </span>
          )}
          {anyTentative && (
            <span class="legend-item">
              <span class="legend-tentative" />
              do potwierdzenia
            </span>
          )}
          {anyEvent && (
            <span class="legend-item">
              <span class="pill pill-event">Wydarzenie</span>wydarzenie w grupie
            </span>
          )}
          <span class="legend-item">
            <span class="legend-today" />
            dziś
          </span>
          <span class="legend-item">
            <span class="legend-selected" />
            wybrany dzień
          </span>
          {anyCancelled && (
            <span class="legend-item">
              <span class="pill cancelled">Odwołane</span>odwołane
            </span>
          )}
          <span class="legend-item">
            <span class="legend-star">★</span>moje zajęcia
          </span>
        </div>
      )}
    </div>
  );
}
