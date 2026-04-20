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
    recentMessages?: Array<{ role: 'USER' | 'ASSISTANT'; content: string }>,
  ): Promise<void> {
    const frontendUrl = this.configService.get('frontendUrl', { infer: true });
    const conversationUrl = `${frontendUrl}/dashboard/conversations/${conversationId}`;

    if (!this.mailerSend) {
      this.logger.warn(
        `MAILERSEND_API_KEY not configured — handoff notification email not sent. Conversation URL: ${conversationUrl}`,
      );
      return;
    }

    const customerLabel = customerName
      ? `<a href="https://ig.me/m/${customerName}" style="color: #f2d0a4; text-decoration: none;">@${customerName}</a>`
      : 'A customer';

    // Build conversation snippet HTML
    const snippetHtml = (recentMessages ?? [])
      .map((m) => {
        const label = m.role === 'USER' ? (customerName ? `@${customerName}` : 'Customer') : 'AI';
        const isUser = m.role === 'USER';
        const truncated = m.content.length > 200 ? m.content.slice(0, 200) + '...' : m.content;
        const escaped = truncated
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        return `<tr><td style="padding: 0 0 16px;">
          <p style="margin: 0 0 2px; font-size: 10px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.2em; color: ${isUser ? '#f2d0a4' : '#5a6478'};">${label}</p>
          <p style="margin: 0; font-size: 13px; line-height: 1.6; color: ${isUser ? '#c4cad6' : '#6b7280'}; font-style: ${isUser ? 'normal' : 'italic'};">${escaped}</p>
        </td></tr>`;
      })
      .join('');

    const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,300;1,9..144,300&display=swap" rel="stylesheet">
</head>
<body style="margin: 0; padding: 0; background-color: #09090b; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #a1a1aa;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color: #09090b;">
    <tr>
      <td align="center" style="padding: 60px 16px;">
        <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width: 480px; width: 100%;">

          <!-- Brand -->
          <tr>
            <td style="padding-bottom: 40px;">
              <p style="margin: 0; font-size: 10px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.2em; color: #52525b;">VibeReception</p>
            </td>
          </tr>

          <!-- Title -->
          <tr>
            <td style="padding-bottom: 12px;">
              <h1 style="margin: 0; font-family: 'Fraunces', Georgia, serif; font-size: 28px; font-weight: 300; font-style: italic; color: #fafafa; line-height: 1.1;">Needs your attention</h1>
            </td>
          </tr>

          <!-- Champagne hairline -->
          <tr>
            <td style="padding-bottom: 28px;">
              <div style="width: 48px; height: 1px; background-color: #f2d0a4;"></div>
            </td>
          </tr>

          <!-- Subtitle -->
          <tr>
            <td style="padding-bottom: 32px;">
              <p style="margin: 0; font-size: 14px; line-height: 1.7; color: #a1a1aa;">
                ${customerLabel} at <span style="color: #fafafa;">${salonName}</span> needs human assistance.
              </p>
            </td>
          </tr>

          <!-- Reason -->
          <tr>
            <td style="padding-bottom: 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top: 1px solid #27272a; border-bottom: 1px solid #27272a;">
                <tr>
                  <td style="padding: 20px 0;">
                    <p style="margin: 0 0 6px; font-size: 10px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.2em; color: #52525b;">Reason</p>
                    <p style="margin: 0; font-size: 14px; line-height: 1.6; color: #e4e4e7;">${reason}</p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          ${
            snippetHtml
              ? `<!-- Conversation -->
          <tr>
            <td style="padding-bottom: 28px;">
              <p style="margin: 0 0 16px; font-size: 10px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.2em; color: #52525b;">Conversation</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                ${snippetHtml}
              </table>
            </td>
          </tr>`
              : ''
          }

          <!-- CTA -->
          <tr>
            <td style="padding-bottom: 40px;">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="background-color: #f2d0a4;">
                    <a href="${conversationUrl}" target="_blank" style="display: inline-block; padding: 12px 32px; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.15em; color: #09090b; text-decoration: none;">
                      View conversation
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Hairline -->
          <tr>
            <td style="padding-bottom: 20px;">
              <div style="height: 1px; background-color: #27272a;"></div>
            </td>
          </tr>

          <!-- Fallback URL -->
          <tr>
            <td style="padding-bottom: 40px;">
              <p style="margin: 0 0 4px; font-size: 11px; color: #3f3f46;">If the button doesn't work:</p>
              <p style="margin: 0; font-size: 11px; word-break: break-all;">
                <a href="${conversationUrl}" style="color: #71717a; text-decoration: none;">${conversationUrl}</a>
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td>
              <p style="margin: 0; font-size: 10px; text-transform: uppercase; letter-spacing: 0.15em; color: #3f3f46;">&copy; ${new Date().getFullYear()} VibeReception</p>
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

  /** Send a booking confirmation email to the salon owner when AI creates a booking. */
  async sendBookingNotificationEmail(
    to: string,
    salonName: string,
    timezone: string,
    serviceName: string,
    startTime: Date,
    durationMinutes: number,
    customerName: string | null,
    staffMemberName: string | null,
  ): Promise<void> {
    const frontendUrl = this.configService.get('frontendUrl', { infer: true });
    const bookingsUrl = `${frontendUrl}/dashboard/bookings`;

    if (!this.mailerSend) {
      this.logger.warn('MAILERSEND_API_KEY not configured — booking notification not sent');
      return;
    }

    const date = startTime.toLocaleDateString('en-US', {
      timeZone: timezone,
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });
    const time = startTime.toLocaleTimeString('en-US', {
      timeZone: timezone,
      hour: 'numeric',
      minute: '2-digit',
    });
    const customerLabel = customerName ?? 'Walk-in';
    const staffLine = staffMemberName ? `with ${staffMemberName}` : '';

    const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,300;1,9..144,300&display=swap" rel="stylesheet">
</head>
<body style="margin: 0; padding: 0; background-color: #09090b; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #a1a1aa;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color: #09090b;">
    <tr>
      <td align="center" style="padding: 60px 16px;">
        <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width: 480px; width: 100%;">

          <tr>
            <td style="padding-bottom: 40px;">
              <p style="margin: 0; font-size: 10px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.2em; color: #52525b;">VibeReception</p>
            </td>
          </tr>

          <tr>
            <td style="padding-bottom: 12px;">
              <h1 style="margin: 0; font-family: 'Fraunces', Georgia, serif; font-size: 28px; font-weight: 300; font-style: italic; color: #fafafa; line-height: 1.1;">New booking</h1>
            </td>
          </tr>

          <tr>
            <td style="padding-bottom: 28px;">
              <div style="width: 48px; height: 1px; background-color: #f2d0a4;"></div>
            </td>
          </tr>

          <tr>
            <td style="padding-bottom: 32px;">
              <p style="margin: 0; font-size: 14px; line-height: 1.7; color: #a1a1aa;">
                AI booked an appointment at <span style="color: #fafafa;">${salonName}</span>.
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding-bottom: 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top: 1px solid #27272a; border-bottom: 1px solid #27272a;">
                <tr>
                  <td style="padding: 20px 0;">
                    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                      <tr>
                        <td style="padding: 0 0 12px;">
                          <p style="margin: 0 0 2px; font-size: 10px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.2em; color: #52525b;">Service</p>
                          <p style="margin: 0; font-size: 14px; color: #e4e4e7;">${serviceName} ${staffLine}</p>
                        </td>
                      </tr>
                      <tr>
                        <td style="padding: 0 0 12px;">
                          <p style="margin: 0 0 2px; font-size: 10px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.2em; color: #52525b;">When</p>
                          <p style="margin: 0; font-size: 14px; color: #e4e4e7;">${date} at ${time} (${durationMinutes} min)</p>
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <p style="margin: 0 0 2px; font-size: 10px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.2em; color: #52525b;">Customer</p>
                          <p style="margin: 0; font-size: 14px; color: #e4e4e7;">${customerLabel}</p>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding-bottom: 40px;">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="background-color: #f2d0a4;">
                    <a href="${bookingsUrl}" target="_blank" style="display: inline-block; padding: 12px 32px; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.15em; color: #09090b; text-decoration: none;">
                      View bookings
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td>
              <p style="margin: 0; font-size: 10px; text-transform: uppercase; letter-spacing: 0.15em; color: #3f3f46;">&copy; ${new Date().getFullYear()} VibeReception</p>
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
        .setSubject(
          `New booking — ${serviceName} ${staffLine ? staffLine + ' ' : ''}(${customerLabel})`,
        )
        .setHtml(html);

      await this.mailerSend.email.send(emailParams);
    } catch (error) {
      this.logger.error('Failed to send booking notification email', error);
    }
  }
}
