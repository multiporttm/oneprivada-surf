/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Silk accounts and the clipboard handed from a phone to a computer. Clips are
// encrypted on the device with a key this server never receives.

const SESSION_MS = 90 * 24 * 3600 * 1000;
const CLIP_MS = 10 * 60 * 1000;
const MAX_CLIP = 140000;

const reply = (body, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const fail = (error, status) => reply({ error }, status);

const hex = bytes =>
  [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
const sha256 = async text =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));

// Counts a try against `key` and says whether it is within `limit`.
async function allow(db, key, limit, windowMs) {
  const now = Date.now();
  const row = await db
    .prepare(
      `INSERT INTO attempts (key, count, reset) VALUES (?1, 1, ?2)
       ON CONFLICT (key) DO UPDATE SET
         count = CASE WHEN reset < ?3 THEN 1 ELSE count + 1 END,
         reset = CASE WHEN reset < ?3 THEN ?2 ELSE reset END
       RETURNING count`
    )
    .bind(key, now + windowMs, now)
    .first();
  return row.count <= limit;
}

async function startSession(db, userId) {
  const token = random();
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires < ?").bind(Date.now()),
    db
      .prepare("INSERT INTO sessions VALUES (?, ?, ?)")
      .bind(await sha256(token), userId, Date.now() + SESSION_MS),
  ]);
  return reply({ token });
}

export async function onRequest({ request, env }) {
  const db = env.DB;
  const url = new URL(request.url);
  const route = `${request.method} ${url.pathname}`;

  let body = {};
  if (request.method == "POST") {
    const text = await request.text();
    if (text.length > MAX_CLIP + 1000) {
      return fail("too-large", 413);
    }
    try {
      body = JSON.parse(text) || {};
    } catch {
      return fail("bad-request", 400);
    }
  }

  if (route == "POST /api/signup" || route == "POST /api/login") {
    const { username, authKey } = body;
    if (
      !/^[a-z0-9._-]{3,32}$/.test(username) ||
      !/^[0-9a-f]{64}$/.test(authKey)
    ) {
      return fail("bad-request", 400);
    }
    if (route == "POST /api/signup") {
      const ip = await sha256(request.headers.get("CF-Connecting-IP") || "");
      if (!(await allow(db, `signup:${ip}`, 5, 3600000))) {
        return fail("try-later", 429);
      }
      const salt = random();
      const user = await db
        .prepare(
          `INSERT INTO users (username, salt, verifier, created)
           VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`
        )
        .bind(username, salt, await sha256(salt + authKey), Date.now())
        .first();
      return user ? startSession(db, user.id) : fail("name-taken", 409);
    }
    if (!(await allow(db, `login:${username}`, 10, 900000))) {
      return fail("try-later", 429);
    }
    const user = await db
      .prepare("SELECT * FROM users WHERE username = ?")
      .bind(username)
      .first();
    if (!user || (await sha256(user.salt + authKey)) != user.verifier) {
      return fail("wrong-login", 401);
    }
    return startSession(db, user.id);
  }

  const token = request.headers.get("Authorization")?.replace("Bearer ", "");
  const tokenHash = await sha256(token || "");
  const session = await db
    .prepare("SELECT user_id FROM sessions WHERE token_hash = ? AND expires > ?")
    .bind(tokenHash, Date.now())
    .first();
  if (!session) {
    return fail("signed-out", 401);
  }
  const userId = session.user_id;

  switch (route) {
    case "POST /api/clip": {
      const { iv, data } = body;
      if (typeof iv != "string" || iv.length > 24 || typeof data != "string") {
        return fail("bad-request", 400);
      }
      if (data.length > MAX_CLIP) {
        return fail("too-large", 413);
      }
      const now = Date.now();
      await db
        .prepare(
          `INSERT INTO clips VALUES (?1, ?2, ?3, ?4, ?2)
           ON CONFLICT (user_id) DO UPDATE SET
             seq = max(seq + 1, ?2), iv = ?3, data = ?4, created = ?2`
        )
        .bind(userId, now, iv, data)
        .run();
      return reply({});
    }
    case "GET /api/clip": {
      await db
        .prepare("DELETE FROM clips WHERE created < ?")
        .bind(Date.now() - CLIP_MS)
        .run();
      const clip = await db
        .prepare(
          "SELECT seq, iv, data FROM clips WHERE user_id = ? AND seq > ?"
        )
        .bind(userId, Number(url.searchParams.get("after")) || 0)
        .first();
      return reply({ clip, now: Date.now() });
    }
    case "POST /api/logout":
      await db
        .prepare("DELETE FROM sessions WHERE token_hash = ?")
        .bind(tokenHash)
        .run();
      return reply({});
    case "POST /api/delete":
      await db.batch(
        ["clips", "sessions"]
          .map(t => db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(userId))
          .concat(db.prepare("DELETE FROM users WHERE id = ?").bind(userId))
      );
      return reply({});
  }
  return fail("not-found", 404);
}
