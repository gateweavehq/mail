import { env } from "cloudflare:workers";
import { createDb } from "../db";
import { limitRecipients } from "../rate-limit";
import { createMailer } from "./mailer";
import { noted } from "./noted";

/** Undefined when email is not configured. */
export const mailer = limitRecipients(
	noted(createMailer(env.EMAIL, env.EMAIL_FROM || undefined), () =>
		env.DB ? createDb(env.DB) : null,
	),
);
