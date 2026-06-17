import { createHmac, timingSafeEqual } from "node:crypto";
import logger from "@/logging";
import { AgentModel, ChatOpsChannelBindingModel } from "@/models";
import type {
  AddApprovalRequestFormOptions,
  ChatOpsApprovalDecision,
  ChatOpsEventHandler,
  ChatOpsProvider,
  ChatOpsProviderType,
  ChatReplyOptions,
  ChatThreadMessage,
  DiscoveredChannel,
  IncomingChatMessage,
  ThreadHistoryParams,
  UpdateApprovalRequestOptions,
  WhatsAppDbConfig,
} from "@/types";
import {
  autoProvisionUser,
  buildWelcomeMessage,
  isSsoConfigured,
} from "./auto-provision";
import { EventDedupMap, errorMessage } from "./utils";

const WHATSAPP_GRAPH_API_VERSION = "v20.0";
const WHATSAPP_GRAPH_BASE = `https://graph.facebook.com/${WHATSAPP_GRAPH_API_VERSION}`;

interface WhatsAppMessage {
  from: string;
  id: string;
  timestamp: string;
  text?: { body: string };
  type: string;
}

interface WhatsAppContact {
  profile: { name: string };
  wa_id: string;
}

interface WhatsAppWebhookPayload {
  object: string;
  entry: Array<{
    id: string;
    changes: Array<{
      value: {
        messaging_product: string;
        metadata: { display_phone_number: string; phone_number_id: string };
        contacts?: WhatsAppContact[];
        messages?: WhatsAppMessage[];
        statuses?: Array<{ id: string; status: string }>;
      };
      field: string;
    }>;
  }>;
}

/**
 * WhatsApp Cloud API provider.
 *
 * Uses Meta's WhatsApp Cloud API (free tier) for two-way messaging.
 *
 * Security:
 * - Webhook verification via hub.verify_token challenge-response
 * - Optional HMAC SHA256 payload signing via app secret (X-Hub-Signature-256)
 * - Dedup map prevents duplicate message processing
 *
 * Setup:
 * 1. Create a Meta App at developers.facebook.com
 * 2. Add the WhatsApp product and create a test phone number
 * 3. Configure webhook URL: POST /api/webhooks/chatops/whatsapp
 * 4. Subscribe to "messages" field
 * 5. Enter phoneNumberId, accessToken, and webhookVerifyToken in Archestra settings
 */
class WhatsAppProvider implements ChatOpsProvider {
  readonly providerId: ChatOpsProviderType = "whatsapp";
  readonly displayName = "WhatsApp";

  private config: WhatsAppDbConfig;
  private eventHandler: ChatOpsEventHandler | null = null;
  private dedup = new EventDedupMap();

  constructor(config: WhatsAppDbConfig) {
    this.config = config;
  }

  setEventHandler(handler: ChatOpsEventHandler): void {
    this.eventHandler = handler;
  }

  isConfigured(): boolean {
    return (
      this.config.enabled &&
      Boolean(this.config.phoneNumberId) &&
      Boolean(this.config.accessToken) &&
      Boolean(this.config.webhookVerifyToken)
    );
  }

  hasMissingScopes(): boolean {
    return false;
  }

  async notifyMissingScopes(_message: IncomingChatMessage): Promise<void> {}

  /**
   * Verify the webhook token for Meta's GET challenge during subscription setup.
   * Returns the hub.challenge value if token matches, throws otherwise.
   */
  verifyWebhookChallenge(
    mode: string,
    token: string,
    challenge: string,
  ): string {
    if (mode !== "subscribe" || token !== this.config.webhookVerifyToken) {
      throw new Error("WhatsApp webhook verification failed: invalid token");
    }
    return challenge;
  }

  /**
   * Optionally verify X-Hub-Signature-256 if appSecret is configured.
   */
  verifyPayloadSignature(rawBody: string, signature: string): boolean {
    if (!this.config.appSecret) {
      // Signature verification skipped (no app secret configured)
      return true;
    }
    const expected = `sha256=${createHmac("sha256", this.config.appSecret)
      .update(rawBody)
      .digest("hex")}`;
    try {
      return timingSafeEqual(
        Buffer.from(expected, "utf8"),
        Buffer.from(signature, "utf8"),
      );
    } catch {
      return false;
    }
  }

  async initialize(): Promise<void> {
    if (!this.isConfigured()) return;
    logger.info(
      `[WhatsApp] Provider initialized (phone_number_id: ${this.config.phoneNumberId})`,
    );
  }

  async cleanup(): Promise<void> {}

  getWorkspaceId(): string | null {
    return this.config.phoneNumberId ?? null;
  }

  getWorkspaceName(): string | null {
    return "WhatsApp";
  }

  /**
   * Parse an incoming WhatsApp Cloud API webhook POST payload.
   */
  async parseWebhookNotification(
    body: WhatsAppWebhookPayload,
    _headers: Record<string, string>,
  ): Promise<IncomingChatMessage | null> {
    if (body.object !== "whatsapp_business_account") return null;

    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        if (change.field !== "messages") continue;
        const value = change.value;
        if (!value.messages?.length) continue;

        for (const msg of value.messages) {
          if (msg.type !== "text" || !msg.text?.body) continue;

          if (this.dedup.mark(msg.id)) {
            logger.debug(`[WhatsApp] Duplicate message skipped: ${msg.id}`);
            continue;
          }

          const contact = value.contacts?.find((c) => c.wa_id === msg.from);
          const senderName = contact?.profile?.name ?? msg.from;

          return {
            messageId: msg.id,
            channelId: msg.from, // WA uses phone number as channel ID for DMs
            workspaceId: this.config.phoneNumberId,
            threadId: msg.from, // Conversation thread per user
            senderId: msg.from,
            senderName,
            text: msg.text.body,
            rawText: msg.text.body,
            timestamp: new Date(Number(msg.timestamp) * 1000).toISOString(),
            attachments: [],
          };
        }
      }
    }
    return null;
  }

  parseInteractivePayload(
    _payload: unknown,
  ): { userId: string; channelId: string; userName: string; agentId: string } | null {
    // WhatsApp interactive messages (buttons) are not yet implemented
    return null;
  }

  async sendReply(options: ChatReplyOptions): Promise<void> {
    const { channelId, text } = options;
    if (!text) return;

    // WhatsApp has a 4096-char limit per message; split if needed
    const chunks = splitMessage(text, 4096);
    for (const chunk of chunks) {
      await this.sendWhatsAppMessage(channelId, chunk);
    }
  }

  async sendDirectMessage(options: ChatReplyOptions): Promise<void> {
    return this.sendReply(options);
  }

  private async sendWhatsAppMessage(to: string, text: string): Promise<void> {
    const url = `${WHATSAPP_GRAPH_BASE}/${this.config.phoneNumberId}/messages`;
    const body = JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: text },
    });

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.config.accessToken}`,
      },
      body,
    });

    if (!response.ok) {
      const err = await response.text().catch(() => "unknown");
      throw new Error(
        `WhatsApp send failed (${response.status}): ${err}`,
      );
    }
  }

  async getUserEmail(userId: string): Promise<string | null> {
    // WhatsApp doesn't expose email — derive from channel binding if available
    const binding = await ChatOpsChannelBindingModel.findByChannel({
      provider: this.providerId,
      channelId: userId,
      workspaceId: this.config.phoneNumberId,
    }).catch(() => null);
    return binding?.userEmail ?? null;
  }

  async getUserName(_userId: string): Promise<string | null> {
    return null;
  }

  async getChannelName(channelId: string): Promise<string> {
    return channelId; // Phone number IS the channel name for WhatsApp
  }

  async discoverChannels(
    _context: unknown,
  ): Promise<DiscoveredChannel[]> {
    // WhatsApp doesn't support proactive channel listing
    return [];
  }

  async getThreadHistory(
    _params: ThreadHistoryParams,
  ): Promise<ChatThreadMessage[]> {
    // WhatsApp Cloud API doesn't provide message history retrieval
    return [];
  }

  async downloadFiles(_files: unknown[]): Promise<unknown[]> {
    return [];
  }

  async sendAgentSelectionCard(options: {
    channelId: string;
    agents: Array<{ id: string; name: string }>;
  }): Promise<void> {
    const agentList = options.agents
      .map((a, i) => `${i + 1}. ${a.name}`)
      .join("\n");
    await this.sendReply({
      channelId: options.channelId,
      threadId: options.channelId,
      text: `Please choose an agent:\n${agentList}\n\nReply with the agent name or number.`,
    });
  }

  async addApprovalRequestForm(
    options: AddApprovalRequestFormOptions,
  ): Promise<void> {
    const { channelId, threadId, approvalRequest } = options;
    await this.sendReply({
      channelId,
      threadId,
      text: `Approval required: ${approvalRequest.title}\n\nReply *approve* or *reject*.`,
    });
  }

  async updateApprovalRequest(
    _options: UpdateApprovalRequestOptions,
  ): Promise<void> {}

  async handleApprovalDecision(
    _decision: ChatOpsApprovalDecision,
  ): Promise<void> {}

  async autoProvisionAndOnboard(
    message: IncomingChatMessage,
  ): Promise<{ email: string; isNew: boolean } | null> {
    if (!isSsoConfigured()) return null;
    return autoProvisionUser({
      provider: this.providerId,
      senderId: message.senderId,
      senderName: message.senderName,
      senderEmail: message.senderEmail,
      sendWelcome: async (email) => {
        if (!this.eventHandler) return;
        const welcome = buildWelcomeMessage({ provider: this.providerId, email });
        await this.sendReply({ channelId: message.channelId, threadId: message.threadId, text: welcome });
      },
    });
  }
}

/** Split a long string into chunks of at most maxLen characters on word boundaries. */
function splitMessage(text: string, maxLen: number): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    const cut = remaining.lastIndexOf("\n", maxLen);
    const splitAt = cut > 0 ? cut : maxLen;
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).trimStart();
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

export default WhatsAppProvider;
