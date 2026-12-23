/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const list = document.querySelector("#recent ul");
const read = () => JSON.parse(localStorage.getItem("silk-recent") || "[]");

function render() {
  list.replaceChildren(
    ...read().map(url => {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = url;
      link.textContent = url.replace(/^https:\/\/(www\.)?|\/$/g, "");
      item.append(link);
      return item;
    })
  );
  document.getElementById("recent").hidden = !list.children.length;
}

function destination(text) {
  if (/^https?:\/\//i.test(text)) {
    return text;
  }
  if (/^[^\s/]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(text)) {
    return "https://" + text;
  }
  return "https://duckduckgo.com/?q=" + encodeURIComponent(text);
}

document.getElementById("go").addEventListener("submit", event => {
  event.preventDefault();
  const text = document.getElementById("address").value.trim();
  if (!text) {
    return;
  }
  const url = destination(text);
  if (!url.startsWith("https://duckduckgo.com/?q=")) {
    const recent = [url, ...read().filter(u => u != url)].slice(0, 8);
    localStorage.setItem("silk-recent", JSON.stringify(recent));
    render();
  }
  location.href = url;
});

document.getElementById("clear").addEventListener("click", () => {
  localStorage.removeItem("silk-recent");
  render();
});

document.getElementById("install").hidden =
  navigator.standalone || matchMedia("(display-mode: standalone)").matches;

render();
