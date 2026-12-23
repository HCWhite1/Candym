import { Router } from "express";
import { db } from "../db.js";
import { httpError } from "../http.js";

export const templatesRouter = Router();

const SELECT = "SELECT id, name, subject, body, kind FROM templates";
export const KINDS = ["candidature", "relance", "autre"];

const introuvable = () => httpError(404, "Modèle introuvable");

function readBody(req) {
  const { name, subject = "", body = "", kind = "autre" } = req.body ?? {};
  if (!String(name ?? "").trim()) throw httpError(400, "Le nom du modèle est obligatoire");
  if (!KINDS.includes(kind)) throw httpError(400, "Type de modèle invalide");
  return [String(name).trim(), String(subject), String(body), kind];
}

templatesRouter.get("/", (req, res) => {
  res.json(db.prepare(SELECT + " ORDER BY id").all());
});

templatesRouter.post("/", (req, res) => {
  const info = db.prepare("INSERT INTO templates (name, subject, body, kind) VALUES (?, ?, ?, ?)").run(...readBody(req));
  res.status(201).json(db.prepare(SELECT + " WHERE id = ?").get(Number(info.lastInsertRowid)));
});

templatesRouter.put("/:id", (req, res) => {
  const id = Number(req.params.id);
  const info = db.prepare("UPDATE templates SET name = ?, subject = ?, body = ?, kind = ? WHERE id = ?").run(...readBody(req), id);
  if (!info.changes) throw introuvable();
  res.json(db.prepare(SELECT + " WHERE id = ?").get(id));
});

templatesRouter.delete("/:id", (req, res) => {
  if (!db.prepare("DELETE FROM templates WHERE id = ?").run(Number(req.params.id)).changes) throw introuvable();
  res.status(204).end();
});
