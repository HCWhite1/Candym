// Boîte mail : configuration (IMAP + SMTP, même compte) et surveillance IMAP qui
// détecte les réponses des entreprises suivies, met à jour leur statut et crée des notifications.
// Réglages dans la table settings (clés mail_* et smtp_*) ; mot de passe dans le
// Gestionnaire d'identifiants Windows (src/secrets.js).
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { db, getSetting, setSetting, deleteSetting, transaction, cancelPending } from "./db.js";
import { httpError } from "./http.js";
import { getMailPassword, setMailPassword, deleteMailPassword } from "./secrets.js";
import { matchEntreprise, analyze, isOutOfOffice, isBounceSender, parseBounce } from "./mail/classify.js";
import { UNDELIVERED_TAG } from "../public/js/shared.js";
import { emit } from "./events.js";
import { showToast } from "./notify.js";

const CONFIG_KEYS = ["mail_host", "mail_port", "mail_user", "mail_poll_minutes", "mail_last_uid", "mail_uidvalidity", "smtp_host", "smtp_port"];

// Serveur SMTP déduit du serveur IMAP quand il n'est pas renseigné.
export function defaultSmtp(imapHost) {
  const h = String(imapHost || "").toLowerCase();
  if (h === "imap.gmail.com") return { host: "smtp.gmail.com", port: 465 };
  if (h.endsWith("office365.com") || h.includes("outlook")) return { host: "smtp-mail.outlook.com", port: 587 };
  return h ? { host: h.replace(/^imap\./, "smtp."), port: 465 } : { host: "", port: 465 };
}

export function getMailConfig() {
  const host = getSetting("mail_host", "");
  const smtpDefault = defaultSmtp(host);
  return {
    host,
    port: Number(getSetting("mail_port", 993)),
    user: getSetting("mail_user", ""),
    pass: getMailPassword(),
    pollMinutes: Number(getSetting("mail_poll_minutes", 5)),
    smtpHost: getSetting("smtp_host", "") || smtpDefault.host,
    smtpPort: Number(getSetting("smtp_port", 0)) || smtpDefault.port,
  };
}

export function isConfigured(c = getMailConfig()) {
  return Boolean(c.host && c.user && c.pass);
}

// Tout sauf le mot de passe, qui ne quitte jamais le serveur
export function publicMailConfig() {
  const { pass, ...config } = getMailConfig();
  return { ...config, hasPassword: Boolean(pass), configured: isConfigured({ ...config, pass }) };
}

const cleanHost = v => {
  const h = String(v ?? "").trim().toLowerCase();
  if (h && !/^[a-z0-9.-]+$/.test(h)) throw httpError(400, "Nom de serveur invalide");
  return h;
};
const intBetween = (v, min, max, message) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw httpError(400, message);
  return n;
};

// Enregistre la configuration. Si un serveur (IMAP ou SMTP) ou l'adresse change
// sans que le mot de passe soit ressaisi, le mot de passe enregistré est effacé :
// on ne l'envoie jamais à un serveur autre que celui pour lequel il a été saisi.
export function saveMailConfig(b = {}) {
  const before = getMailConfig();
  // Tout est validé avant la moindre écriture : une requête refusée ne laisse pas de config à moitié enregistrée
  const next = {
    mail_host: b.host !== undefined ? cleanHost(b.host) : before.host,
    mail_user: b.user !== undefined ? String(b.user).trim() : before.user,
    smtp_host: b.smtpHost !== undefined ? cleanHost(b.smtpHost) : getSetting("smtp_host", ""),
    ...(b.port !== undefined && { mail_port: intBetween(b.port, 1, 65535, "Port invalide") }),
    ...(b.smtpPort !== undefined && { smtp_port: intBetween(b.smtpPort, 1, 65535, "Port invalide") }),
    ...(b.pollMinutes !== undefined && { mail_poll_minutes: intBetween(b.pollMinutes, 1, 120, "Fréquence invalide (1 à 120 minutes)") }),
  };
  const newMailbox = next.mail_host !== before.host || next.mail_user !== before.user;
  const newSmtp = (next.smtp_host || defaultSmtp(next.mail_host).host) !== before.smtpHost;
  const passwordCleared = !b.pass && Boolean(before.pass) && (newMailbox || newSmtp);
  // Le mot de passe d'abord : à aucun moment l'ancien ne côtoie le nouveau serveur
  if (b.pass) setMailPassword(b.pass);
  else if (passwordCleared) deleteMailPassword();

  for (const [key, value] of Object.entries(next)) setSetting(key, value);
  if (newMailbox) {
    // Autre boîte : on repart du début (7 derniers jours).
    deleteSetting("mail_last_uid");
    deleteSetting("mail_uidvalidity");
  }
  schedulePolling();
  return { ...publicMailConfig(), passwordCleared };
}

export function clearMailConfig() {
  for (const k of CONFIG_KEYS) deleteSetting(k);
  deleteMailPassword();
  stopPolling();
}

// Connexion IMAP le temps de `fn`, refermée quoi qu'il arrive.
// Port 993 : TLS direct ; autre port (143) : STARTTLS obligatoire. Jamais en clair.
async function withImap(fn) {
  const cfg = getMailConfig();
  if (!isConfigured(cfg)) throw httpError(400, "Boîte mail non configurée : serveur, adresse et mot de passe sont requis (Réglages)");
  const port = cfg.port || 993;
  const client = new ImapFlow({
    host: cfg.host,
    port,
    secure: port === 993,
    doSTARTTLS: port === 993 ? undefined : true,
    auth: { user: cfg.user, pass: cfg.pass },
    logger: false,
  });
  // Une coupure réseau arrive aussi par cet événement : sans écouteur, Node arrêterait tout le serveur.
  // Rien d'autre à faire ici, la commande en cours échoue et son erreur remonte normalement.
  client.on("error", () => {});
  try {
    await client.connect();
    return await fn(client);
  } catch (err) {
    throw explainImapError(err);
  } finally {
    await client.logout().catch(() => client.close()); // connexion refusée : le socket resterait ouvert
  }
}

// Vérifie que la connexion fonctionne ; renvoie le nombre de messages en boîte.
export const testConnection = () => withImap(async client => {
  const { messages } = await client.status("INBOX", { messages: true });
  return { ok: true, messages };
});

// Messages d'erreur IMAP lisibles (imapflow renvoie souvent « Command failed »).
export function explainImapError(err) {
  if (err?.authenticationFailed || /invalid credentials|authenticationfailed/i.test(err?.responseText || err?.message || "")) {
    return new Error("Identifiants refusés par le serveur : le mot de passe d'application est invalide ou a été révoqué. Crée-en un nouveau et enregistre-le dans les réglages.");
  }
  if (err?.code === "ENOTFOUND") return new Error("Serveur mail introuvable (nom incorrect ou pas de connexion Internet)");
  if (err?.code === "ETIMEDOUT" || err?.code === "ECONNREFUSED") return new Error("Le serveur mail ne répond pas");
  if (["NoConnection", "ECONNRESET", "EPIPE"].includes(err?.code)) return new Error("Connexion au serveur mail interrompue");
  return new Error(err?.responseText || err?.message || "Erreur IMAP");
}

const loadEntreprises = () => db.prepare("SELECT id, nom, email, statut FROM entreprises WHERE email != ''").all();

const dejaTraite = messageId => Boolean(messageId) && Boolean(db.prepare("SELECT 1 FROM notifications WHERE message_id = ?").get(messageId));
const isoDate = date => (date ? new Date(date) : new Date()).toISOString();

const insertNotification = (e, { fromAddr, subject = "", date, messageId }, { classement = null, snippet, motifs }) => db
  .prepare(`INSERT INTO notifications (entreprise_id, classement, auto, from_email, subject, snippet, mail_date, message_id, motifs, created_at)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`)
  .run(e.id, classement, String(fromAddr), String(subject), snippet, isoDate(date), messageId || null, JSON.stringify(motifs), isoDate());

const logExchange = (e, date, type, note) => db
  .prepare("INSERT INTO historique (entreprise_id, date, type, moyen, note) VALUES (?, ?, ?, 'Email', ?)")
  .run(e.id, isoDate(date), type, note);

// Avis de non-distribution (`source` : message brut) : l'entreprise n'a rien reçu. Elle redevient « à contacter »,
// étiquetée ; l'envoi passe en échec, si bien qu'une fois l'email corrigé dans la fiche, « Renvoyer » suffit.
export function processBounce(source, message, entreprises = loadEntreprises()) {
  if (dejaTraite(message.messageId)) return [];
  const results = [];
  for (const { addresses, reason } of parseBounce(source)) {
    // Adresse exacte seulement : l'échec de jobs@ ne dit rien de rh@, même domaine ou non
    const same = entreprises.filter(e => addresses.includes(e.email.trim().toLowerCase()));
    const e = addresses.map(a => matchEntreprise(a, same)).find(Boolean);
    if (!e) continue;
    const note = `Mail non distribué à ${e.email} : ${reason}`;
    transaction(() => {
      logExchange(e, message.date, "note", note);
      db.prepare("UPDATE entreprises SET statut = 'a_contacter' WHERE id = ? AND statut IN ('contacte', 'relancee')").run(e.id);
      db.prepare("INSERT INTO tags (entreprise_id, label) SELECT ?1, ?2 WHERE NOT EXISTS (SELECT 1 FROM tags WHERE entreprise_id = ?1 AND label = ?2)")
        .run(e.id, UNDELIVERED_TAG);
      db.prepare(`UPDATE outbox SET status = 'failed', error = ? WHERE id = (SELECT id FROM outbox
        WHERE entreprise_id = ? AND to_email = ? AND status = 'sent' AND sent_at > ? ORDER BY sent_at DESC LIMIT 1)`)
        .run(note, e.id, e.email, isoDate(Date.now() - 7 * 86400000)); // un serveur abandonne en 5 jours au plus : au-delà, c'est un autre mail
      cancelPending(e.id, note);
      insertNotification(e, message, { snippet: note, motifs: { bounce: reason } });
    });
    results.push({ matched: true, bounce: true, entrepriseId: e.id, nom: e.nom });
  }
  return results;
}

// Traite un message déjà décomposé (sans IMAP ; utilisé par les tests).
// Écrit en base : historique "reponse", éventuel changement de statut, notification.
export function processParsedMessage({ fromAddr, subject = "", text = "", date, messageId = "" }, entreprises = loadEntreprises()) {
  if (dejaTraite(messageId)) return { matched: false, reason: "doublon" };
  // L'utilisateur qui s'écrit à lui-même (copie d'un envoi) n'est pas une réponse
  const cfg = getMailConfig();
  if (cfg.user && String(fromAddr).toLowerCase().trim() === cfg.user.toLowerCase()) {
    return { matched: false, reason: "expéditeur = soi-même" };
  }
  const e = matchEntreprise(fromAddr, entreprises);
  if (!e) return { matched: false, reason: "expéditeur inconnu" };
  if (isOutOfOffice(subject)) return { matched: false, reason: "message d'absence" };

  const { classement, strong, weak, text: ownText } = analyze(subject, text);
  const snippet = ownText.replace(/\s+/g, " ").trim().slice(0, 180);

  transaction(() => {
    logExchange(e, date, "reponse", subject ? `Objet : ${subject}` : "Réponse par email");
    if (classement) {
      // « Quelles sont vos disponibilités ? » après un oui organise la suite : l'entreprise reste « Acceptée »
      db.prepare("UPDATE entreprises SET statut = iif(statut = 'acceptee' AND ?1 = 'piste', statut, ?1), reponse = 1 WHERE id = ?2").run(classement, e.id);
      cancelPending(e.id, "Réponse reçue entre-temps — à renvoyer si le message reste utile");
    }
    insertNotification(e, { fromAddr, subject, date, messageId }, { classement, snippet, motifs: { strong, weak } });
  });

  return { matched: true, entrepriseId: e.id, nom: e.nom, classement };
}

let checking = false;

// Relève la boîte : messages plus récents que le dernier UID traité
// (au premier passage : les 7 derniers jours). On lit d'abord les seules enveloppes,
// puis on ne télécharge que les avis de non-distribution et les mails dont l'expéditeur
// correspond à une entreprise suivie.
export async function checkMail() {
  if (checking) return { skipped: true };
  checking = true;
  try {
    return await withImap(async client => {
      await client.mailboxOpen("INBOX");
      const uidValidity = Number(client.mailbox.uidValidity);
      let lastUid = Number(getSetting("mail_last_uid", 0));
      if (Number(getSetting("mail_uidvalidity", 0)) !== uidValidity) lastUid = 0; // renumérotation serveur
      const range = lastUid
        ? { uid: `${lastUid + 1}:*` }
        : { since: new Date(Date.now() - 7 * 86400000) };

      const entreprises = loadEntreprises();
      const candidates = [];
      let scanned = 0;
      // Pas d'autre commande IMAP pendant l'itération (imapflow) : on collecte d'abord.
      for await (const msg of client.fetch(range, { uid: true, envelope: true }, { uid: true })) {
        if (msg.uid <= lastUid) continue; // "n:*" renvoie le dernier message même s'il est < n
        scanned++;
        const from = msg.envelope?.from?.[0]?.address || "";
        if (isBounceSender(from) || matchEntreprise(from, entreprises)) candidates.push(msg.uid);
      }

      const details = [];
      for (const uid of candidates) {
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!msg?.source) continue;
        const parsed = await simpleParser(msg.source);
        const message = {
          fromAddr: parsed.from?.value?.[0]?.address || "",
          subject: parsed.subject || "",
          text: parsed.text || "",
          date: parsed.date,
          messageId: parsed.messageId || "",
        };
        // Le rapport précède la copie du mail d'origine : inutile de parcourir ses pièces jointes
        const results = isBounceSender(message.fromAddr)
          ? processBounce(msg.source.subarray(0, 200000).toString("utf8"), message, entreprises)
          : [processParsedMessage(message, entreprises)];
        details.push(...results.filter(r => r.matched));
      }

      const maxUid = Math.max(lastUid, Number(client.mailbox.uidNext) - 1);
      setSetting("mail_uidvalidity", uidValidity);
      setSetting("mail_last_uid", maxUid);

      const bounced = details.filter(d => d.bounce), replies = details.filter(d => !d.bounce);
      const names = list => list.map(d => d.nom).join(", ");
      if (details.length) for (const type of ["notifications", "entreprises", "outbox"]) emit(type);
      if (replies.length) showToast(replies.length > 1 ? `${replies.length} réponses d'entreprises` : "Réponse d'une entreprise", names(replies));
      if (bounced.length) showToast(bounced.length > 1 ? `${bounced.length} mails non distribués` : "Mail non distribué", names(bounced));
      return { scanned, matched: replies.length, bounced: bounced.length, details };
    });
  } finally {
    checking = false;
  }
}

/* ---------- Relève périodique ---------- */
let timer = null;
let firstCheck = null;

export function stopPolling() {
  clearInterval(timer);
  clearTimeout(firstCheck);
  timer = firstCheck = null;
}

export function schedulePolling() {
  stopPolling();
  if (!isConfigured()) return;
  const mins = Math.min(120, Math.max(1, getMailConfig().pollMinutes || 5));
  const run = () => checkMail()
    .then(r => { if (r.details?.length) console.log(`Mail : ${r.matched} réponse(s) d'entreprise, ${r.bounced} mail(s) non distribué(s)`); })
    .catch(err => console.error("Relève mail impossible :", err.message));
  timer = setInterval(run, mins * 60000);
  // Première relève peu après le démarrage, sans bloquer le serveur
  firstCheck = setTimeout(run, 10000);
}
