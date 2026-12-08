import { env } from "cloudflare:test";
import { app as api } from "../src/api/app";
import { capturedMail } from "../src/services/mailer";

export const origin = "http://localhost:5173";

export const json = async (response: Response) => (await response.json()) as Record<string, any>;

export const sessionCookie = (response: Response) =>
  (response.headers.get("set-cookie") ?? "")
    .split(/,(?=\s*[\w.-]+=)/)
    .map((part) => part.split(";")[0]?.trim() ?? "")
    .find((part) => part.includes("session_token=")) ?? "";

/** A test client for one Worker env, holding one session cookie. */
export const client = (testEnv: Env) => {
  let cookie = "";
  const request = (
    path: string,
    init: { method?: string; body?: unknown; auth?: boolean; headers?: Record<string, string> } = {},
  ) =>
    api.request(
      path,
      {
        method: init.method ?? "GET",
        headers: {
          origin,
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
          ...(init.auth === false || !cookie ? {} : { cookie }),
          ...init.headers,
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      },
      testEnv,
    );
  return {
    request,
    setCookie: (value: string) => {
      cookie = value;
    },
    get cookie() {
      return cookie;
    },
  };
};

/** The most recent captured mail to an address, with the first link in its text. */
export const lastMailTo = (to: string) => {
  const mail = capturedMail.findLast((candidate) => candidate.to === to);
  if (!mail) throw new Error(`No mail to ${to}`);
  const link = mail.text.match(/https?:\/\/\S+/)?.[0];
  if (!link) throw new Error("Mail has no link");
  return { ...mail, link };
};

export const cloudEnv: Env = { ...env, DB: env.CLOUD_DB, IS_CLOUD_INSTANCE: "true" };
