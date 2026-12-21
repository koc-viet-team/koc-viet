import assert from "node:assert/strict";
import test from "node:test";
import {
  BOOK_INTENT_KEY,
  BOOK_INTENT_TTL_MS,
  canViewKocProfile,
  intentHash,
  parseKocHash,
  peekBookIntent,
  rememberBookIntent,
  takeBookIntent,
} from "./book-intent.js";

const ID = "4b01aad8-3b76-4fc6-9362-72cdfaf8f57b";

function memoryStore() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

test("profile hash keeps the KOC id clean when V-HUB adds ?ref=vhub", () => {
  assert.deepEqual(parseKocHash(`#/koc/${ID}?ref=vhub`), { id: ID, ref: "vhub" });
  assert.deepEqual(parseKocHash(`#/koc/${ID}`), { id: ID, ref: "" });
  assert.equal(parseKocHash(`#/koc/${ID}?ref=<script>`).ref, "");
});

test("remembered KOC comes back once after login", () => {
  const store = memoryStore();
  assert.equal(rememberBookIntent(ID, "vhub", { store, now: 1000 }), true);
  assert.deepEqual(peekBookIntent({ store, now: 2000 }), { id: ID, ref: "vhub", at: 1000, kind: "book" });
  assert.equal(takeBookIntent({ store, now: 2000 }).id, ID);
  assert.equal(takeBookIntent({ store, now: 2000 }), null);
});

test("only a KOC UUID is stored, never a path", () => {
  const store = memoryStore();
  assert.equal(rememberBookIntent("../../admin", "", { store }), false);
  assert.equal(rememberBookIntent("https://evil.example", "", { store }), false);
  assert.equal(store.getItem(BOOK_INTENT_KEY), null);
  store.setItem(BOOK_INTENT_KEY, JSON.stringify({ id: "#/admin", at: Date.now() }));
  assert.equal(takeBookIntent({ store }), null);
  store.setItem(BOOK_INTENT_KEY, "{not json");
  assert.equal(takeBookIntent({ store }), null);
});

test("intent expires after the approval window", () => {
  const store = memoryStore();
  rememberBookIntent(ID, "", { store, now: 0 });
  assert.equal(peekBookIntent({ store, now: BOOK_INTENT_TTL_MS - 1 })?.id, ID);
  assert.equal(takeBookIntent({ store, now: BOOK_INTENT_TTL_MS }), null);
  assert.equal(store.getItem(BOOK_INTENT_KEY), null);
});

test("guest who clicked a KOC card returns to that profile after login", () => {
  const store = memoryStore();
  rememberBookIntent(ID, "", { store, kind: "view" });
  const intent = takeBookIntent({ store });
  assert.equal(intent.kind, "view");
  assert.equal(intentHash(intent), `#/koc/${ID}`);
});

test("booking intent still opens the booking form; unknown kinds fall back to booking", () => {
  const store = memoryStore();
  rememberBookIntent(ID, "vhub", { store });
  assert.equal(intentHash(takeBookIntent({ store })), `#/find?book=${ID}`);
  rememberBookIntent(ID, "", { store, kind: "javascript:alert(1)" });
  assert.equal(intentHash(takeBookIntent({ store })), `#/find?book=${ID}`);
  store.setItem(BOOK_INTENT_KEY, JSON.stringify({ id: ID, at: Date.now() }));
  assert.equal(takeBookIntent({ store }).kind, "book");
  assert.equal(intentHash(null), "");
  assert.equal(intentHash({ id: "#/admin", kind: "view" }), "");
});

test("only business and admin accounts may open KOC profiles", () => {
  assert.equal(canViewKocProfile({ role: "business" }), true);
  assert.equal(canViewKocProfile({ role: "admin" }), true);
  assert.equal(canViewKocProfile({ role: "koc" }), false);
  assert.equal(canViewKocProfile({ role: "partner" }), false);
  assert.equal(canViewKocProfile(null), false);
  assert.equal(canViewKocProfile(undefined), false);
});
