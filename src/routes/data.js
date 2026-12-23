// Import d'une sauvegarde JSON et réinitialisation depuis le seed.
import { Router } from "express";
import { db, resetFromSeed, backupDb, transaction, cancelPending } from "../db.js";
import { httpError } from "../http.js";
import { safeUrl } from "../security.js";
import { insertEntreprise } from "./entreprises.js";
import { KINDS } from "./templates.js";
import { saveSettings } from "./settings.js";
import { emit } from "../events.js";

export const dataRouter = Router();

// Remplace toutes les données par celles d'un export JSON de l'app
// (compatible avec les exports des anciennes versions).
dataRouter.post("/import", (req, res) => {
  const { entreprises, templates, settings } = req.body ?? {};
  if (!Array.isArray(entreprises)) throw httpError(400, "Format invalide — attendu : un export JSON de cette app");
  backupDb("avant-import");
  let count = 0;
  transaction(() => {
    db.exec("DELETE FROM historique; DELETE FROM tags; DELETE FROM entreprises;");
    // Modèles d'abord, en gardant leurs ids : l'historique y fait référence (statistiques par modèle).
    if (Array.isArray(templates) && templates.length) {
      db.exec("DELETE FROM templates;");
      const insTpl = db.prepare("INSERT INTO templates (id, name, subject, body, kind) VALUES (?, ?, ?, ?, ?)");
      for (const t of templates) {
        insTpl.run(Number.isInteger(t.id) ? t.id : null, String(t.name ?? "Sans nom"), String(t.subject ?? ""),
          String(t.body ?? ""), KINDS.includes(t.kind) ? t.kind : "autre");
      }
    }
    const tplIds = new Set(db.prepare("SELECT id FROM templates").all().map(t => t.id));
    const insHist = db.prepare("INSERT INTO historique (entreprise_id, date, type, moyen, note, template_id) VALUES (?, ?, ?, ?, ?, ?)");
    for (const e of entreprises) {
      if (!String(e?.nom ?? "").trim()) continue;
      const id = insertEntreprise({ ...e, url: safeUrl(e.url) });
      count++;
      for (const h of Array.isArray(e.historique) ? e.historique : []) {
        insHist.run(id, String(h.date ?? new Date().toISOString()), String(h.type ?? "note"), String(h.moyen ?? ""),
          String(h.note ?? ""), tplIds.has(h.templateId) ? h.templateId : null);
      }
    }
    saveSettings(settings, { lenient: true });
    cancelPending(null, "Entreprise remplacée par un import");
  });
  emit("entreprises"); // les autres onglets ouverts se rechargent
  emit("outbox");
  res.json({ ok: true, count });
});

// Ce qu'un import ou une réinitialisation ferait perdre, pour une confirmation explicite côté front.
dataRouter.get("/reset", (req, res) => {
  res.json(db.prepare(`SELECT (SELECT COUNT(*) FROM entreprises) AS entreprises, (SELECT COUNT(*) FROM historique) AS historique,
    (SELECT COUNT(*) FROM outbox WHERE status = 'pending') AS envoisProgrammes`).get());
});

// Repart des entreprises du fichier d'origine (modèles, réglages, coffre et notifications conservés).
dataRouter.post("/reset", (req, res) => {
  resetFromSeed();
  emit("entreprises");
  emit("outbox");
  res.json({ ok: true });
});
