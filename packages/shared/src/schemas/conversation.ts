import { z } from 'zod';

export const ConversationChannel = {
  INSTAGRAM: 'INSTAGRAM',
} as const;

export type ConversationChannel = (typeof ConversationChannel)[keyof typeof ConversationChannel];

export const ConversationStatus = {
  ACTIVE: 'ACTIVE',
  HANDOFF: 'HANDOFF',
  CLOSED: 'CLOSED',
} as const;

export type ConversationStatus = (typeof ConversationStatus)[keyof typeof ConversationStatus];

export const ConversationAssignedTo = {
  AI: 'AI',
  HUMAN: 'HUMAN',
} as const;

export type ConversationAssignedTo =
  (typeof ConversationAssignedTo)[keyof typeof ConversationAssignedTo];

export const MessageRole = {
  USER: 'USER',
  ASSISTANT: 'ASSISTANT',
  SYSTEM: 'SYSTEM',
} as const;

export type MessageRole = (typeof MessageRole)[keyof typeof MessageRole];

export const MessageSchema = z.object({
  id: z.string().uuid(),
  conversationId: z.string().uuid(),
  content: z.string(),
  role: z.enum(['USER', 'ASSISTANT', 'SYSTEM']),
  externalMessageId: z.string().nullable(),
  metadata: z.unknown().nullable(),
  createdAt: z.string(),
  needsReview: z.boolean().optional(),
  reviewReason: z.string().nullable().optional(),
  reviewResolvedAt: z.string().nullable().optional(),
  reviewResolvedById: z.string().nullable().optional(),
});

export type Message = z.infer<typeof MessageSchema>;

export const ConversationSchema = z.object({
  id: z.string().uuid(),
  salonId: z.string().uuid(),
  externalUserId: z.string(),
  externalUserName: z.string().nullable(),
  channel: z.enum(['INSTAGRAM']),
  status: z.enum(['ACTIVE', 'HANDOFF', 'CLOSED']),
  assignedTo: z.enum(['AI', 'HUMAN']),
  // Playground-created conversations carry isSandbox=true. They appear in
  // the regular conversations list alongside real threads but render with
  // a SANDBOX badge so salon owners can tell them apart.
  isSandbox: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string(),
  messages: z.array(MessageSchema).optional(),
});

export type Conversation = z.infer<typeof ConversationSchema>;

export const HandoffRequestSchema = z.object({
  reason: z.string().min(1),
});

export type HandoffRequest = z.infer<typeof HandoffRequestSchema>;

export const ManualReplyRequestSchema = z.object({
  content: z.string().min(1),
});

export type ManualReplyRequest = z.infer<typeof ManualReplyRequestSchema>;

export const ResolveHandoffRequestSchema = z.object({
  action: z.enum(['return_to_ai', 'close']),
});

export type ResolveHandoffRequest = z.infer<typeof ResolveHandoffRequestSchema>;
