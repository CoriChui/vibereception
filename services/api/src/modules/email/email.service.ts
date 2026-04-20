import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailerSend, EmailParams, Sender, Recipient } from 'mailersend';
import type { AppConfig } from '../../config/configuration.js';

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly mailerSend: MailerSend | null;
  private readonly sender: Sender;

  constructor(private readonly configService: ConfigService<AppConfig, true>) {
    const apiKey = this.configService.get('mailersend.apiKey', { infer: true });
    const fromEmail = this.configService.get('mailersend.fromEmail', { infer: true });
    const fromName = this.configService.get('mailersend.fromName', { infer: true });
    this.sender = new Sender(fromEmail, fromName);
    this.mailerSend = apiKey ? new MailerSend({ apiKey }) : null;
  }

  /** Send a password reset email with a tokenized link. */
  async sendPasswordResetEmail(to: string, token: string): Promise<void> {
    const frontendUrl = this.configService.get('frontendUrl', { infer: true });
    const resetUrl = `${frontendUrl}/reset-password?token=${token}`;

    if (!this.mailerSend) {
      this.logger.warn(
        `MAILERSEND_API_KEY not configured — password reset email not sent. Reset URL: ${resetUrl}`,
      );
      return;
    }

    const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin: 0; padding: 0; background-color: #0c0e14; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color: #0c0e14; min-height: 100vh;">
    <tr>
      <td align="center" style="padding: 48px 16px;">
        <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width: 480px; width: 100%;">
          <tr>
            <td align="center" style="padding-bottom: 32px;">
              <img src="${frontendUrl}/logo.png" alt="VibeReception" width="40" height="40" style="display: block;" />
            </td>
          </tr>
          <tr>
            <td style="background-color: #121520; border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 40px 32px;">
              <h1 style="margin: 0 0 8px; font-size: 22px; font-weight: 700; color: #e8ecf4;">
                Reset your password
              </h1>
              <p style="margin: 0 0 28px; font-size: 15px; line-height: 1.6; color: #8491a5;">
                We received a request to reset the password for your VibeReception account. Click the button below to choose a new password.
              </p>
              <table role="presentation" cellpadding="0" cellspacing="0" style="margin: 0 0 28px;">
                <tr>
                  <td style="border-radius: 8px; background-color: #3B82F6;">
                    <a href="${resetUrl}" target="_blank" style="display: inline-block; padding: 12px 28px; font-size: 15px; font-weight: 600; color: #ffffff; text-decoration: none;">
                      Reset password
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin: 0 0 20px; font-size: 13px; line-height: 1.5; color: #5a6478;">
                This link expires in 1 hour. If you didn't request a password reset, you can safely ignore this email.
              </p>
              <div style="border-top: 1px solid rgba(255,255,255,0.06); padding-top: 20px;">
                <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #3e4555;">
                  If the button doesn't work, copy and paste this URL into your browser:
                </p>
                <p style="margin: 4px 0 0; font-size: 12px; line-height: 1.5; word-break: break-all;">
                  <a href="${resetUrl}" style="color: #3B82F6; text-decoration: none;">${resetUrl}</a>
                </p>
              </div>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding-top: 24px;">
              <p style="margin: 0; font-size: 12px; color: #3e4555;">
                &copy; ${new Date().getFullYear()} VibeReception
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

    try {
      const emailParams = new EmailParams()
        .setFrom(this.sender)
        .setTo([new Recipient(to)])
        .setSubject('Reset your VibeReception password')
        .setHtml(html);

      await this.mailerSend.email.send(emailParams);
    } catch (error) {
      this.logger.error('Failed to send password reset email', error);
    }
  }

  /** Send a handoff notification email when a conversation needs human attention. */
  async sendHandoffNotificationEmail(
    to: string,
    salonName: string,
    customerName: string | null,
    reason: string,
    conversationId: string,
  ): Promise<void> {
    const frontendUrl = this.configService.get('frontendUrl', { infer: true });
    const conversationUrl = `${frontendUrl}/dashboard/conversations/${conversationId}`;

    if (!this.mailerSend) {
      this.logger.warn(
        `MAILERSEND_API_KEY not configured — handoff notification email not sent. Conversation URL: ${conversationUrl}`,
      );
      return;
    }

    const customerLabel = customerName ? `@${customerName}` : 'A customer';

    const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin: 0; padding: 0; background-color: #0c0e14; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color: #0c0e14; min-height: 100vh;">
    <tr>
      <td align="center" style="padding: 48px 16px;">
        <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width: 480px; width: 100%;">
          <tr>
            <td align="center" style="padding-bottom: 32px;">
              <img src="${frontendUrl}/logo.png" alt="VibeReception" width="40" height="40" style="display: block;" />
            </td>
          </tr>
          <tr>
            <td style="background-color: #121520; border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 40px 32px;">
              <h1 style="margin: 0 0 8px; font-size: 22px; font-weight: 700; color: #e8ecf4;">
                Conversation Needs Attention
              </h1>
              <p style="margin: 0 0 28px; font-size: 15px; line-height: 1.6; color: #8491a5;">
                ${customerLabel} at <strong style="color: #c4cad6;">${salonName}</strong> needs human assistance.
              </p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin: 0 0 28px; background-color: #0c0e14; border: 1px solid rgba(255,255,255,0.06); border-radius: 8px; padding: 16px;">
                <tr>
                  <td>
                    <p style="margin: 0 0 4px; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; color: #5a6478;">Reason</p>
                    <p style="margin: 0; font-size: 14px; line-height: 1.5; color: #c4cad6;">${reason}</p>
                  </td>
                </tr>
              </table>
              <table role="presentation" cellpadding="0" cellspacing="0" style="margin: 0 0 28px;">
                <tr>
                  <td style="border-radius: 8px; background-color: #3B82F6;">
                    <a href="${conversationUrl}" target="_blank" style="display: inline-block; padding: 12px 28px; font-size: 15px; font-weight: 600; color: #ffffff; text-decoration: none;">
                      View Conversation
                    </a>
                  </td>
                </tr>
              </table>
              <div style="border-top: 1px solid rgba(255,255,255,0.06); padding-top: 20px;">
                <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #3e4555;">
                  If the button doesn't work, copy and paste this URL into your browser:
                </p>
                <p style="margin: 4px 0 0; font-size: 12px; line-height: 1.5; word-break: break-all;">
                  <a href="${conversationUrl}" style="color: #3B82F6; text-decoration: none;">${conversationUrl}</a>
                </p>
              </div>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding-top: 24px;">
              <p style="margin: 0; font-size: 12px; color: #3e4555;">
                &copy; ${new Date().getFullYear()} VibeReception
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

    try {
      const emailParams = new EmailParams()
        .setFrom(this.sender)
        .setTo([new Recipient(to)])
        .setSubject(`Conversation needs attention — ${salonName}`)
        .setHtml(html);

      await this.mailerSend.email.send(emailParams);
    } catch (error) {
      this.logger.error('Failed to send handoff notification email', error);
    }
  }
}
