import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, stripQuoted, matchEntreprise, isOutOfOffice, isReplySubject, isBounceSender, parseBounce } from "../src/mail/classify.js";

const classify = (subject, text) => analyze(subject, text).classement;

// Citation Gmail typique : ton propre message (qui parle d'entretien) sous la réponse
const QUOTE_GMAIL = `

Le mar. 15 sept. 2026 à 10:02, Alex <alex@example.com> a écrit :
> Bonjour,
> Je reste disponible pour un entretien à votre convenance.
> Cordialement`;

const QUOTE_OUTLOOK = `

________________________________
De : Alex <alex@example.com>
Envoyé : mardi 15 septembre 2026 10:02
À : rh@exemple.fr
Objet : Candidature alternance

Je reste disponible pour un entretien.`;

test("stripQuoted retire la citation Gmail (en-tête sur deux lignes compris)", () => {
  assert.equal(stripQuoted("Bien reçu, merci." + QUOTE_GMAIL), "Bien reçu, merci.");
  const twoLines = "Merci !\n\nLe mar. 15 sept. 2026 à 10:02, Alex Martin <\nalex@example.com> a écrit :\n> blabla entretien";
  assert.equal(stripQuoted(twoLines), "Merci !");
});

test("stripQuoted retire la citation Outlook, les lignes > et la signature", () => {
  assert.equal(stripQuoted("Bien reçu." + QUOTE_OUTLOOK), "Bien reçu.");
  assert.equal(stripQuoted("Ok\n> cité\nsuite"), "Ok\nsuite");
  assert.equal(stripQuoted("Réponse\n-- \nJean, RH — entretien annuel"), "Réponse");
});

test("un accusé de réception qui cite ton mail n'est pas une piste", () => {
  assert.equal(classify("RE: Candidature alternance", "Bonjour, nous avons bien reçu votre candidature." + QUOTE_GMAIL), null);
  assert.equal(classify("RE: Candidature alternance", "Bien reçu, merci." + QUOTE_OUTLOOK), null);
});

test("l'objet d'une réponse (RE:) est ignoré", () => {
  assert.ok(isReplySubject("RE: x"));
  assert.ok(isReplySubject("Réf : x"));
  assert.ok(isReplySubject("TR: x"));
  assert.ok(!isReplySubject("Refus de candidature"));
  // « entretien » dans ton objet d'origine ne compte pas
  assert.equal(classify("RE: Demande d'entretien pour alternance", "Merci pour votre message."), null);
});

test("refus clairs", () => {
  const cases = [
    "Nous ne pouvons pas donner suite à votre candidature.",
    "Après étude, votre candidature n'a pas été retenue.",
    "Nous n’accueillons pas d’alternants cette année.", // apostrophes typographiques
    "Nous ne recrutons pas d'alternant pour le moment.",
    "Le poste est déjà pourvu.",
    "Votre profil ne correspond pas à nos besoins actuels.",
    "Malheureusement, nous ne pourrons pas vous proposer de contrat.",
    "Notre équipe est complète pour la rentrée.",
  ];
  for (const text of cases) assert.equal(classify("Votre candidature", text), "refusee", text);
});

test("« malheureusement » seul ne suffit plus à conclure au refus", () => {
  const t = "Malheureusement je suis absent mardi. Êtes-vous disponible jeudi pour un entretien ? Quelles sont vos disponibilités ?";
  assert.equal(classify("RE: candidature", t), "piste");
  assert.equal(classify("RE: candidature", "Malheureusement le fichier ne s'ouvre pas, pouvez-vous le renvoyer ?"), null);
});

test("accusé de réception type : une phrase conditionnelle n'est ni une acceptation ni un refus", () => {
  const cases = [
    "Nous avons bien reçu votre candidature. Si votre candidature est retenue, nous reviendrons vers vous.",
    "Sans réponse de notre part sous trois semaines, veuillez considérer que votre candidature n'a pas été retenue.",
    "Sans retour de notre part d'ici un mois,\nmerci de considérer que nous ne pouvons pas donner suite.",
    "Si votre profil correspond à nos besoins, nous vous recontacterons.",
    "Passé ce délai, vous pourrez considérer que votre candidature n'a pas été retenue.",
  ];
  for (const text of cases) assert.equal(classify("Votre candidature", text), null, text);
  // La condition ne masque pas ce que dit le reste du mail
  assert.equal(classify("RE:", "Votre candidature n'a pas été retenue. Si vous le souhaitez, nous gardons votre CV."), "refusee");
  assert.equal(classify("RE:", "Même si votre profil est intéressant, nous ne pouvons pas donner suite."), "refusee");
  assert.equal(classify("RE:", "Votre profil nous intéresse. Si vous êtes libre, venez nous voir."), "piste");
  assert.equal(classify("RE:", "Si vous êtes disponible jeudi, je vous propose un entretien à 14h."), "piste");
});

test("pistes", () => {
  const cases = [
    "Nous souhaiterions vous rencontrer la semaine prochaine.",
    "Pouvez-vous nous indiquer vos disponibilités pour un échange téléphonique ?",
    "Votre profil nous intéresse, pourriez-vous nous appeler ?",
    "Je vous propose un entretien le 24 septembre à 14h.",
    "Merci de nous transmettre votre portfolio.",
    "Nous vous rappellerons demain.",
  ];
  for (const text of cases) assert.equal(classify("RE: candidature", text), "piste", text);
});

test("acceptations, y compris sans confusion avec la négation", () => {
  assert.equal(classify("Bonne nouvelle", "Nous avons retenu votre candidature, bienvenue chez nous !"), "acceptee");
  assert.equal(classify("RE:", "Nous serions ravis de vous accueillir en septembre pour la signature du contrat."), "acceptee");
  assert.equal(classify("RE:", "Nous n'avons pas retenu votre candidature."), "refusee");
});

test("signaux contradictoires → à classer à la main", () => {
  const t = "Nous ne pouvons pas donner suite pour ce poste, mais nous souhaiterions vous rencontrer pour un autre projet.";
  assert.equal(classify("RE:", t), null);
  const a = analyze("RE:", t);
  assert.ok(a.strong.refus.length && a.strong.piste.length);
  // Motifs montrés sous la notification : les expressions du mail, pas les regex
  assert.deepEqual(a.strong.refus, ["pas donner suite"]);
  assert.deepEqual(a.strong.piste, ["souhaiterions vous rencontrer"]);
});

test("« entretien » seul (ex. société d'entretien) n'est pas une piste", () => {
  assert.equal(classify("Info", "Nous sommes une société de maintenance et d'entretien informatique."), null);
});

test("messages d'absence", () => {
  assert.ok(isOutOfOffice("Réponse automatique : absent du bureau"));
  assert.ok(isOutOfOffice("Automatic reply: Candidature"));
  assert.ok(isOutOfOffice("Absence du 10 au 20 août"));
  assert.ok(!isOutOfOffice("RE: Candidature alternance"));
});

test("matchEntreprise : adresse exacte, puis domaine pro, jamais un domaine grand public", () => {
  const list = [
    { id: 1, email: "jobs@studio.example" },
    { id: 2, email: "patron@gmail.com" },
    { id: 3, email: "contact@exemple.fr" },
  ];
  assert.equal(matchEntreprise("RH@Studio.example", list)?.id, 1);
  assert.equal(matchEntreprise("patron@gmail.com", list)?.id, 2);
  assert.equal(matchEntreprise("autre@gmail.com", list), null);
  assert.equal(matchEntreprise("contact@exemple.fr", list)?.id, 3);
  assert.equal(matchEntreprise("pasdarobase", list), null);
});

test("matchEntreprise : entre doublons, la fiche contactée l'emporte sur une fiche fermée ou à évaluer", () => {
  const list = [
    { id: 1, email: "contact@doublon.example", statut: "fermee" },
    { id: 2, email: "contact@doublon.example", statut: "contacte" },
    { id: 3, email: "p.nom@deux-fiches.example", statut: "a_contacter" },
    { id: 4, email: "contact@deux-fiches.example", statut: "contacte" },
  ];
  assert.equal(matchEntreprise("contact@doublon.example", list)?.id, 2);
  assert.equal(matchEntreprise("p.nom@doublon.example", list)?.id, 2);
  assert.equal(matchEntreprise("recrutement@deux-fiches.example", list)?.id, 4);
});

/* ---------- Avis de non-distribution ---------- */

const report = (...fields) => ["Reporting-MTA: dns; mx.example", "", ...fields].join("\r\n");
const bounce = (body, headers = "") => `From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>\r\n${headers}Content-Type: multipart/report; boundary="b"; report-type=delivery-status\r\n\r\n`
  + `--b\r\nContent-Type: text/plain\r\n\r\nVotre message n'a pas pu être remis.\r\n\r\n--b\r\nContent-Type: message/delivery-status\r\n\r\n${body}\r\n\r\n--b\r\nContent-Type: message/rfc822\r\n\r\nTo: rh@morte.example\r\n\r\nBonjour\r\n--b--\r\n`;

test("isBounceSender : automates de messagerie, pas une personne", () => {
  for (const a of ["mailer-daemon@googlemail.com", "MAILER-DAEMON@mx.ovh.net", "postmaster@entreprise.fr", "MicrosoftExchange329e71ec88ae4615bbc36ab6ce41109e@x.onmicrosoft.com"]) {
    assert.ok(isBounceSender(a), a);
  }
  for (const a of ["rh@entreprise.fr", "le-postmaster@entreprise.fr", "", null]) assert.ok(!isBounceSender(a), String(a));
});

test("parseBounce : avis Gmail (raison sur plusieurs lignes, code répété)", () => {
  const src = bounce(report("Final-Recipient: rfc822; RH@morte.example", "Action: failed", "Status: 5.1.1", "Remote-MTA: dns; mx.morte.example. (203.0.113.7)",
    "Diagnostic-Code: smtp; 550-5.1.1 The email account that you tried to reach does not exist. Please", " 550-5.1.1 double-checking the address or", " 550 5.1.1 unnecessary spaces.", "Last-Attempt-Date: Wed, 23 Dec 2026 10:00:00 -0800 (PST)"));
  assert.deepEqual(parseBounce(src), [{
    addresses: ["rh@morte.example"],
    reason: "adresse inexistante — 550-5.1.1 The email account that you tried to reach does not exist. Please double-checking the address or unnecessary spaces.",
  }]);
});

test("parseBounce : adresse d'origine avant redirection, plusieurs destinataires, causes lisibles", () => {
  const src = bounce(report("Original-Recipient: rfc822;<rh@redirige.example>", "Final-Recipient: rfc822;<paul@ailleurs.example>", "Action: failed", "Status: 5.2.2", "",
    "Final-Recipient: rfc822; jobs@bloque.example", "Action: failed", "Status: 5.7.1 (politique)", "",
    "Final-Recipient: rfc822; ok@arrive.example", "Action: delivered", "Status: 2.0.0"));
  assert.deepEqual(parseBounce(src), [
    { addresses: ["rh@redirige.example", "paul@ailleurs.example"], reason: "boîte pleine — 5.2.2" },
    { addresses: ["jobs@bloque.example"], reason: "mail bloqué par le serveur de l'entreprise — 5.7.1" },
  ]);
});

test("parseBounce : un retard n'est pas un échec ; sans rapport, l'en-tête X-Failed-Recipients suffit", () => {
  const delayed = report("Final-Recipient: rfc822; rh@lente.example", "Action: delayed", "Status: 4.4.1");
  assert.deepEqual(parseBounce(bounce(delayed, "X-Failed-Recipients: rh@lente.example\r\n")), []);
  assert.deepEqual(parseBounce("From: Mailer-Daemon@mx.example\r\nX-Failed-Recipients: rh@exim.example\r\nSubject: Mail delivery failed\r\n\r\nThis message was created automatically."),
    [{ addresses: ["rh@exim.example"], reason: "adresse refusée" }]);
  assert.deepEqual(parseBounce("From: postmaster@x.example\r\n\r\nBonjour"), []);
  assert.deepEqual(parseBounce(""), []);
});
