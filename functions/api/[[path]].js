/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Silk accounts and the clipboard handed from a phone to a computer. Clips are
// encrypted on the device with a key this server never receives.

const SESSION_MS = 90 * 24 * 3600 * 1000;
const CLIP_MS = 20 * 60 * 1000;
// A clip is base64 text, stored in rows of this size. The largest holds a
// 10 MB picture.
const PART = 1000000;
const MAX_CLIP = 14000000;
const MAX_TABS = 200000;
const TABS_MS = 30 * 24 * 3600 * 1000;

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

  // Search suggestions, fetched here so DuckDuckGo doesn't see the phone's
  // address. Nothing is stored.
  if (route == "GET /api/suggest") {
    const q = (url.searchParams.get("q") || "").slice(0, 100);
    if (!q) {
      return reply([]);
    }
    const response = await fetch(
      "https://duckduckgo.com/ac/?type=list&q=" + encodeURIComponent(q)
    );
    const [, words] = response.ok ? await response.json() : [q, []];
    return reply(words.slice(0, 8));
  }

  let body = {};
  if (
    request.method == "POST" &&
    !["/api/clip", "/api/tabs"].includes(url.pathname)
  ) {
    const text = await request.text();
    if (text.length > 1000) {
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
      if (Number(request.headers.get("Content-Length")) > MAX_CLIP) {
        return fail("too-large", 413);
      }
      const data = await request.text();
      if (!data) {
        return fail("bad-request", 400);
      }
      if (data.length > MAX_CLIP) {
        return fail("too-large", 413);
      }
      const now = Date.now();
      const statements = [
        db.prepare("DELETE FROM clip_parts WHERE user_id = ?").bind(userId),
        db
          .prepare(
            `INSERT INTO clips VALUES (?1, ?2, ?2)
             ON CONFLICT (user_id) DO UPDATE SET
               seq = max(seq + 1, ?2), created = ?2`
          )
          .bind(userId, now),
      ];
      for (let n = 0; n * PART < data.length; n++) {
        statements.push(
          db
            .prepare("INSERT INTO clip_parts VALUES (?, ?, ?)")
            .bind(userId, n, data.slice(n * PART, (n + 1) * PART))
        );
      }
      await db.batch(statements);
      return reply({});
    }
    case "GET /api/clip": {
      const expired = Date.now() - CLIP_MS;
      await db.batch([
        db
          .prepare(
            `DELETE FROM clip_parts WHERE user_id IN
               (SELECT user_id FROM clips WHERE created < ?)`
          )
          .bind(expired),
        db.prepare("DELETE FROM clips WHERE created < ?").bind(expired),
      ]);
      const clip = await db
        .prepare("SELECT seq FROM clips WHERE user_id = ? AND seq > ?")
        .bind(userId, Number(url.searchParams.get("after")) || 0)
        .first();
      if (!clip) {
        return new Response(null, { status: 204 });
      }
      const { results } = await db
        .prepare("SELECT data FROM clip_parts WHERE user_id = ? ORDER BY n")
        .bind(userId)
        .all();
      return new Response(results.map(part => part.data).join(""), {
        headers: { "Cache-Control": "no-store", "X-Clip-Seq": clip.seq },
      });
    }
    case "POST /api/tabs": {
      const device = url.searchParams.get("device");
      if (!/^[0-9a-f]{16}$/.test(device)) {
        return fail("bad-request", 400);
      }
      const data = await request.text();
      if (data.length > MAX_TABS) {
        return fail("too-large", 413);
      }
      // An empty body stops sharing this computer's tabs.
      await (
        data
          ? db
              .prepare(
                `INSERT INTO tabs VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (user_id, device) DO UPDATE SET
                   data = ?3, updated = ?4`
              )
              .bind(userId, device, data, Date.now())
          : db
              .prepare("DELETE FROM tabs WHERE user_id = ? AND device = ?")
              .bind(userId, device)
      ).run();
      return reply({});
    }
    case "GET /api/tabs": {
      await db
        .prepare("DELETE FROM tabs WHERE updated < ?")
        .bind(Date.now() - TABS_MS)
        .run();
      const { results } = await db
        .prepare(
          `SELECT data, updated FROM tabs WHERE user_id = ?
           ORDER BY updated DESC LIMIT 10`
        )
        .bind(userId)
        .all();
      return reply({ devices: results });
    }
    case "POST /api/logout":
      await db
        .prepare("DELETE FROM sessions WHERE token_hash = ?")
        .bind(tokenHash)
        .run();
      return reply({});
    case "POST /api/delete":
      await db.batch(
        ["clips", "clip_parts", "tabs", "sessions"]
          .map(t => db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(userId))
          .concat(db.prepare("DELETE FROM users WHERE id = ?").bind(userId))
      );
      return reply({});
  }
  return fail("not-found", 404);
}
