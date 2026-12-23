// Règles métier côté serveur, sans HTTP ni réseau : réponse reçue par mail, annuaire.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "radar-regles-"));
process.env.RADAR_DB_PATH = path.join(dir, "test.db");
process.env.RADAR_KEYRING_SERVICE = `radar-alternance-test-regles-${process.pid}`;
const { db, closeDb } = await import("../src/db.js");
const { processParsedMessage, processBounce } = await import("../src/mail.js");
const { retryOutbox } = await import("../src/smtp.js");
const { shape } = await import("../src/routes/annuaire.js");
const { insertEntreprise, getEntreprise, recordMailSent } = await import("../src/routes/entreprises.js");

after(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const receive = (fromAddr, text) => processParsedMessage({ fromAddr, subject: "RE: candidature", text, messageId: `<${++n}@test>` });

test("une entreprise qui a accepté n'est pas rétrogradée en piste par un mail d'organisation", () => {
  const id = insertEntreprise({ nom: "Oui SA", email: "rh@oui.example", statut: "acceptee" });
  receive("rh@oui.example", "Quelles sont vos disponibilités pour passer nous voir ?");
  assert.equal(getEntreprise(id).statut, "acceptee");
  assert.equal(getEntreprise(id).historique.length, 1, "la réponse est tout de même tracée");
});

test("une réponse classée suspend les mails encore programmés vers l'entreprise ; un accusé de réception, non", () => {
  const id = insertEntreprise({ nom: "Relance SA", email: "rh@relance.example", statut: "contacte" });
  db.prepare("INSERT INTO outbox (entreprise_id, to_email, subject, body, send_at) VALUES (?, 'rh@relance.example', 'Relance', '', '2099-01-01')").run(id);
  const status = () => db.prepare("SELECT status FROM outbox WHERE entreprise_id = ?").get(id).status;
  receive("rh@relance.example", "Bien reçu, merci.");
  assert.equal(status(), "pending");
  receive("rh@relance.example", "Votre candidature n'a pas été retenue.");
  assert.equal(status(), "cancelled");
});

const bounceReport = (addr, action = "failed") => `From: postmaster@morte.example\r\n\r\nFinal-Recipient: rfc822; ${addr}\r\nAction: ${action}\r\nStatus: 5.1.1\r\nDiagnostic-Code: smtp; 550 No such user\r\n`;
const sentTo = (id, email, sentAt) => Number(db.prepare(`INSERT INTO outbox (entreprise_id, to_email, subject, body, send_at, status, sent_at)
  VALUES (?, ?, 's', '', ?, 'sent', ?)`).run(id, email, sentAt, sentAt).lastInsertRowid);
const outbox = id => db.prepare("SELECT status, error FROM outbox WHERE id = ?").get(id);

test("mail non distribué : de nouveau « à contacter », étiquetée, envoi en échec, jamais comptée comme une réponse", () => {
  const id = insertEntreprise({ nom: "Morte SA", email: "RH@morte.example", statut: "contacte" });
  const voisine = insertEntreprise({ nom: "Morte SA bis", email: "jobs@morte.example", statut: "contacte" });
  const ancien = sentTo(id, "RH@morte.example", "2026-01-05T09:00:00.000Z"), recent = sentTo(id, "RH@morte.example", new Date().toISOString());
  const message = { fromAddr: "postmaster@morte.example", subject: "Undeliverable", messageId: "<echec@test>" };

  assert.deepEqual(processBounce(bounceReport("rh@morte.example", "delayed"), { ...message, messageId: "<retard@test>" }), []);
  assert.equal(getEntreprise(id).statut, "contacte", "un simple retard ne change rien");

  assert.deepEqual(processBounce(bounceReport("rh@morte.example"), message).map(r => r.nom), ["Morte SA"]);
  const e = getEntreprise(id);
  assert.deepEqual([e.statut, e.reponse, e.tags], ["a_contacter", false, ["Mail non distribué"]]);
  assert.deepEqual(e.historique.map(h => [h.type, h.note]), [["note", "Mail non distribué à RH@morte.example : adresse inexistante — 550 No such user"]]);
  assert.equal(outbox(recent).status, "failed");
  assert.match(outbox(recent).error, /adresse inexistante/);
  assert.equal(outbox(ancien).status, "sent", "un mail arrivé il y a longtemps le reste");
  assert.equal(getEntreprise(voisine).statut, "contacte", "autre adresse du même domaine : pas concernée");
  const n = db.prepare("SELECT classement, motifs FROM notifications WHERE message_id = '<echec@test>'").get();
  assert.equal(n.classement, null);
  assert.match(JSON.parse(n.motifs).bounce, /adresse inexistante/);
  assert.deepEqual(processBounce(bounceReport("rh@morte.example"), message), [], "même avis relu : ignoré");

  recordMailSent(id);
  assert.deepEqual([getEntreprise(id).tags, getEntreprise(id).statut], [[], "contacte"], "nouveau mail : premier contact, étiquette retirée");
});

test("mail non distribué à une piste : le statut reste, les envois programmés vers cette adresse sont suspendus", () => {
  const id = insertEntreprise({ nom: "Piste SA", email: "rh@piste.example", statut: "piste" });
  const pending = Number(db.prepare("INSERT INTO outbox (entreprise_id, to_email, subject, body, send_at) VALUES (?, 'rh@piste.example', 's', '', '2099-01-01')").run(id).lastInsertRowid);
  processBounce(bounceReport("rh@piste.example"), { fromAddr: "mailer-daemon@googlemail.com", messageId: "<piste@test>" });
  assert.equal(getEntreprise(id).statut, "piste");
  assert.equal(outbox(pending).status, "cancelled");
});

test("« Renvoyer » est refusé si la fiche n'a plus d'email", () => {
  const id = insertEntreprise({ nom: "Sans email" });
  db.prepare("UPDATE outbox SET entreprise_id = ? WHERE id = (SELECT max(id) FROM outbox)").run(id);
  assert.throws(() => retryOutbox(db.prepare("SELECT max(id) AS id FROM outbox").get().id), /plus d'adresse email/);
});

test("annuaire : en Corse, le département se lit dans le code commune (2A004), pas dans le code postal (20000)", () => {
  const result = (code_postal, commune, libelle_commune) => ({
    siren: "1", nom_complet: "DEV", etat_administratif: "A",
    matching_etablissements: [{ etat_administratif: "A", code_postal, commune, libelle_commune }],
  });
  assert.equal(shape(result("20000", "2A004", "AJACCIO"), "2A", true)?.ville, "AJACCIO");
  assert.equal(shape(result("20000", "2A004", "AJACCIO"), "2B", true), null);
  assert.equal(shape(result("69000", "69123", "LYON"), "69", true)?.ville, "LYON");
});
