import { Router } from "express";
import { getSetting, setSetting, transaction } from "../db.js";
import { httpError } from "../http.js";
import { showToast } from "../notify.js";

export const settingsRouter = Router();

// Modes d'envoi : brouillon pré-rempli (Gmail / Outlook.com dans le navigateur,
// ou mailto: pour un client installé) ou envoi direct par SMTP depuis l'app.
const SEND_MODES = ["gmail", "outlook", "mailto", "smtp"];

function parsePortals(raw) {
  try {
    const arr = JSON.parse(raw || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

function currentSettings() {
  return {
    delaiRelance: Number(getSetting("delai_relance", 7)),
    mailOpenMode: getSetting("mail_open_mode", "gmail"),
    meNom: getSetting("me_nom", ""),
    meTel: getSetting("me_tel", ""),
    notifWindows: getSetting("notif_windows", "1") === "1",
    customPortals: parsePortals(getSetting("custom_portals", "[]")),
  };
}

// Renvoie la valeur si la condition est vraie, sinon refuse la requête
const check = (ok, value, message) => { if (!ok) throw httpError(400, message); return value; };
const identity = v => check(String(v).trim().length <= 80, String(v).trim(), "Valeur trop longue (80 caractères maximum)");

function cleanPortal(p) {
  const name = String(p?.name ?? "").trim().slice(0, 40);
  const url = String(p?.url ?? "").trim();
  check(name && /^https?:\/\//i.test(url) && url.length <= 500, null, "Chaque source doit avoir un nom et une URL http(s) valide");
  return { id: String(p?.id || name.toLowerCase().replace(/[^a-z0-9]+/g, "-")).slice(0, 40), name, url };
}

// Clé de l'API → [clé en base, valeur à enregistrer (ou erreur 400)]
const FIELDS = {
  delaiRelance: ["delai_relance", v => check(Number.isInteger(Number(v)) && v >= 1 && v <= 60, Number(v), "delaiRelance doit être un entier entre 1 et 60")],
  mailOpenMode: ["mail_open_mode", v => check(SEND_MODES.includes(v), v, "Mode d'envoi invalide (gmail, outlook, mailto ou smtp)")],
  meNom: ["me_nom", identity],
  meTel: ["me_tel", identity],
  notifWindows: ["notif_windows", v => (v ? "1" : "0")],
  customPortals: ["custom_portals", v => JSON.stringify(
    check(Array.isArray(v) && v.length <= 20, v, "customPortals doit contenir au plus 20 sources").map(cleanPortal))],
};

// Tout ou rien : une valeur refusée annule l'enregistrement. `lenient` (import d'un vieil export) l'ignore à la place.
export function saveSettings(b, { lenient = false } = {}) {
  transaction(() => {
    for (const [key, [col, clean]] of Object.entries(FIELDS)) {
      if (b?.[key] === undefined) continue;
      try { setSetting(col, clean(b[key])); } catch (err) { if (!lenient) throw err; }
    }
  });
}

settingsRouter.get("/", (req, res) => res.json(currentSettings()));

settingsRouter.put("/", (req, res) => {
  saveSettings(req.body);
  res.json(currentSettings());
});

settingsRouter.post("/test-notification", (req, res) => {
  showToast("Candym", "Les notifications Windows fonctionnent.", { force: true });
  res.json({ ok: true });
});
