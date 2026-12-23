// Réglages : relances, envoi des mails, identité, notifications, boîte mail (IMAP/SMTP),
// jeton La bonne alternance,
// export JSON/CSV, import, réinitialisation depuis le fichier d'origine.
import { STATUTS } from "../constants.js";
import { api } from "../api.js";
import { state, selection, loadAll, lastContact } from "../state.js";
import { $, toast, busy, fold, download, csvCell } from "../utils.js";
import { renderAll } from "./render.js";
import { showModal, closeModals } from "./modals.js";

const MAIL_PRESETS = {
  gmail: { host: "imap.gmail.com", port: 993, smtpHost: "smtp.gmail.com", smtpPort: 465 },
  outlook: { host: "outlook.office365.com", port: 993, smtpHost: "smtp-mail.outlook.com", smtpPort: 587 },
};

const mailStatus = msg => { $("#mailStatus").textContent = msg; };
const lbaStatus = msg => { $("#lbaStatus").textContent = msg; };

function sendModeHint() {
  const missing = $("#s_mailopen").value === "smtp" && !state.mail.configured;
  const el = $("#sendModeHint");
  el.textContent = missing ? "Configure d'abord la boîte mail ci-dessous pour activer l'envoi direct." : "";
  el.hidden = !missing;
  el.classList.toggle("warn", missing);
}

function setBadge(id, ok, onLabel, offLabel) {
  $(id).textContent = ok ? onLabel : offLabel;
  $(id).classList.toggle("ok", ok);
}

// Action dont le déroulement s'affiche sous le formulaire, et le résultat aussi en toast. `fn` renvoie le message final.
const report = (btn, status, waiting, fn) => busy(btn, async () => {
  status(waiting);
  try {
    const message = await fn();
    status(message);
    toast(message);
  } catch (err) {
    status(err.message);
    throw err;
  }
});

/* ---------- Boîte mail ---------- */
function fillServers({ host = "", port, smtpHost = "", smtpPort }) {
  $("#s_mail_host").value = host;
  $("#s_mail_port").value = port || 993;
  $("#s_smtp_host").value = smtpHost;
  $("#s_smtp_port").value = smtpPort || 465;
}

// Ce qui dépend de la configuration enregistrée : mot de passe, badge, bouton « Déconnecter », mode d'envoi
function showMailState(c) {
  $("#s_mail_pass").value = "";
  $("#s_mail_pass").placeholder = c.hasPassword ? "•••••• (laisser vide pour conserver)" : "";
  $("#bClearMail").hidden = !c.configured;
  setBadge("#mailBadge", c.configured, "Configurée", "Non configurée");
  state.mail = { user: c.user, configured: c.configured };
  sendModeHint();
}

async function fillMailForm() {
  let c;
  try { c = await api.mail.getConfig(); } catch { return; /* le serveur répondra au prochain essai */ }
  // Le fournisseur affiché suit le serveur enregistré (il restait sur « — choisir — »)
  $("#s_mail_preset").value = Object.keys(MAIL_PRESETS).find(k => MAIL_PRESETS[k].host === c.host) || (c.host ? "custom" : "");
  $("#s_mail_user").value = c.user;
  $("#s_mail_poll").value = c.pollMinutes;
  fillServers(c);
  showMailState(c);
  mailStatus(c.configured ? "Boîte configurée — relève automatique active." : c.host ? "Mot de passe d'application manquant." : "");
}

function initMailSettings() {
  $("#s_mail_preset").addEventListener("change", ev => {
    const preset = MAIL_PRESETS[ev.target.value];
    if (preset) fillServers(preset);
  });

  $("#bSaveMail").addEventListener("click", ev => busy(ev.currentTarget, async () => {
    const c = await api.mail.saveConfig({
      host: $("#s_mail_host").value.trim(),
      port: Number($("#s_mail_port").value) || 993,
      smtpHost: $("#s_smtp_host").value.trim(),
      smtpPort: Number($("#s_smtp_port").value) || 465,
      user: $("#s_mail_user").value.trim(),
      pass: $("#s_mail_pass").value, // vide = mot de passe existant conservé (si serveurs et adresse inchangés)
      pollMinutes: Number($("#s_mail_poll").value) || 5,
    });
    showMailState(c);
    if (c.passwordCleared) {
      mailStatus("Serveur ou adresse modifié : par sécurité, le mot de passe enregistré a été effacé. Saisis-le à nouveau.");
      toast("Mot de passe à ressaisir", "warn");
      $("#s_mail_pass").focus();
      return;
    }
    mailStatus(c.configured
      ? "Configuration enregistrée — teste la connexion pour vérifier."
      : "Configuration incomplète : serveur, adresse et mot de passe sont requis.");
    toast("Configuration mail enregistrée");
  }));

  $("#bTestMail").addEventListener("click", ev => report(ev.currentTarget, mailStatus, "Connexion IMAP en cours…",
    async () => `Réception OK — ${(await api.mail.test()).messages} message(s) dans la boîte de réception.`));
  $("#bTestSmtp").addEventListener("click", ev => report(ev.currentTarget, mailStatus, "Connexion SMTP en cours…",
    async () => `Envoi OK — serveur ${(await api.mail.testSmtp()).server} prêt.`));
  // Les réponses trouvées arrivent dans la page par les événements du serveur (main.js → subscribe)
  $("#bCheckMail").addEventListener("click", ev => report(ev.currentTarget, mailStatus, "Relève en cours…", async () => {
    const r = await api.mail.check();
    return r.skipped ? "Une relève est déjà en cours."
      : `${r.scanned} nouveau(x) message(s) analysé(s), ${r.matched} réponse(s) d'entreprise, ${r.bounced} mail(s) non distribué(s).`;
  }));

  $("#bClearMail").addEventListener("click", ev => {
    if (!confirm("Effacer la configuration mail (serveurs, adresse, mot de passe) ?")) return;
    busy(ev.currentTarget, async () => {
      await api.mail.clearConfig();
      await fillMailForm();
      toast("Boîte mail déconnectée");
    });
  });
}

/* ---------- La bonne alternance ---------- */
async function fillLbaForm() {
  $("#s_lba_token").value = "";
  let configured;
  try { ({ configured } = await api.lba.status()); } catch { return; }
  $("#s_lba_token").placeholder = configured ? "•••••• (jeton enregistré)" : "";
  $("#bClearLba").hidden = !configured;
  setBadge("#lbaBadge", configured, "Actif", "Non configuré");
  lbaStatus(configured ? "Jeton enregistré." : "");
}

function initLbaSettings() {
  $("#bSaveLba").addEventListener("click", ev => {
    const token = $("#s_lba_token").value.trim();
    if (!token) { toast("Colle d'abord le jeton", "warn"); return; }
    report(ev.currentTarget, lbaStatus, "Vérification auprès de La bonne alternance…", async () => {
      await api.lba.saveToken(token);
      await fillLbaForm();
      return "Jeton vérifié et enregistré dans le Gestionnaire d'identifiants Windows.";
    });
  });
  $("#bClearLba").addEventListener("click", ev => {
    if (!confirm("Supprimer le jeton La bonne alternance de ce PC ?")) return;
    busy(ev.currentTarget, async () => {
      await api.lba.deleteToken();
      await fillLbaForm();
      toast("Jeton supprimé");
    });
  });
}

/* ---------- Export, import, réinitialisation ---------- */
const today = () => new Date().toLocaleDateString("sv-SE"); // AAAA-MM-JJ, heure locale

function exportCsv() {
  const cols = ["nom", "statut", "pertinence", "activite", "ville", "cp", "adresse", "email", "tel", "url", "interlocuteur", "entretien", "dernier_contact", "note"];
  const rows = state.entreprises.map(e => [e.nom, STATUTS[e.statut].label, e.pertinence, e.activite, e.ville, e.cp, e.adresse, e.email, e.tel, e.url,
    [e.contactNom, e.contactPoste].filter(Boolean).join(" — "), e.dateEntretien.replace("T", " "),
    lastContact(e)?.toLocaleDateString("sv-SE"), e.note.replaceAll("\n", " | ")].map(csvCell));
  download(`candym-${today()}.csv`, "﻿" + [cols, ...rows].map(r => r.join(";")).join("\r\n"), "text/csv;charset=utf-8");
  toast("Export CSV prêt");
}

// Les envois programmés visent des entreprises qui vont disparaître : à dire avant de confirmer
const pendingWarning = info => (info.envoisProgrammes ? `\n• ${info.envoisProgrammes} envoi(s) programmé(s) seront annulés` : "");

async function reloadAll(message) {
  await loadAll();
  selection.clear();
  closeModals();
  renderAll();
  toast(message);
}

async function importFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { /* signalé juste après */ }
  if (!Array.isArray(data?.entreprises)) throw new Error("Fichier invalide — attendu : un export JSON de cette app");
  const info = await api.data.resetInfo();
  if (!confirm(`Importer ${data.entreprises.length} entreprises ?\n\n• Les entreprises, modèles et réglages actuels sont remplacés${pendingWarning(info)}\n• Une sauvegarde est faite avant (dossier db/backups)`)) return;
  await api.data.importJson(data);
  await reloadAll("Import réussi ✓");
}

async function resetData() {
  const info = await api.data.resetInfo();
  if (!confirm(
    `Réinitialiser la liste d'entreprises ?\n\n`
    + `• Tes ${info.entreprises} entreprises et leurs ${info.historique} événements d'historique seront SUPPRIMÉS\n`
    + `• La liste repartira du contenu de db/seed.sql (vide par défaut)${pendingWarning(info)}\n`
    + `• Conservés : modèles, réglages, coffre, notifications\n`
    + `• Une sauvegarde complète est faite avant (dossier db/backups)`)) return;
  if (fold(prompt("Pour confirmer, tape REINITIALISER")).trim() !== "reinitialiser") { toast("Réinitialisation annulée", "warn"); return; }
  await api.data.reset();
  await reloadAll("Données réinitialisées — sauvegarde dans db/backups");
}

const saveSetting = (patch, message) => busy(null, async () => {
  Object.assign(state.settings, await api.settings.update(patch));
  renderAll();
  toast(message);
});

export function initSettings() {
  $("#btnSettings").addEventListener("click", () => {
    $("#s_delai").value = state.settings.delaiRelance;
    $("#s_mailopen").value = state.settings.mailOpenMode;
    $("#s_me_nom").value = state.settings.meNom;
    $("#s_me_tel").value = state.settings.meTel;
    $("#s_notif").checked = state.settings.notifWindows;
    sendModeHint();
    fillMailForm();
    fillLbaForm();
    showModal("#mSettings");
  });
  initMailSettings();
  initLbaSettings();

  $("#s_mailopen").addEventListener("change", ev => {
    sendModeHint();
    saveSetting({ mailOpenMode: ev.target.value }, `Mode d'envoi : ${ev.target.selectedOptions[0].textContent}`);
  });
  $("#s_delai").addEventListener("change", ev => {
    const v = parseInt(ev.target.value, 10);
    if (!(v >= 1 && v <= 60)) { toast("Délai entre 1 et 60 jours", "err"); return; }
    saveSetting({ delaiRelance: v }, `Délai de relance : ${v} j`);
  });
  $("#s_me_nom").addEventListener("change", ev => saveSetting({ meNom: ev.target.value }, "Nom enregistré"));
  $("#s_me_tel").addEventListener("change", ev => saveSetting({ meTel: ev.target.value }, "Téléphone enregistré"));
  $("#s_notif").addEventListener("change", ev => saveSetting({ notifWindows: ev.target.checked },
    `Notifications Windows ${ev.target.checked ? "activées" : "désactivées"}`));
  $("#bTestNotif").addEventListener("click", ev => busy(ev.currentTarget, async () => {
    await api.settings.testNotification();
    toast("Notification envoyée — regarde en bas à droite de l'écran");
  }));

  $("#btnExportJson").addEventListener("click", () => {
    const { entreprises, templates, settings } = state;
    download(`candym-${today()}.json`, JSON.stringify({ entreprises, templates, settings, exportedAt: new Date().toISOString() }, null, 1), "application/json");
    toast("Sauvegarde JSON exportée");
  });
  $("#btnExportCsv").addEventListener("click", exportCsv);
  $("#importInput").addEventListener("change", async ev => {
    const [file] = ev.target.files;
    if (file) await busy(null, () => importFile(file));
    ev.target.value = ""; // le même fichier peut être choisi de nouveau
  });
  $("#btnReset").addEventListener("click", ev => busy(ev.currentTarget, resetData));
}
