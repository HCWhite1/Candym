// Fonctions pures : rapprochement expéditeur ↔ entreprise, classement heuristique
// d'une réponse (refus / acceptation / piste) et lecture des avis de non-distribution.
// Testable sans IMAP (voir tests/classify.test.js).

// Domaines grand public : une correspondance de domaine seul n'y prouve rien
// (deux entreprises différentes peuvent écrire depuis @gmail.com).
export const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "outlook.fr", "hotmail.com", "hotmail.fr",
  "live.com", "live.fr", "msn.com", "yahoo.com", "yahoo.fr", "orange.fr", "wanadoo.fr",
  "free.fr", "sfr.fr", "neuf.fr", "laposte.net", "icloud.com", "me.com",
  "protonmail.com", "proton.me", "gmx.com", "gmx.fr", "aol.com",
]);

export const domainOf = addr => {
  const a = String(addr || "").toLowerCase().trim();
  const at = a.lastIndexOf("@");
  return at < 1 ? "" : a.slice(at + 1);
};

// Fiches en cours d'échange : prioritaires quand plusieurs correspondent au même expéditeur
const ACTIVE = new Set(["contacte", "relancee", "piste", "acceptee", "refusee"]);

// Retrouve l'entreprise correspondant à un expéditeur : adresse exacte d'abord,
// sinon même domaine (hors domaines grand public — rh@entreprise.fr répond
// souvent à la place de jobs@entreprise.fr).
export function matchEntreprise(fromAddr, entreprises) {
  const addr = String(fromAddr || "").toLowerCase().trim();
  const domain = domainOf(addr);
  if (!domain) return null;
  // Plusieurs fiches peuvent partager une adresse ou un domaine (doublons, ancienne fiche fermée) :
  // à niveau de correspondance égal, la fiche réellement en cours d'échange l'emporte.
  const rank = e => (ACTIVE.has(e.statut) ? 0 : e.statut === "fermee" ? 2 : 1);
  let exact = null, byDomain = null;
  for (const e of entreprises) {
    const em = String(e.email || "").toLowerCase().trim();
    if (!domainOf(em)) continue;
    if (em === addr) { if (!exact || rank(e) < rank(exact)) exact = e; }
    else if (!FREEMAIL.has(domain) && domainOf(em) === domain && (!byDomain || rank(e) < rank(byDomain))) byDomain = e;
  }
  return exact || byDomain;
}

/* ---------- Avis de non-distribution ---------- */

// Expéditeurs automatiques des avis d'échec. Jamais une réponse de l'entreprise, même quand l'avis
// vient de son propre domaine (postmaster@entreprise.fr).
export const isBounceSender = addr => /^(?:mailer-daemon|postmaster|microsoftexchange[0-9a-f]+)@/i.test(String(addr || "").trim());

const BOUNCE_CAUSES = [
  [/^5\.1\.(?:1|2|3|10)$/, "adresse inexistante"],
  [/^[45]\.2\.2$/, "boîte pleine"],
  [/^[45]\.4\./, "serveur de l'entreprise injoignable"],
  [/^5\.7\./, "mail bloqué par le serveur de l'entreprise"],
];

// Adresses refusées pour de bon et raison donnée par le serveur : [{ addresses, reason }]. Lu dans le rapport
// RFC 3464 joint à l'avis, sinon dans l'en-tête X-Failed-Recipients. Un simple retard (« Action: delayed »)
// ne donne rien : le serveur réessaie encore.
export function parseBounce(source) {
  const blocks = String(source || "").replace(/\r\n?/g, "\n").replace(/\n[ \t]+/g, " ").split(/\n\n+/); // lignes repliées réunies
  const field = (block, name) => block.match(new RegExp(`^${name}:[ \\t]*(?:[\\w-]+[ \\t]*;)?[ \\t]*(.+)$`, "im"))?.[1].trim() || "";
  const addresses = list => list.map(a => a.replace(/[<>]/g, "").trim().toLowerCase()).filter(domainOf);
  const reports = blocks.filter(b => /^final-recipient:/im.test(b));
  if (!reports.length) {
    return addresses(field(blocks[0], "x-failed-recipients").split(",")).map(a => ({ addresses: [a], reason: "adresse refusée" }));
  }
  return reports.filter(b => /^action:[ \t]*failed/im.test(b)).map(b => {
    const status = field(b, "status").split(" ")[0];
    const detail = field(b, "diagnostic-code").replace(/ \d{3}[- ]\d\.\d+\.\d+(?= )/g, "").slice(0, 200); // code répété à chaque ligne
    return {
      addresses: addresses([field(b, "original-recipient"), field(b, "final-recipient")]),
      reason: [BOUNCE_CAUSES.find(([re]) => re.test(status))?.[1] || "adresse refusée", detail || status].filter(Boolean).join(" — "),
    };
  });
}

/* ---------- Nettoyage du texte ---------- */

// Minuscules, apostrophes typographiques (’) ramenées à ', espaces normalisés.
export const normalize = s => String(s || "")
  .normalize("NFC")
  .toLowerCase()
  .replace(/[‘’ʼ´`]/g, "'")
  .replace(/[  ]/g, " ")
  .replace(/[ \t]+/g, " ");

// Début de la partie citée d'une réponse : en-têtes Gmail/Outlook/Apple (FR et EN).
const QUOTE_MARKERS = [
  /\n[ \t]*le [^\n]{0,200}(?:\n[^\n]{0,120})?a (?:[ée]|\S{1,3})crit ?:/i, // tolère un « é » mal décodé
  /\n[ \t]*on [^\n]{0,200}(?:\n[^\n]{0,120})?wrote ?:/i,
  /\n[ \t]*-{2,} ?(?:message d'origine|original message|message transf[ée]r[ée]|forwarded message)/i,
  /\n[ \t]*_{8,}[ \t]*\n/,
  /\n[ \t]*\*?(?:de|from) ?:\*? [^\n]+\n[ \t]*\*?(?:envoy[ée]|sent|date) ?:/i,
  /\n-- ?\n/, // séparateur de signature
];

// Ne garde que ce que l'expéditeur a écrit : coupe à la première citation,
// retire les lignes « > … ». Sans cela, les mots de ton propre message
// (« disponible pour un entretien ») faussent le classement.
export function stripQuoted(text) {
  let t = "\n" + String(text || "").replace(/\r\n?/g, "\n");
  let cut = t.length;
  for (const re of QUOTE_MARKERS) {
    const m = re.exec(t);
    if (m && m.index < cut) cut = m.index;
  }
  t = t.slice(0, cut);
  return t.split("\n").filter(l => !/^\s*>/.test(l)).join("\n").trim();
}

// Formules conditionnelles des accusés de réception : elles décrivent ce qui pourrait arriver, pas une décision.
// Toute la phrase est ignorée quand la condition porte sur la candidature (« si votre profil est retenu, nous vous
// recontacterons ») ou sur une absence de réponse (« sans retour sous 3 semaines, considérez que… »). Pour un autre
// « si », la condition seule : « si vous êtes libre, venez nous voir » reste une piste. « Même si » n'en est pas une.
const CONDITIONAL = [
  /(?<![\p{L}\d]|même )(?:si|dans le cas où|au cas où) (?:(?:votre|ta|ton) (?:candidature|profil|dossier|parcours|cv)|elle|celle-ci|nous)(?!\p{L})[^.!?]*/gu,
  /(?<!\p{L})(?:(?:sans|en l'absence de|à défaut de|faute de) (?:réponse|retour|nouvelles?)|(?:passé|au-delà de) ce délai)[^.!?]*/gu,
  /(?<![\p{L}\d]|même )si [^,.!?;]*/gu,
];

// Objet d'une réponse (« RE: … ») : c'est ton propre objet, il ne dit rien de la réponse.
export const isReplySubject = subject => /^\s*(?:re|r[ée]f|tr|fwd?|aw|sv)\s*:/i.test(subject || "");

// Messages d'absence : ce n'est pas une réponse de l'entreprise, ils ne doivent pas
// remettre à zéro le délai de relance. (Un accusé de réception automatique, lui,
// reste une réponse neutre.)
export const isOutOfOffice = subject =>
  /(?:r[ée]ponse automatique|automatic reply|auto[- ]?reply|out of office|absent(?:e)? du bureau|message d'absence|^\s*absence\b)/i
    .test(subject || "");

/* ---------- Classement ---------- */

// Signaux forts : une seule occurrence suffit. Signaux faibles : jamais décisifs seuls.
const SIGNALS = {
  refus: [
    /(?:pas|plus) (?:pu |pouvoir |en mesure de )?donner (?:une )?suite/,
    /ne (?:donnerons|donnera|pourrons donner|pouvons donner) pas suite/,
    /\bpas (?:été )?retenue?s?\b/,
    /(?:ne |n')(?:recrutons|recherchons|prenons|accueillons|proposons|avons|embauchons) (?:pas|plus) (?:de |d')?(?:besoin|alternant|apprenti|stagiaire|contrat|poste|place|profil)/,
    /ne (?:pouvons|pourrons|pourrions) (?:malheureusement )?pas (?:vous )?(?:proposer|accueillir|prendre|retenir|recruter|répondre favorablement)/,
    /(?:aucun|pas de) (?:poste|place|besoin|offre) (?:disponible|ouvert|vacant|en alternance|d'alternance|d'alternant|pour le moment|actuellement|à pourvoir)/,
    /ne (?:correspond|correspondent) pas (?:à|a) (?:nos|notre) (?:besoins?|attentes|recherches?)/,
    /(?:d[ée]cision|r[ée]ponse|avis) (?:est )?(?:d[ée]favorable|n[ée]gative)/,
    /poste (?:est |a (?:déjà )?été )?(?:déjà )?pourvu/,
    /(?:nous sommes|sommes|équipe est|effectifs? (?:sont|est)) (?:déjà )?compl[eè]te?s?\b/,
  ],
  acceptee: [
    /(?<!pas )(?<!pas été )retenu votre candidature/,
    /votre candidature (?:a été |est )?(?:retenue|acceptée)/,
    /(?:heureux|heureuse|ravie?s?|plaisir) de vous (?:accueillir|compter parmi)/,
    /bienvenue (?:chez|dans|parmi)/,
    /promesse d'embauche/,
    /(?:signature|signer) (?:du |le |de votre |votre )?contrat/,
    /(?:proposition|offre) de contrat/,
  ],
  piste: [
    /(?:propos(?:er?|ons)|organiser|fixer|planifier|convenir d'|caler) ?(?:un |d'un |le )?(?:entretien|rendez-vous|rdv|échange|appel|visio)/,
    /(?:vos|quelles sont vos|indiquer vos|communiquer vos|vos prochaines) disponibilit/,
    /(?:souhaiterions|aimerions|voudrions|souhaitons|aimerais|souhaiterais|serions ravis de) (?:bien )?(?:vous )?(?:rencontrer|échanger|appeler|contacter|en savoir plus)/,
    /(?:votre )?profil (?:nous )?(?:intéresse|a retenu (?:notre|toute notre) attention|correspond à)/,
    /int[ée]ress[ée]e?s? par votre (?:profil|candidature)/,
    /(?:pouvez|pourriez)[- ]vous (?:nous )?(?:rappeler|appeler|joindre|passer|venir)/,
    /(?:venez|venir|passer) (?:avec votre cv|nous voir|nous rencontrer|à l'agence|dans nos locaux)/,
    /(?:transmettre|envoyer|faire parvenir) (?:votre |un |ton )?(?:cv|portfolio)/,
    /test technique|entretien (?:technique|téléphonique|en visio|le \d|(?:ce |le )?(?:lundi|mardi|mercredi|jeudi|vendredi))/,
    /(?:je vous|nous vous) (?:appellerai|appellerons|rappellerai|rappellerons|recontacterai|recontacterons)/,
  ],
};

const WEAK = {
  refus: [/malheureusement/, /regrett(?:ons|e)/, /d[ée]sol[ée]/, /à notre grand regret/],
  piste: [/entretien/, /rendez-vous/, /disponible/, /rencontrer/],
};

// Expressions trouvées dans le texte (et non les motifs regex) : elles sont montrées sous la notification.
const hits = (res, s) => res.map(r => s.match(r)?.[0].trim()).filter(Boolean);

// Analyse une réponse : renvoie le classement et les expressions qui l'expliquent.
// Règles :
//  - acceptation forte sans refus fort → acceptee ;
//  - refus fort sans signal positif fort → refusee ;
//  - piste forte sans refus fort → piste ;
//  - signaux contradictoires ou seulement faibles → null (à classer depuis la notification).
export function analyze(subject, text) {
  const body = stripQuoted(text);
  const s = CONDITIONAL.reduce((t, re) => t.replace(re, " "), normalize((isReplySubject(subject) ? "" : subject + "\n") + body));
  const strong = {
    refus: hits(SIGNALS.refus, s),
    acceptee: hits(SIGNALS.acceptee, s),
    piste: hits(SIGNALS.piste, s),
  };
  const weak = { refus: hits(WEAK.refus, s), piste: hits(WEAK.piste, s) };
  const r = strong.refus.length, a = strong.acceptee.length, p = strong.piste.length;

  let classement = null;
  if (a && !r) classement = "acceptee";
  else if (r && !a && !p) classement = "refusee";
  else if (p && !r) classement = "piste";

  return { classement, strong, weak, text: body };
}
