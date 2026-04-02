import { z } from 'zod';

export const GoogleAuthRequestSchema = z.object({
  idToken: z.string().min(1),
});

export type GoogleAuthRequest = z.infer<typeof GoogleAuthRequestSchema>;

export const AuthUserSubscriptionSchema = z.object({
  id: z.string().uuid(),
  cancelAtPeriodEnd: z.boolean(),
  currentPeriodEnd: z.string(),
  cancelAt: z.string().nullable(),
  status: z.string(),
  trialStart: z.string().nullable(),
  trialEnd: z.string().nullable(),
});

export const AuthUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  name: z.string().nullable(),
  avatarUrl: z.string().url().nullable(),
  role: z.string(),
  activeSubscriptionCount: z.number().int().min(0),
  subscriptions: z.array(AuthUserSubscriptionSchema),
});

export type AuthUser = z.infer<typeof AuthUserSchema>;

export const AuthResponseSchema = z.object({
  token: z.string(),
  user: AuthUserSchema,
  isNewUser: z.boolean(),
  metaEventId: z.string().nullable().optional(),
});

export type AuthResponse = z.infer<typeof AuthResponseSchema>;

export const RegisterRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  name: z.string().min(1).max(100).optional(),
});

export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const ForgotPasswordRequestSchema = z.object({
  email: z.string().email(),
});

export type ForgotPasswordRequest = z.infer<typeof ForgotPasswordRequestSchema>;

export const ResetPasswordRequestSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(8).max(128),
});

export type ResetPasswordRequest = z.infer<typeof ResetPasswordRequestSchema>;
