// Supprime complètement db/radar.db (entreprises, modèles, réglages, envois ET liste des documents du coffre)
// ainsi que les secrets (mot de passe mail, jeton La bonne alternance) du Gestionnaire d'identifiants Windows.
// Une sauvegarde de la base est faite avant ; elle sera recréée depuis db/*.sql au prochain `npm start`.
// Pour repartir seulement des entreprises d'origine en gardant le reste,
// utilise plutôt le bouton « Réinitialiser » dans les réglages de l'app.
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Entry } from "@napi-rs/keyring";

// Base illisible : rien à sauvegarder, la supprimer est justement le remède
const app = await import("../src/db.js").catch(err => { console.warn(`Base illisible, pas de sauvegarde (${err.message})`); });
if (app) {
  console.log("Sauvegarde : " + app.backupDb("avant-reset-db"));
  app.closeDb();
}
const dbPath = process.env.RADAR_DB_PATH || path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "db", "radar.db");
try {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
} catch (err) {
  console.error(`Suppression impossible : ferme d'abord l'application (${err.message})`);
  process.exit(1);
}
for (const account of ["mail", "labonnealternance"]) {
  try { new Entry(process.env.RADAR_KEYRING_SERVICE || "radar-alternance", account).deletePassword(); } catch { /* aucun secret enregistré */ }
}
console.log("db/radar.db, le mot de passe mail et le jeton La bonne alternance supprimés — la base sera recréée (schéma + seed) au prochain npm start.");
console.log("Les sauvegardes de db/backups sont conservées, avec les fichiers de db/coffre qu'elles citent ; les autres fichiers du coffre seront supprimés au prochain démarrage.");
