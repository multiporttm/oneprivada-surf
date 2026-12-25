/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const $ = id => document.getElementById(id);
const bytes = new TextEncoder();
const MAX_BYTES = 10 * 1000 * 1000;
const KEPT_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

const ERRORS = {
  "name-taken": "That username is taken.",
  "wrong-login": "Wrong username or password.",
  "try-later": "Too many tries. Wait a while, then try again.",
  "signed-out": "You were signed out. Sign in again.",
  "too-large": "That's too big. The limit is 10 MB.",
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
      "raw", bits.slice(32), "AES-GCM", false, ["encrypt", "decrypt"]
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
  const isText = typeof body == "string";
  const response = await fetch("../api/" + path, {
    method: "POST",
    headers: {
      "Content-Type": isText ? "text/plain" : "application/json",
      ...(token && { Authorization: "Bearer " + token }),
    },
    body: isText ? body : JSON.stringify(body),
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

// Sends the type and the bytes together, encrypted, as base64 of iv + data.
async function send(type, content) {
  const plain = new Blob([type + "\n", content]);
  if (plain.size > MAX_BYTES) {
    throw new Error("too-large");
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, account.key, await plain.arrayBuffer()
  );
  const url = await new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(new Blob([iv, data]));
  });
  await api("clip", url.slice(url.indexOf(",") + 1), account.token);
  return "Sent. It waits 20 minutes for your computer.";
}

// Computers take PNG, JPEG, GIF and WebP; anything else becomes a PNG.
async function sendImage(file) {
  if (KEPT_TYPES.includes(file.type)) {
    return send(file.type, file);
  }
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d").drawImage(bitmap, 0, 0);
  const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  return send("image/png", png);
}

$("send").addEventListener("submit", event => {
  event.preventDefault();
  attempt(async () => {
    const text = $("clip").value;
    if (!text) {
      return "Paste something first.";
    }
    const result = await send("text/plain", text);
    $("clip").value = "";
    return result;
  });
});

$("clip").addEventListener("paste", event => {
  const file = [...event.clipboardData.files].find(f =>
    f.type.startsWith("image/")
  );
  if (file) {
    event.preventDefault();
    attempt(() => sendImage(file));
  }
});

$("picture").addEventListener("change", () => {
  const [file] = $("picture").files;
  if (file) {
    attempt(async () => {
      const result = await sendImage(file);
      $("picture").value = "";
      return result;
    });
  }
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

const unbase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

async function readTabs({ data, updated }) {
  const bytes = unbase64(data);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.subarray(0, 12) },
    account.key,
    bytes.subarray(12)
  );
  return { ...JSON.parse(new TextDecoder().decode(plain)), updated };
}

function listDevice({ device, tabs, updated }) {
  const section = document.createElement("section");
  const heading = document.createElement("h2");
  heading.textContent = `${device} · ${new Date(updated).toLocaleString()}`;
  const list = document.createElement("ul");
  for (const { title, url } of tabs) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = title || url;
    button.addEventListener("click", () => visit(url));
    item.append(button);
    list.append(item);
  }
  section.append(heading, list);
  return section;
}

async function showSynced() {
  const status = $("synced-status");
  $("synced-sign-in").hidden = !!account;
  $("devices").replaceChildren();
  window.silkComputerTabs = [];
  if (!account) {
    status.textContent = "Sign in to see the tabs open in Silk on your computer.";
    return;
  }
  status.textContent = "Loading…";
  try {
    const response = await fetch("../api/tabs", {
      headers: { Authorization: "Bearer " + account.token },
    });
    if (response.status == 401) {
      await forget();
      return showSynced();
    }
    const { devices } = await response.json();
    const read = await Promise.all(devices.map(readTabs));
    $("devices").replaceChildren(...read.map(listDevice));
    window.silkComputerTabs = read.flatMap(d =>
      d.tabs.map(t => ({ ...t, from: d.device }))
    );
    status.textContent = read.length
      ? ""
      : "No tabs yet. Keep Silk open and signed in on your computer.";
  } catch (error) {
    // A sign-in from before synced tabs has a key that can't read them.
    status.textContent =
      error.name == "InvalidAccessError"
        ? "Sign out and in again to see your computer's tabs."
        : "Couldn't load the tabs. Check your connection.";
  }
}

const restored = store("readonly", s => s.get("me")).then(show, () => show(null));
document.addEventListener("silk-synced", () => restored.then(showSynced));
