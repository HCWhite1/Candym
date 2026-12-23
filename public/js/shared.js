// Règles communes au navigateur et au serveur (src/ importe ce fichier) :
// ni DOM ni Node ici, pour que les deux côtés appliquent exactement la même règle.

// Premier trou « [à compléter] » restant dans un texte, ou null.
export const findPlaceholder = text => String(text || "").match(/\[[^\]\n]{2,40}\]/)?.[0] || null;

// Un mail vers une entreprise déjà contactée est une relance, sauf si elle a été remise « à contacter »
// ou « à évaluer » : l'échange d'avant est clos, le prochain mail est un nouveau premier contact.
export const isRelance = (statut, historique) => !["a_evaluer", "a_contacter"].includes(statut)
  && (historique || []).some(h => h.type === "contact");

// Étiquette posée quand le dernier mail à une entreprise est revenu ; retirée au mail suivant, ou quand son email change.
export const UNDELIVERED_TAG = "Mail non distribué";

// Date locale « AAAA-MM-JJTHH:MM » : valeur d'un <input type="datetime-local"> et de entreprises.date_entretien
export function toLocalInput(d) {
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Type d'aperçu d'un document du coffre, ou "" : PDF et images matricielles seulement (ni SVG ni HTML, qui
// pourraient exécuter du script). Déduit du type enregistré, sinon de l'extension.
const PREVIEW_TYPES = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
};
export const previewType = ({ type, name }) => (Object.values(PREVIEW_TYPES).includes(type) ? type
  : PREVIEW_TYPES[String(name).split(".").pop().toLowerCase()] || "");
