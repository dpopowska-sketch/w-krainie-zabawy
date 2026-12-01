// Testy licznika odwiedzin (web/src/stats.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldCount, skipChoice } from "../web/src/stats.js";

test("licznik działa tylko na prawdziwej stronie, z tokenem i bez pominięcia", () => {
  assert.equal(shouldCount("wilczki-kalendarz.pages.dev", "t", false), true);
  assert.equal(shouldCount("wilczki-kalendarz.pages.dev", "t", true), false);
  assert.equal(shouldCount("wilczki-kalendarz.pages.dev", "", false), false);
  assert.equal(shouldCount("localhost", "t", false), false);
});

test("wybór urządzenia z adresu", () => {
  assert.equal(skipChoice("?statystyki=nie"), true);
  assert.equal(skipChoice("?statystyki=tak"), false);
  assert.equal(skipChoice(""), null);
  assert.equal(skipChoice("?statystyki=x"), null);
});
