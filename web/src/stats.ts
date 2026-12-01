// Licznik odwiedzin: Cloudflare Web Analytics (bez ciasteczek). Wyniki: panel Cloudflare → Web Analytics.
// Urządzenie właścicielki można pominąć: adres strony z ?statystyki=nie (z powrotem: ?statystyki=tak).

/** Token z panelu Cloudflare (nie jest tajny – widać go w kodzie strony). Pusty = licznik wyłączony. */
export const STATS_TOKEN: string = "46948966b3fc4500b8ae245373ac5feb";
const STATS_HOST = "wilczki-kalendarz.pages.dev";
const SKIP_KEY = "pominStatystyki";

/** Liczymy tylko prawdziwą stronę (nie podgląd) i tylko urządzenia, których nie wyłączono. */
export function shouldCount(host: string, token: string, skipped: boolean): boolean {
  return token !== "" && host === STATS_HOST && !skipped;
}

/** „?statystyki=nie” → true (pomijaj), „?statystyki=tak” → false, w innym wypadku null (bez zmian). */
export function skipChoice(search: string): boolean | null {
  const value = new URLSearchParams(search).get("statystyki");
  return value === "nie" ? true : value === "tak" ? false : null;
}

export function startStats() {
  const choice = skipChoice(location.search);
  let skipped = choice ?? false;
  try {
    if (choice === true) localStorage.setItem(SKIP_KEY, "1");
    else if (choice === false) localStorage.removeItem(SKIP_KEY);
    const saved = localStorage.getItem(SKIP_KEY) === "1";
    if (choice !== null) alert(saved ? "To urządzenie nie będzie liczone w statystykach." : "To urządzenie będzie liczone w statystykach.");
    skipped = saved;
  } catch {
    if (choice === true) alert("Nie udało się zapamiętać wyboru na tym urządzeniu.");
  }
  if (!shouldCount(location.hostname, STATS_TOKEN, skipped)) return;
  const script = document.createElement("script");
  script.type = "module";
  script.src = "https://static.cloudflareinsights.com/beacon.min.js";
  // Bez „spa”: zmiana zakładki na stronie to nadal jedna wizyta.
  script.setAttribute("data-cf-beacon", JSON.stringify({ token: STATS_TOKEN, spa: false }));
  document.body.append(script);
}
