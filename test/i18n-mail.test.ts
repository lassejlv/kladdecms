import { describe, expect, it } from "vitest";
import { client, cloudEnv, json, lastMailTo, sessionCookie } from "./helpers";

const ines = client(cloudEnv);
const password = "correct-horse-battery";
const ip = { "cf-connecting-ip": "203.0.113.27" };

describe("localised mail and the language preference", () => {
  it("sends the verification mail in the language the sign-up came in", async () => {
    const signUp = await ines.request("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: "ines@example.com", password, name: "Ines" },
      headers: { ...ip, "accept-language": "da-DK,da;q=0.9,en;q=0.5" },
    });
    expect(signUp.status).toBe(200);
    const mail = lastMailTo("ines@example.com");
    expect(mail.subject).toBe("Bekræft din e-mail til kladde");
    expect(mail.html).toContain("Bekræft e-mail");
    expect(mail.html).toMatch(/<img src="https?:\/\/[^"/]+\/email-mark\.png" width="32" height="32" alt="kladde"/);

    const { pathname, search } = new URL(mail.link);
    ines.setCookie(sessionCookie(await ines.request(`${pathname}${search}`, { auth: false })));
    expect(ines.cookie).toMatch(/session_token=/);
  });

  it("saves a supported language and rejects anything else", async () => {
    const saved = await ines.request("/api/auth/update-user", {
      method: "POST",
      body: { language: "de" },
      headers: ip,
    });
    expect(saved.status).toBe(200);
    const session = await json(await ines.request("/api/auth/get-session", { headers: ip }));
    expect(session.user.language).toBe("de");

    const rejected = await ines.request("/api/auth/update-user", {
      method: "POST",
      body: { language: "tlh" },
      headers: ip,
    });
    expect(rejected.status).toBe(400);
  });

  it("sends later mail in the saved language, whatever the browser says", async () => {
    const reset = await ines.request("/api/auth/request-password-reset", {
      method: "POST",
      body: { email: "ines@example.com", redirectTo: "/reset-password" },
      headers: { ...ip, "accept-language": "fr-FR" },
    });
    expect(reset.status).toBe(200);
    expect(lastMailTo("ines@example.com").subject).toBe("Setze dein kladde-Passwort zurück");
  });

  it("goes back to automatic when the language is cleared", async () => {
    const cleared = await ines.request("/api/auth/update-user", {
      method: "POST",
      body: { language: null },
      headers: ip,
    });
    expect(cleared.status).toBe(200);
    await ines.request("/api/auth/request-password-reset", {
      method: "POST",
      body: { email: "ines@example.com", redirectTo: "/reset-password" },
      headers: { ...ip, "accept-language": "es-ES" },
    });
    expect(lastMailTo("ines@example.com").subject).toBe("Restablece tu contraseña de kladde");
  });
});
