// Secrets (mot de passe de la boîte mail, jeton La bonne alternance) : stockés dans le
// Gestionnaire d'identifiants Windows (Credential Manager, via @napi-rs/keyring),
// jamais dans db/radar.db ni dans ses sauvegardes.
import { Entry } from "@napi-rs/keyring";
import { db, getSetting, deleteSetting } from "./db.js";

function secret(account) {
  // RADAR_KEYRING_SERVICE : coffre alternatif (tests automatisés uniquement)
  const entry = new Entry(process.env.RADAR_KEYRING_SERVICE || "radar-alternance", account);
  return {
    get() { try { return entry.getPassword() || ""; } catch { return ""; } },
    set(value) { entry.setPassword(String(value)); },
    remove() { try { entry.deletePassword(); } catch { /* rien à supprimer */ } },
  };
}

export const { get: getMailPassword, set: setMailPassword, remove: deleteMailPassword } = secret("mail");
export const { get: getLbaToken, set: setLbaToken, remove: deleteLbaToken } = secret("labonnealternance");

// Anciennes versions : le mot de passe était en clair dans la table settings.
// Au démarrage, on le déplace dans le coffre Windows puis on l'efface de la base.
export function migrateLegacyPassword() {
  const legacy = getSetting("mail_pass");
  if (legacy === null) return false;
  if (legacy && !getMailPassword()) setMailPassword(legacy);
  // secure_delete écrase les octets libérés ; le checkpoint purge l'ancienne page du WAL.
  db.exec("PRAGMA secure_delete = ON;");
  deleteSetting("mail_pass");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  return true;
}
