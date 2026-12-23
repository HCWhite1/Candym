// Erreurs HTTP et appels aux API tierces, communs à toutes les routes.
// Express 5 transmet au gestionnaire final (server.js) toute erreur levée, même par une route async.

// Erreur dont le message s'adresse à l'utilisateur (`expose` : montré tel quel, même en 5xx).
export const httpError = (status, message) => Object.assign(new Error(message), { status, expose: true });

// Route dont l'échec est « attendu » (mot de passe, réseau) : 400 + message clair, jamais une erreur 500.
export const attempt = (fn, prefix = "") => async (req, res) => {
  try {
    res.json(await fn(req.body ?? {}));
  } catch (err) {
    throw httpError(err.status || 400, prefix + err.message);
  }
};

// GET JSON vers une API tierce. `errors` : code HTTP reçu → [code renvoyé, message].
export async function fetchJson(base, params, { service, headers = {}, errors = {} }) {
  const url = new URL(base);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, v);
  let res, data;
  try {
    res = await fetch(url, { headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(20000) });
    data = res.ok ? await res.json() : null;
  } catch (err) {
    throw httpError(502, `${service} ${err.name === "TimeoutError" ? "ne répond pas (délai dépassé)" : "est injoignable"}`);
  }
  if (!res.ok) throw httpError(...(errors[res.status] || [502, `${service} est indisponible (${res.status})`]));
  return data;
}
