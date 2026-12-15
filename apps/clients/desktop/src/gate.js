"use strict";
const byId = (id) => document.getElementById(id);
const action = byId("action");
const cancel = byId("cancel");
let timer;
const views = {
  ready: ["Logga in med ditt jobbkonto i webbläsaren för att använda Stringer på den här datorn.", "Koppla den här datorn", "Du får en engångskod i nästa steg."],
  connecting: ["Hämtar en engångskod …"],
  checking: ["Kontrollerar anslutningen …"],
  waiting: ["Ange koden i webbläsaren och godkänn kopplingen.", "Öppna webbläsaren igen", "Dela aldrig koden. Använd den bara på\nstringer.notisenmedia.se/koppla-app"],
  expired: ["Kopplingen avbröts eller koden gick ut.", "Hämta en ny kod"],
  limited: ["För många försök. Vänta en stund och försök sedan igen.", "Försök igen"],
  error: ["Det gick inte att koppla datorn. Kontrollera din anslutning och försök igen.", "Försök igen"],
  offline: ["Stringer svarar inte just nu. Kontrollera din anslutning och försök igen.", "Anslut igen"],
};
window.stringer.watch(({ state, code, expires, manual }) => {
  clearInterval(timer);
  const [text, label, hint] = views[state];
  byId("description").textContent = manual ? "Öppna stringer.notisenmedia.se/koppla-app och ange koden." : text;
  byId("hint").textContent = hint || "";
  byId("ticket").hidden = state !== "waiting";
  byId("code").textContent = code || "";
  if (state === "waiting") {
    const update = () => {
      const remaining = Math.max(0, Math.ceil((expires - Date.now()) / 1000));
      byId("remaining").textContent = Math.floor(remaining / 60) + ":" + String(remaining % 60).padStart(2, "0");
    };
    update();
    timer = setInterval(update, 1000);
  }
  action.hidden = !label;
  cancel.hidden = state !== "waiting" && state !== "connecting";
  action.textContent = label || "";
  action.onclick = state === "waiting" ? window.stringer.open :
    state === "offline" || state === "error" ? window.stringer.retry : window.stringer.begin;
  cancel.onclick = window.stringer.cancel;
});
