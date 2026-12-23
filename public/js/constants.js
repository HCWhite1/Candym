// Statuts possibles d'une candidature, dans l'ordre d'affichage, avec leur libellé et leur couleur
export const STATUTS = {
  a_evaluer:   { label: "À évaluer",              color: "#8B93A7" },
  a_contacter: { label: "À contacter",            color: "#5B9DFF" },
  contacte:    { label: "Contactée — en attente", color: "#4DD0E1" },
  relancee:    { label: "Relancée — en attente",  color: "#FFB454" },
  piste:       { label: "Piste / Entretien",      color: "#C084FC" },
  acceptee:    { label: "Acceptée",               color: "#3DDC84" },
  refusee:     { label: "Refusée",                color: "#FF6B6B" },
  fermee:      { label: "Fermée / abandonnée",    color: "#6B7280" },
};

export const STATUT_ORDER = Object.keys(STATUTS);

export const PERT_ORDER = { haute: 0, moyenne: 1, faible: 2, "": 3 };

// Types de modèle : le bouton « Relancer » ouvre le premier modèle de type relance
export const TEMPLATE_KINDS = {
  candidature: "Candidature",
  relance: "Relance",
  autre: "Autre",
};

// Modes « brouillon » (Réglages → Mode d'envoi) : libellé du bouton qui ouvre le mail pré-rempli
export const DRAFT_BUTTONS = {
  gmail: "Ouvrir dans Gmail",
  outlook: "Ouvrir dans Outlook",
  mailto: "Ouvrir dans ma messagerie",
};

// Statuts d'un envoi SMTP
export const OUTBOX_STATUS = {
  pending: { label: "Programmé", cls: "st-pending" },
  sending: { label: "En cours", cls: "st-pending" },
  sent: { label: "Envoyé", cls: "st-sent" },
  failed: { label: "Échec", cls: "st-failed" },
  cancelled: { label: "Annulé", cls: "st-cancelled" },
};
