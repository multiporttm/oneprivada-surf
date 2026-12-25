/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// A browser's tabs, address bar and menu. Silk's own pages show inside it;
// other websites can't be framed, so they open in the system's view.

const byId = id => document.getElementById(id);
const load = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) || fallback;
  } catch {
    return fallback;
  }
};
const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));

const TITLES = {
  home: "New tab",
  send: "Send to computer",
  synced: "Computer tabs",
  game: "8-Bit Challenge",
  looks: "Browser look",
};
const VIEWS = { send: "account" };
const SEARCH = "https://duckduckgo.com/?q=";
const ANDROID = document.body.dataset.platform == "android";
// This script and the game are shared with /AndroidApp/.
const GAME = new URL("game.html", document.currentScript.src).href;

const newTab = (entry = { view: "home" }) => ({ history: [entry], index: 0 });
const state = load("silk-tabs", { active: 0, list: [newTab()] });
const tab = () => state.list[state.active];
const current = () => tab().history[tab().index];

function titleOf(entry) {
  if (entry.view != "page") {
    return TITLES[entry.view];
  }
  const url = new URL(entry.url);
  return entry.url.startsWith(SEARCH)
    ? url.searchParams.get("q")
    : url.hostname.replace(/^www\./, "");
}

function destination(text) {
  if (/^https?:\/\//i.test(text) && URL.canParse(text)) {
    return text;
  }
  if (/^[^\s/]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(text)) {
    return "https://" + text;
  }
  return SEARCH + encodeURIComponent(text);
}

const element = (name, properties) =>
  Object.assign(document.createElement(name), properties);

function renderTabs() {
  byId("tabs").replaceChildren(
    ...state.list.map((each, i) => {
      const title = titleOf(each.history[each.index]);
      const holder = element("div", {
        className: i == state.active ? "tab selected" : "tab",
      });
      const select = element("button", {
        type: "button",
        className: "title",
        textContent: title,
        role: "tab",
        ariaSelected: i == state.active,
      });
      const close = element("button", {
        type: "button",
        className: "close",
        textContent: "×",
        ariaLabel: "Close " + title,
      });
      select.addEventListener("click", () => {
        state.active = i;
        render();
      });
      close.addEventListener("click", () => {
        state.list.splice(i, 1);
        if (!state.list.length) {
          state.list.push(newTab());
        }
        if (i < state.active || state.active >= state.list.length) {
          state.active--;
        }
        render();
      });
      holder.append(select, close);
      return holder;
    })
  );
}

function renderRecent() {
  const list = document.querySelector("#recent ul");
  list.replaceChildren(
    ...load("silk-recent", []).map(url => {
      const item = element("li");
      const link = element("a", {
        href: url,
        textContent: url.replace(/^https:\/\/(www\.)?|\/$/g, ""),
      });
      link.addEventListener("click", event => {
        event.preventDefault();
        visit(url);
      });
      item.append(link);
      return item;
    })
  );
  byId("recent").hidden = !list.children.length;
}

function render() {
  const entry = current();
  const shown = VIEWS[entry.view] || entry.view;
  for (const view of document.querySelectorAll("main > .view")) {
    view.hidden = view.id != shown;
  }
  byId("address").value =
    entry.view == "page"
      ? entry.url.startsWith(SEARCH)
        ? titleOf(entry)
        : entry.url
      : "";
  byId("back").disabled = !tab().index;
  byId("forward").disabled = tab().index == tab().history.length - 1;
  if (entry.view == "page") {
    byId("page-host").textContent = titleOf(entry);
    byId("page-url").textContent = entry.url;
  }
  const frame = document.querySelector("#game iframe");
  if (entry.view == "game") {
    if (!frame.getAttribute("src")) {
      frame.src = GAME;
    }
  } else {
    frame.removeAttribute("src");
  }
  if (entry.view == "synced") {
    document.dispatchEvent(new Event("silk-synced"));
  }
  renderTabs();
  renderRecent();
  save("silk-tabs", state);
}

// Goes somewhere in the current tab.
function go(entry) {
  const each = tab();
  each.history = [...each.history.slice(0, each.index + 1), entry].slice(-20);
  each.index = each.history.length - 1;
  // Gives Android's back button something to go back through.
  if (ANDROID) {
    history.pushState(null, "");
  }
  render();
}

function visit(url) {
  if (!url.startsWith(SEARCH)) {
    const recent = load("silk-recent", []).filter(u => u != url);
    save("silk-recent", [url, ...recent].slice(0, 8));
  }
  go({ view: "page", url });
  location.href = url;
}

function setLook(look) {
  document.body.dataset.look = look;
  for (const choice of document.querySelectorAll("[data-look]:not(body)")) {
    choice.ariaPressed = choice.dataset.look == look;
  }
}

function showMenu(open) {
  byId("views").hidden = !open;
  byId("menu").setAttribute("aria-expanded", open);
}

function showSuggestions(items) {
  byId("suggestions").replaceChildren(
    ...items.map(({ text, detail, url }) => {
      const item = element("li");
      const button = element("button", { type: "button", textContent: text });
      if (detail) {
        button.append(element("small", { textContent: " — " + detail }));
      }
      button.addEventListener("click", () => {
        showSuggestions([]);
        visit(url);
      });
      item.append(button);
      return item;
    })
  );
  byId("suggestions").hidden = !items.length;
}

let typing;
async function suggest() {
  const text = byId("address").value.trim();
  clearTimeout(typing);
  if (!text) {
    showSuggestions([]);
    return;
  }
  typing = setTimeout(async () => {
    const lower = text.toLowerCase();
    // Addresses already known on this phone, then DuckDuckGo's suggestions.
    const known = [
      ...load("silk-recent", []).map(url => ({ url, title: url, from: "Recent" })),
      ...(window.silkComputerTabs || []),
    ]
      .filter(t => (t.title + " " + t.url).toLowerCase().includes(lower))
      .slice(0, 3)
      .map(t => ({ text: t.title, detail: t.from, url: t.url }));
    let words = [];
    // What looks like an address is not sent anywhere.
    if (destination(text).startsWith(SEARCH)) {
      try {
        const response = await fetch("../api/suggest?q=" + encodeURIComponent(text));
        words = await response.json();
      } catch {}
    }
    if (byId("address").value.trim() == text) {
      showSuggestions([
        ...known,
        ...words.map(w => ({ text: w, url: SEARCH + encodeURIComponent(w) })),
      ]);
    }
  }, 200);
}

// The game's own link back would load this app inside itself.
document.querySelector("#game iframe").addEventListener("load", event => {
  event.target.contentDocument?.querySelector("header a")?.remove();
});

byId("address").addEventListener("input", suggest);
byId("go").addEventListener("submit", event => {
  event.preventDefault();
  const text = byId("address").value.trim();
  clearTimeout(typing);
  showSuggestions([]);
  if (text) {
    byId("address").blur();
    visit(destination(text));
  }
});

byId("new-tab").addEventListener("click", () => {
  state.list.push(newTab());
  state.active = state.list.length - 1;
  render();
});
byId("back").addEventListener("click", () => {
  tab().index--;
  render();
});
byId("forward").addEventListener("click", () => {
  tab().index++;
  render();
});
byId("reload").addEventListener("click", () => {
  if (current().view == "page") {
    location.href = current().url;
  } else {
    document.querySelector("#game iframe").removeAttribute("src");
    render();
  }
});
byId("visit").addEventListener("click", () => (location.href = current().url));
byId("menu").addEventListener("click", () => showMenu(byId("views").hidden));
byId("clear").addEventListener("click", () => {
  localStorage.removeItem("silk-recent");
  renderRecent();
});

document.addEventListener("click", event => {
  if (!event.target.closest("#toolbar")) {
    showMenu(false);
    showSuggestions([]);
  }
  const open = event.target.closest("[data-open]")?.dataset.open;
  if (open) {
    showMenu(false);
    if (open == "new") {
      byId("new-tab").click();
    } else {
      go({ view: open });
    }
  }
  const look = event.target.closest("button[data-look]")?.dataset.look;
  if (look) {
    setLook(look);
    save("silk-look", look);
    go({ view: "home" });
  }
});

function installed() {
  return (
    navigator.standalone || matchMedia("(display-mode: standalone)").matches
  );
}
byId("install").hidden = installed();

setLook(load("silk-look", "firefox"));
if (ANDROID) {
  addEventListener("popstate", () => {
    showMenu(false);
    showSuggestions([]);
    if (tab().index) {
      tab().index--;
      render();
    }
  });

  // Chrome offers its own install prompt, shown from our button.
  let prompt;
  addEventListener("beforeinstallprompt", event => {
    event.preventDefault();
    prompt = event;
    document.querySelector(".install-now").hidden = false;
  });
  document.querySelector(".install-now").addEventListener("click", async () => {
    await prompt.prompt();
    welcomeStep("account");
  });
}

// The first visit is welcomed, asked for a look, then offered an account.
function welcomeStep(name) {
  for (const section of document.querySelectorAll("#welcome section")) {
    section.hidden = section.dataset.step != name;
  }
}

byId("welcome").addEventListener("click", event => {
  const { next, pick, done } = event.target.closest("button")?.dataset ?? {};
  if (next) {
    welcomeStep(next);
  } else if (pick) {
    setLook(pick);
    save("silk-look", pick);
    welcomeStep(installed() ? "account" : "install");
  } else if (done) {
    byId("welcome").hidden = true;
    save("silk-welcomed", true);
    go({ view: done });
  }
});
byId("welcome").hidden = load("silk-welcomed", false);
// account.js loads after this and answers the synced tabs event.
addEventListener("DOMContentLoaded", render);
