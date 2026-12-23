// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// Copyright (c) 2026 Multiport

const tour = document.querySelector(".tour");
const buttons = [...tour.querySelectorAll(".steps button")];
const shots = [...tour.querySelectorAll(".shot")];

function show(index) {
  buttons.forEach((button, i) =>
    button.setAttribute("aria-current", i == index ? "step" : "false")
  );
  shots.forEach((shot, i) => shot.classList.toggle("current", i == index));
}

buttons.forEach((button, i) => button.addEventListener("click", () => show(i)));

// The ring around the number is the timer: when it closes, move on.
tour.addEventListener("animationend", event => {
  if (event.animationName == "ring") {
    const index = buttons.findIndex(b => b.contains(event.target));
    show((index + 1) % buttons.length);
  }
});

tour.classList.add("live");
show(0);
