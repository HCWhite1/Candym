// La bonne alternance (API apprentissage.beta.gouv.fr, jeton personnel) : offres
// d'alternance, et entreprises susceptibles de recruter des alternants sans offre
// publiée (candidatures spontanées). Le jeton reste dans le coffre Windows ; le
// serveur sert de relais, le navigateur restant limité à l'app (CSP connect-src 'self').
import { Router } from "express";
import { getLbaToken, setLbaToken, deleteLbaToken } from "../secrets.js";
import { httpError, fetchJson } from "../http.js";
import { safeUrl } from "../security.js";
import { followedMatcher, DEPARTEMENT } from "./annuaire.js";

export const lbaRouter = Router();

// RADAR_LBA_URL : faux serveur local (tests automatisés uniquement)
const API = process.env.RADAR_LBA_URL || "https://api.apprentissage.beta.gouv.fr/api";

// Codes ROME (référentiel des métiers de France Travail) de l'informatique
export const METIERS = {
  M1805: "Études et développement informatique",
  M1810: "Production et exploitation de systèmes d'information",
  M1801: "Administration de systèmes d'information",
  M1802: "Expertise et support en systèmes d'information",
  M1806: "Conseil et maîtrise d'ouvrage en systèmes d'information",
  E1205: "Réalisation de contenus multimédias (web)",
};

export const NIVEAUX = { 5: "Bac+2 (BTS, DUT)", 6: "Bac+3 (licence, BUT)", 7: "Bac+5 (master, ingénieur)" };

async function searchJobs(params, token = getLbaToken()) {
  if (!token) throw httpError(400, "Aucun jeton La bonne alternance : ajoute-le dans Réglages.");
  return fetchJson(API + "/job/v1/search", params, {
    service: "La bonne alternance",
    headers: { Authorization: `Bearer ${token}` },
    errors: {
      400: [400, "Recherche refusée par La bonne alternance (paramètres invalides)."],
      401: [400, "Jeton refusé par La bonne alternance : il est peut-être révoqué, ou mal copié."],
      403: [400, "Ce jeton n'a pas accès à la recherche d'offres."],
      429: [503, "Trop de recherches d'affilée (60 par minute) : réessaie dans un instant."],
    },
  });
}

// « 12 RUE DE LA PAIX 69000 LYON » → rue, code postal, ville
function splitAddress(address = "") {
  const m = address.match(/^(.*?)[,\s]*(\d{5})\s+(.+?)\s*$/);
  return m ? { rue: m[1].trim(), cp: m[2], ville: m[3] } : { rue: address.trim(), cp: "", ville: "" };
}

function shapeWorkplace(w = {}) {
  const address = w.location?.address || "";
  return {
    nom: w.brand || w.name || w.legal_name || "",
    raisonSociale: w.legal_name || "",
    siren: /^\d{14}$/.test(w.siret || "") ? w.siret.slice(0, 9) : "",
    site: safeUrl(w.website),
    taille: w.size || "",
    activite: w.domain?.naf?.label || "",
    adresse: address,
    ...splitAddress(address),
  };
}

function shapeJob(j) {
  const offer = j.offer || {};
  const contract = j.contract || {};
  return {
    id: j.identifier?.id || j.identifier?.partner_job_id || "",
    source: j.identifier?.partner_label || "",
    titre: offer.title || "",
    description: String(offer.description || "").slice(0, 600),
    debut: contract.start || "",
    dureeMois: contract.duration ?? null,
    teletravail: contract.remote || "",
    niveau: offer.target_diploma?.label || "",
    publication: offer.publication?.creation || "",
    lien: safeUrl(j.apply?.url),
    tel: j.apply?.phone || "",
    ecole: !!j.is_delegated, // offre publiée par une école pour le compte d'une entreprise
    ...shapeWorkplace(j.workplace),
  };
}

function shapeRecruiter(r) {
  return {
    id: r.identifier?.id || "",
    lien: safeUrl(r.apply?.url),
    tel: r.apply?.phone || "",
    ...shapeWorkplace(r.workplace),
  };
}

lbaRouter.get("/status", (req, res) => res.json({ configured: !!getLbaToken() }));

lbaRouter.get("/metiers", (req, res) => res.json({ metiers: METIERS, niveaux: NIVEAUX }));

// Le jeton est vérifié par une petite recherche avant d'être enregistré.
lbaRouter.put("/token", async (req, res) => {
  const token = String(req.body?.token ?? "").trim();
  if (!/^[\x21-\x7e]{20,4096}$/.test(token)) throw httpError(400, "Jeton invalide : colle-le en entier, sans espace.");
  await searchJobs({ departements: "75", romes: "M1805" }, token);
  setLbaToken(token);
  res.json({ configured: true });
});

lbaRouter.delete("/token", (req, res) => {
  deleteLbaToken();
  res.json({ configured: false });
});

lbaRouter.get("/recherche", async ({ query }, res) => {
  const dep = String(query.departement ?? "").trim().toUpperCase();
  if (!DEPARTEMENT.test(dep)) throw httpError(400, "Département invalide");
  const romes = String(query.romes ?? "").split(",").filter(c => c in METIERS);
  if (!romes.length) throw httpError(400, "Choisis au moins un métier");
  const niveau = String(query.niveau ?? "");
  const data = await searchJobs({
    departements: dep,
    romes: romes.join(","),
    target_diploma_level: niveau in NIVEAUX ? niveau : undefined,
  });

  const followed = followedMatcher();
  const mark = e => ({ ...e, dejaSuivie: followed(e.siren, e.nom, e.raisonSociale) });

  const jobs = (data.jobs || []).map(shapeJob).map(mark)
    .sort((a, b) => String(b.publication).localeCompare(String(a.publication)));
  const recruiters = (data.recruiters || []).map(shapeRecruiter).map(mark);
  res.json({ jobs, recruiters, warnings: (data.warnings || []).map(w => w.message) });
});
