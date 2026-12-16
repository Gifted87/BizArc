import nodemailer from "nodemailer";

interface TransactionalEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Sends transactional mail through Resend's HTTPS API or a configured SMTP server. */
export class EmailService {
  private static smtpSelected(): boolean {
    const provider = process.env.EMAIL_PROVIDER?.trim().toLowerCase();
    return provider === "smtp" || (!provider && Boolean(process.env.SMTP_HOST?.trim()));
  }

  public static isConfigured(): boolean {
    const common = Boolean(process.env.EMAIL_FROM?.trim() && process.env.APP_BASE_URL?.trim());
    return common && (this.smtpSelected()
      ? Boolean(process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim())
      : Boolean(process.env.RESEND_API_KEY?.trim()));
  }

  public static getAppBaseUrl(): string {
    const value = process.env.APP_BASE_URL?.trim();
    if (!value) throw new Error("EMAIL_DELIVERY_NOT_CONFIGURED: APP_BASE_URL is required.");
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error("EMAIL_DELIVERY_NOT_CONFIGURED: APP_BASE_URL must be a valid HTTP(S) URL.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("EMAIL_DELIVERY_NOT_CONFIGURED: APP_BASE_URL must use HTTP or HTTPS.");
    }
    return url.origin;
  }

  public static async send(message: TransactionalEmail): Promise<void> {
    const from = process.env.EMAIL_FROM?.trim();
    if (!from) {
      throw new Error(
        "EMAIL_DELIVERY_NOT_CONFIGURED: Set EMAIL_FROM before enabling account email flows."
      );
    }

    if (this.smtpSelected()) {
      const host = process.env.SMTP_HOST?.trim();
      const user = process.env.SMTP_USER?.trim();
      const pass = process.env.SMTP_PASS?.trim();
      if (!host || !user || !pass) {
        throw new Error(
          "EMAIL_DELIVERY_NOT_CONFIGURED: Set SMTP_HOST, SMTP_USER, SMTP_PASS, EMAIL_FROM, and APP_BASE_URL."
        );
      }
      const port = Number(process.env.SMTP_PORT || 465);
      const secure = process.env.SMTP_SECURE
        ? process.env.SMTP_SECURE.trim().toLowerCase() === "true"
        : port === 465;
      const transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: { user, pass },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
      await transporter.sendMail({
        from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
      return;
    }

    const apiKey = process.env.RESEND_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        "EMAIL_DELIVERY_NOT_CONFIGURED: Set RESEND_API_KEY or configure SMTP_HOST, SMTP_USER, and SMTP_PASS."
      );
    }

    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
      redirect: "error",
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      throw new Error(`EMAIL_DELIVERY_FAILED: Resend returned HTTP ${response.status}: ${detail}`);
    }
  }

  public static async sendVerification(email: string, rawToken: string): Promise<void> {
    const url = new URL("/verify-email", this.getAppBaseUrl());
    url.searchParams.set("token", rawToken);
    const link = url.toString();
    await this.send({
      to: email,
      subject: "Verify your BizArc account",
      text: `Verify your email address to activate your BizArc account: ${link}\n\nThis link expires in 24 hours and can only be used once.`,
      html: `<p>Verify your email address to activate your BizArc account.</p><p><a href="${link}">Verify email</a></p><p>This link expires in 24 hours and can only be used once.</p>`,
    });
  }

  public static async sendPasswordReset(email: string, rawToken: string): Promise<void> {
    const url = new URL("/reset-password", this.getAppBaseUrl());
    url.searchParams.set("token", rawToken);
    const link = url.toString();
    await this.send({
      to: email,
      subject: "Reset your BizArc password",
      text: `Reset your BizArc password: ${link}\n\nThis link expires in 1 hour and can only be used once. If you did not request it, you can ignore this message.`,
      html: `<p>A password reset was requested for your BizArc account.</p><p><a href="${link}">Reset password</a></p><p>This link expires in 1 hour and can only be used once. If you did not request it, you can ignore this message.</p>`,
    });
  }
}
