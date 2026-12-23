// Annuaire des entreprises (data.gouv) : compléter une fiche (SIREN, adresse, état).
// Découvrir : entreprises d'un secteur dans un département (annuaire), ou offres
// d'alternance et entreprises qui recrutent des alternants (La bonne alternance).
import { api } from "../api.js";
import { state, byId, updateEntreprise, changeStatut } from "../state.js";
import { $, $$, html, toast, busy, prefs, safeUrl } from "../utils.js";
import { icon } from "../icons.js";
import { showModal, closeModals } from "./modals.js";
import { renderAll } from "./render.js";
import { openDrawer } from "./drawer.js";

const joined = (parts, sep = " · ") => parts.filter(Boolean).join(sep);
const resultMeta = r => joined([r.activite, r.effectif && `${r.effectif} salariés`, r.categorie, r.creation && `créée en ${r.creation.slice(0, 4)}`]);

// Adresse sans le « code postal + ville » final (déjà rangés dans leurs propres champs)
const reEsc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const streetOf = r => r.adresse.replace(new RegExp(`\\s*${reEsc(r.cp)}\\s+${reEsc(r.ville)}\\s*$`, "i"), "");

export const ficheUrl = siren => `https://annuaire-entreprises.data.gouv.fr/entreprise/${siren}`;
const link = (url, label) => safeUrl(url) && html` · <a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;

// Une ligne de résultat, commune aux trois recherches
const resultRow = ({ title, address, meta, action, known }) => html`
  <div class="annrow ${known ? "known" : ""}">
    <div class="annmain">
      <div>${title}</div>
      <div class="muted small">${address}</div>
      <div class="muted small">${meta}</div>
    </div>
    ${action}
  </div>`;
const addButton = (r, key) => (r.dejaSuivie
  ? html`<span class="pill">déjà suivie</span>`
  : html`<button class="btn small" data-add="${key}">${icon("plus", 13)} Ajouter</button>`);

// Affiche « Recherche… », puis le résultat de `load` mis en forme par `render`, ou l'erreur à sa place
async function showResults(sel, waiting, load, render) {
  const box = $(sel);
  box.innerHTML = html`<p class="hint">${waiting}</p>`;
  try {
    box.innerHTML = render(await load());
  } catch (err) {
    box.innerHTML = html`<p class="hint warn">${err.message}</p>`;
  }
}

/* ---------- Compléter une fiche ---------- */
let enrichId = null;
let enrichResults = [];

export function openEnrich(id) {
  const e = byId(id);
  if (!e) return;
  enrichId = e.id;
  $("#enNom").textContent = e.nom;
  $("#enQ").value = e.nom;
  $("#enCp").value = e.cp || "";
  showModal("#mEnrich");
  searchEnrich();
}

function searchEnrich() {
  const q = $("#enQ").value.trim();
  $("#enResults").innerHTML = "";
  if (q.length < 3) { toast("Saisis au moins 3 caractères", "warn"); return; }
  showResults("#enResults", "Recherche dans l'annuaire…", () => api.annuaire.recherche({ q, cp: $("#enCp").value.trim() }), ({ results, elargie }) => {
    enrichResults = results;
    if (!results.length) return html`<p class="hint">Aucun résultat. Essaie un nom plus court ou retire le code postal.</p>`;
    return html`${elargie && html`<p class="hint">Rien avec ce code postal : résultats pour toute la France.</p>`}
      ${results.map((r, i) => resultRow({
        title: html`<b>${r.nom}</b>${r.enseigne && r.enseigne !== r.nom && html` <span class="muted">(${r.enseigne})</span>`}
          ${!r.ouverte && html`<span class="pill danger">fermée</span>`}`,
        address: r.adresse,
        meta: html`${resultMeta(r)} · SIREN <a href="${ficheUrl(r.siren)}" target="_blank" rel="noopener noreferrer">${r.siren}</a>`,
        action: html`<button class="btn small primary" data-use="${i}">Utiliser</button>`,
      }))}`;
  });
}

async function applyEnrich(r) {
  const e = byId(enrichId);
  if (!e) return;
  const overwrite = $("#enOverwrite").checked;
  const found = { adresse: streetOf(r), cp: r.cp, ville: r.ville, activite: r.activite };
  const patch = Object.fromEntries(Object.entries(found).filter(([key, value]) => value && (overwrite || !e[key])));
  await updateEntreprise(e.id, { ...patch, siren: r.siren });
  if (!r.ouverte && e.statut !== "fermee"
      && confirm(`${r.nom} est fermée d'après l'annuaire. Passer « ${e.nom} » en « Fermée / abandonnée » ?`)) {
    await changeStatut(byId(e.id), "fermee");
  }
  closeModals();
  renderAll();
  openDrawer(e.id);
  toast("Fiche complétée depuis l'annuaire");
}

/* ---------- Découvrir : source et portails d'offres ---------- */

// Département le plus représenté dans tes entreprises (point de départ de la recherche)
function guessDepartement() {
  const counts = {};
  for (const e of state.entreprises) {
    const d = String(e.cp || "").slice(0, 2);
    if (/^\d{2}$/.test(d)) counts[d] = (counts[d] || 0) + 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
}

const SOURCE_KEY = "radar.discoverSource";
const source = () => $('input[name="diSource"]:checked')?.value || "annuaire";

// Nom, page de recherche, paramètre des mots-clés, paramètre du lieu
const BUILTIN_PORTALS = [
  ["Welcome to the Jungle", "https://www.welcometothejungle.com/fr/jobs", "query", "aroundQuery"],
  ["LinkedIn", "https://www.linkedin.com/jobs/search/", "keywords", "location"],
  ["Indeed", "https://fr.indeed.com/jobs", "q", "l"],
  ["HelloWork", "https://www.hellowork.com/fr-fr/emploi/recherche.html", "k", "l"],
  ["France Travail", "https://candidat.francetravail.fr/offres/recherche", "motsCles", "lieux"],
  ["1jeune1solution", "https://www.1jeune1solution.gouv.fr/stages", "motCle", "localisation"],
];

function renderPortals() {
  const enc = encodeURIComponent;
  const q = $("#poQuery").value.trim(), loc = $("#poLoc").value.trim(), contrat = $("#poContrat").value;
  const card = (name, href) => html`<a class="portal-card" href="${href}" target="_blank" rel="noopener noreferrer"><span>${name}</span><span class="p-ext">↗</span></a>`;
  const custom = p => safeUrl(p.url.replaceAll("{q}", enc(q)).replaceAll("{loc}", enc(loc)).replaceAll("{contrat}", enc(contrat))) || "#";
  $("#poList").innerHTML = html`
    ${BUILTIN_PORTALS.map(([name, page, qKey, locKey]) => card(name, `${page}?${qKey}=${enc(joined([q, contrat], " "))}${loc && `&${locKey}=${enc(loc)}`}`))}
    ${state.settings.customPortals.map((p, i) => html`
      <div class="portal-wrap">
        ${card(p.name, custom(p))}
        <button class="portal-del" type="button" data-del-portal="${i}" title="Supprimer ${p.name}" aria-label="Supprimer ${p.name}">×</button>
      </div>`)}`;
}

async function savePortals(customPortals, message) {
  Object.assign(state.settings, await api.settings.update({ customPortals }));
  renderPortals();
  toast(message);
}

function showSource() {
  const current = source();
  for (const el of $$("#mDiscover [data-source]")) el.hidden = el.dataset.source !== current;
  for (const el of $$("#mDiscover [data-not-source]")) el.hidden = el.dataset.notSource === current;
  $("#diResults").innerHTML = "";
  prefs.set(SOURCE_KEY, current);
  if (current === "lba") loadLba();
  if (current === "portals") renderPortals();
}

const checkList = (labels, checked) => html`${Object.entries(labels).map(([code, label]) => html`
  <label class="checkline"><input type="checkbox" value="${code}" ${checked.includes(code) ? "checked" : ""}> ${label} <span class="muted small">${code}</span></label>`)}`;
const checkedCodes = sel => $$(`${sel} input:checked`).map(c => c.value).join(",");

export async function openDiscover() {
  showModal("#mDiscover");
  $("#diDep").value ||= guessDepartement();
  $("#poLoc").value ||= $("#diDep").value;
  const radio = $$('input[name="diSource"]').find(r => r.value === prefs.get(SOURCE_KEY));
  if (radio) radio.checked = true;
  showSource();
  if ($("#diNaf").childElementCount) return;
  try {
    $("#diNaf").innerHTML = checkList(await api.annuaire.secteurs(), ["62.01Z", "62.02A", "58.29C"]);
  } catch (err) { toast(err.message, "err"); }
}

/* ---------- Découvrir : annuaire ---------- */
let found = []; // entreprises affichées, dans l'ordre des boutons « Ajouter »

function searchDiscover(page = 1) {
  if (source() === "lba") return searchLba();
  const params = { departement: $("#diDep").value.trim(), naf: checkedCodes("#diNaf"), page };
  return showResults("#diResults", "Recherche dans l'annuaire…", () => api.annuaire.decouvrir(params), r => {
    found = r.results;
    return html`
      <p class="hint">${r.total} entreprise(s) active(s) · page ${r.page} / ${r.pages}${r.masquees > 0 && ` · ${r.masquees} masquée(s) sur cette page (aucun établissement ouvert dans le département)`}</p>
      ${found.map((e, i) => resultRow({
        title: html`<b>${e.enseigne || e.nom}</b>${e.enseigne && e.enseigne !== e.nom && html` <span class="muted small">${e.nom}</span>`}`,
        address: e.adresse,
        meta: html`${resultMeta(e)}${link(ficheUrl(e.siren), "fiche")}`,
        action: addButton(e, `annuaire:${i}`),
        known: e.dejaSuivie,
      }))}
      <div class="btnrow pager">
        <button class="btn small" data-page="${r.page - 1}" ${r.page <= 1 ? "disabled" : ""}>← Précédente</button>
        <button class="btn small" data-page="${r.page + 1}" ${r.page >= r.pages ? "disabled" : ""}>Suivante →</button>
      </div>`;
  });
}

/* ---------- Découvrir : La bonne alternance ---------- */
let lba = { jobs: [], recruiters: [] };
const TELETRAVAIL = { onsite: "sur site", remote: "télétravail", hybrid: "hybride" };
const dateFr = iso => new Date(iso).toLocaleDateString("fr-FR");

async function loadLba() {
  try {
    $("#lbMissing").hidden = (await api.lba.status()).configured;
    if ($("#lbMetiers").childElementCount) return;
    const { metiers, niveaux } = await api.lba.metiers();
    $("#lbMetiers").innerHTML = checkList(metiers, ["M1805", "M1810"]);
    $("#lbNiveau").innerHTML = html`<option value="">Tous niveaux</option>${Object.entries(niveaux).map(([n, label]) => html`
      <option value="${n}" ${n === "5" ? "selected" : ""}>${label}</option>`)}`;
  } catch (err) { toast(err.message, "err"); }
}

const jobMeta = j => joined([
  j.debut && `début ${dateFr(j.debut)}`,
  j.dureeMois && `${j.dureeMois} mois`,
  j.niveau,
  TELETRAVAIL[j.teletravail],
  j.publication && `publiée le ${dateFr(j.publication)}`,
  j.source,
]);

function searchLba() {
  const params = { departement: $("#diDep").value.trim(), romes: checkedCodes("#lbMetiers"), niveau: $("#lbNiveau").value };
  return showResults("#diResults", "Recherche sur La bonne alternance…", () => api.lba.recherche(params), r => {
    lba = r;
    return html`
      ${r.warnings.map(w => html`<p class="hint warn">${w}</p>`)}
      <p class="hint"><b>${r.jobs.length} offre(s) d'alternance</b></p>
      ${r.jobs.length ? r.jobs.map((j, i) => resultRow({
        title: html`<b>${j.titre}</b>${j.ecole && html`<span class="pill" title="Offre publiée par une école pour le compte d'une entreprise">via une école</span>`}`,
        address: joined([j.nom, joined([j.cp, j.ville], " ")]),
        meta: html`${jobMeta(j)}${link(j.lien, "voir l'offre")}`,
        action: addButton(j, `jobs:${i}`),
        known: j.dejaSuivie,
      })) : html`<p class="hint">Aucune offre pour ces métiers dans ce département.</p>`}
      <p class="hint mt"><b>${r.recruiters.length} entreprise(s) qui recrutent souvent des alternants</b> · sans offre publiée : candidature spontanée</p>
      ${r.recruiters.map((e, i) => resultRow({
        title: html`<b>${e.nom}</b>`,
        address: e.adresse,
        meta: html`${joined([e.activite, e.taille && `${e.taille} salariés`])}${link(e.site, "site")}`,
        action: addButton(e, `recruiters:${i}`),
        known: e.dejaSuivie,
      }))}`;
  });
}

// Fiche pré-remplie depuis un résultat ; `key` : « annuaire:3 », « jobs:0 » ou « recruiters:2 »
function ficheFrom(key) {
  const [kind, index] = key.split(":");
  if (kind === "annuaire") {
    const r = found[index];
    return {
      nom: r.enseigne || r.nom, activite: r.activite, adresse: streetOf(r), cp: r.cp, ville: r.ville, siren: r.siren, statut: "a_evaluer",
      note: `Trouvée via l'annuaire (${r.naf}${r.effectif ? `, ${r.effectif} salariés` : ""}). Chercher l'email et le site.`,
    };
  }
  const e = lba[kind][index];
  const origine = kind === "jobs"
    ? [`Offre La bonne alternance : « ${e.titre} »${e.debut ? `, début ${dateFr(e.debut)}` : ""}.`, e.lien]
    : ["Repérée par La bonne alternance : recrute souvent des alternants (candidature spontanée).", e.lien && `Postuler : ${e.lien}`];
  return {
    nom: e.nom, activite: e.activite, adresse: e.rue, cp: e.cp, ville: e.ville, siren: e.siren, url: e.site, tel: e.tel, statut: "a_evaluer",
    note: joined([...origine, "Chercher l'email du recruteur."], "\n"),
  };
}

export function initAnnuaire({ openEdit }) {
  for (const radio of $$('input[name="diSource"]')) radio.addEventListener("change", showSource);
  $("#lbOpenSettings").addEventListener("click", () => {
    closeModals();
    $("#btnSettings").click();
    $("#secLba").open = true;
    $("#secLba").scrollIntoView({ block: "nearest" });
    $("#s_lba_token").focus();
  });
  $("#enSearch").addEventListener("click", searchEnrich);
  $("#enQ").addEventListener("keydown", ev => { if (ev.key === "Enter") searchEnrich(); });
  $("#enResults").addEventListener("click", ev => {
    const b = ev.target.closest("[data-use]");
    if (b) busy(b, () => applyEnrich(enrichResults[b.dataset.use]));
  });

  $("#btnDiscover").addEventListener("click", openDiscover);
  for (const id of ["#poQuery", "#poLoc", "#poContrat"]) $(id).addEventListener("input", renderPortals);
  $("#poAddBtn").addEventListener("click", ev => {
    const name = $("#poNewName").value.trim(), url = $("#poNewUrl").value.trim();
    if (!name || !/^https?:\/\//i.test(url)) { toast("Nom et URL http(s) requis", "warn"); return; }
    busy(ev.currentTarget, async () => {
      await savePortals([...state.settings.customPortals, { id: String(Date.now()), name, url }], `Source « ${name} » ajoutée`);
      $("#poNewName").value = $("#poNewUrl").value = "";
      $("#poAddBox").open = false;
    });
  });
  $("#poList").addEventListener("click", ev => {
    const del = ev.target.closest("[data-del-portal]");
    if (del) busy(del, () => savePortals(state.settings.customPortals.filter((_, i) => i !== Number(del.dataset.delPortal)), "Source supprimée"));
  });

  $("#diSearch").addEventListener("click", () => searchDiscover());
  $("#diDep").addEventListener("keydown", ev => { if (ev.key === "Enter") searchDiscover(); });
  $("#diResults").addEventListener("click", ev => {
    const page = ev.target.closest("[data-page]"), add = ev.target.closest("[data-add]");
    if (page) searchDiscover(Number(page.dataset.page));
    if (!add) return;
    closeModals();
    openEdit(null, ficheFrom(add.dataset.add));
  });
}
