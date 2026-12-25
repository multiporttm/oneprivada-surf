/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const $ = id => document.getElementById(id);
const bytes = new TextEncoder();
const base64 = buffer =>
  btoa(Array.from(new Uint8Array(buffer), b => String.fromCharCode(b)).join(""));

const ERRORS = {
  "name-taken": "That username is taken.",
  "wrong-login": "Wrong username or password.",
  "try-later": "Too many tries. Wait a while, then try again.",
  "signed-out": "You were signed out. Sign in again.",
  "too-large": "That text is too long.",
};

// The first half of the derived bits signs in; the second half never leaves
// the device and encrypts what is sent.
async function derive(username, password) {
  const material = await crypto.subtle.importKey(
    "raw", bytes.encode(password), "PBKDF2", false, ["deriveBits"]
  );
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: bytes.encode("silk-account-v1:" + username),
        iterations: 600000,
      },
      material,
      512
    )
  );
  return {
    authKey: [...bits.slice(0, 32)].map(b => b.toString(16).padStart(2, "0")).join(""),
    key: await crypto.subtle.importKey(
      "raw", bits.slice(32), "AES-GCM", false, ["encrypt"]
    ),
  };
}

// The key is kept where page scripts can use it but not read it.
function store(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("silk-account", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("account");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const transaction = open.result.transaction("account", mode);
      const request = run(transaction.objectStore("account"));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error);
    };
  });
}

async function api(path, body, token) {
  const response = await fetch("../api/" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token && { Authorization: "Bearer " + token }),
    },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.error);
  }
  return result;
}

let account;

function show(next) {
  account = next;
  $("sign-in").hidden = !!account;
  $("send").hidden = !account;
  $("who").textContent = account?.username || "";
}

async function forget() {
  await store("readwrite", s => s.delete("me"));
  show(null);
}

async function attempt(run) {
  $("status").textContent = "Working…";
  try {
    $("status").textContent = (await run()) || "";
  } catch (error) {
    if (error.message == "signed-out") {
      await forget();
    }
    $("status").textContent =
      ERRORS[error.message] || "Couldn't reach Silk. Check your connection.";
  }
}

$("sign-in").addEventListener("submit", event => {
  event.preventDefault();
  const action = event.submitter?.value || "login";
  attempt(async () => {
    const username = $("username").value.trim().toLowerCase();
    const { authKey, key } = await derive(username, $("password").value);
    const { token } = await api(action, { username, authKey });
    const me = { username, token, key };
    await store("readwrite", s => s.put(me, "me"));
    $("password").value = "";
    show(me);
  });
});

$("send").addEventListener("submit", event => {
  event.preventDefault();
  attempt(async () => {
    const text = $("clip").value;
    if (!text) {
      return "Paste something first.";
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv }, account.key, bytes.encode(text)
    );
    await api("clip", { iv: base64(iv), data: base64(data) }, account.token);
    $("clip").value = "";
    return "Sent. It waits 10 minutes for your computer.";
  });
});

$("sign-out").addEventListener("click", () => {
  attempt(async () => {
    await api("logout", {}, account.token);
    await forget();
  });
});

$("delete").addEventListener("click", () => {
  if (!confirm("Delete your Silk account?")) {
    return;
  }
  attempt(async () => {
    await api("delete", {}, account.token);
    await forget();
    return "Account deleted.";
  });
});

store("readonly", s => s.get("me")).then(show, () => show(null));
