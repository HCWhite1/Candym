// Configuration de la boîte mail (IMAP + SMTP), tests de connexion et relève manuelle.
import { Router } from "express";
import { publicMailConfig, saveMailConfig, clearMailConfig, testConnection, checkMail } from "../mail.js";
import { testSmtp } from "../smtp.js";
import { attempt } from "../http.js";

export const mailRouter = Router();

mailRouter.get("/config", (req, res) => res.json(publicMailConfig()));

mailRouter.put("/config", (req, res) => res.json(saveMailConfig(req.body ?? {})));

mailRouter.delete("/config", (req, res) => {
  clearMailConfig();
  res.status(204).end();
});

mailRouter.post("/test", attempt(testConnection, "Connexion IMAP impossible : "));
mailRouter.post("/test-smtp", attempt(testSmtp, "Connexion SMTP impossible : "));
mailRouter.post("/check", attempt(checkMail));
