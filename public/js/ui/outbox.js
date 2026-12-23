// Suivi des envois SMTP : programmés, envoyés, échoués — annuler ou relancer.
import { api } from "../api.js";
import { OUTBOX_STATUS } from "../constants.js";
import { byId } from "../state.js";
import { UNDELIVERED_TAG } from "../shared.js";
import { $, html, toast, busy, fmtDateTime } from "../utils.js";
import { showModal } from "./modals.js";

let items = [];
const count = (...statuses) => items.filter(o => statuses.includes(o.status)).length;

// À appeler avant un envoi : demande confirmation si une de ces entreprises attend déjà un mail programmé,
// ou si son adresse a renvoyé le précédent. Renvoie false si l'utilisateur renonce.
export function confirmRecipients(ids) {
  const targets = ids.map(byId).filter(Boolean);
  const ask = (list, message) => !list.length
    || confirm(`${message}\n\n${list.slice(0, 8).map(e => `• ${e.nom} (${e.email})`).join("\n")}${list.length > 8 ? `\n… et ${list.length - 8} autre(s)` : ""}\n\nContinuer quand même ?`);
  const waiting = new Set(items.filter(o => ["pending", "sending"].includes(o.status)).map(o => o.entrepriseId));
  return ask(targets.filter(e => waiting.has(e.id)), "Un autre mail est déjà programmé pour :")
    && ask(targets.filter(e => e.tags.includes(UNDELIVERED_TAG)), "Le dernier mail n'a pas pu être distribué, et l'adresse n'a pas changé depuis :");
}

function rowHtml(o) {
  const st = OUTBOX_STATUS[o.status];
  const late = o.status === "pending" && new Date(o.sendAt) < new Date(Date.now() - 2 * 60000);
  const when = o.status === "sent" ? `envoyé ${fmtDateTime(o.sentAt)}` : `prévu ${fmtDateTime(o.sendAt)}`;
  return html`<div class="obrow">
    <span class="obstatus ${st.cls}">${st.label}</span>
    <div class="obmain">
      <div class="obtitle"><b>${o.entreprise || "Entreprise supprimée"}</b> <span class="muted small">→ ${o.toEmail}</span></div>
      <div class="obsubj">${o.subject}</div>
      <div class="obmeta">${when}${o.attachments.length > 0 && ` · ${o.attachments.length} pièce(s) jointe(s)`}${late && html` · <span class="warn-text">en retard</span>`}</div>
      ${o.error && html`<div class="oberror">${o.error}</div>`}
    </div>
    <div class="obactions">
      ${["pending", "failed"].includes(o.status) && html`<button class="btn small" data-obcancel="${o.id}">Annuler</button>`}
      ${["failed", "cancelled"].includes(o.status) && html`<button class="btn small" data-obretry="${o.id}">Renvoyer</button>`}
    </div>
  </div>`;
}

function render() {
  const pending = count("pending", "sending"), failed = count("failed");
  $("#outboxCount").textContent = failed ? `(${failed} ⚠)` : pending ? `(${pending})` : "";
  $("#outboxCount").classList.toggle("warn-text", failed > 0);
  $("#outboxSummary").textContent = items.length ? `${pending} programmé(s) · ${failed} en échec · ${count("sent")} envoyé(s)` : "";
  $("#outboxList").innerHTML = items.length
    ? html`${items.map(rowHtml)}`
    : html`<p class="hint">Aucun envoi. En mode SMTP (Réglages → Envoi des mails), les mails envoyés ou programmés depuis l'app apparaissent ici.</p>`;
}

export async function refreshOutbox() {
  try { items = await api.outbox.list(); } catch { return; }
  render();
}

export function openOutbox() {
  showModal("#mOutbox");
  return refreshOutbox();
}

export function initOutbox() {
  $("#btnOutbox").addEventListener("click", openOutbox);
  $("#outboxList").addEventListener("click", ev => {
    const btn = ev.target.closest("[data-obcancel], [data-obretry]");
    const { obcancel, obretry } = btn?.dataset || {};
    if (!btn || (obcancel && !confirm("Annuler cet envoi ?"))) return;
    if (obretry && !confirmRecipients([items.find(o => o.id === Number(obretry))?.entrepriseId])) return;
    busy(btn, async () => {
      await (obcancel ? api.outbox.cancel(obcancel) : api.outbox.retry(obretry));
      toast(obcancel ? "Envoi annulé" : "Envoi relancé");
      await refreshOutbox();
    });
  });
}
