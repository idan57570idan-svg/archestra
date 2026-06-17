import { describe, expect, it, vi } from "vitest";
import WhatsAppProvider from "./whatsapp-provider";
import type { WhatsAppDbConfig } from "@/types";

const baseConfig: WhatsAppDbConfig = {
  enabled: true,
  phoneNumberId: "123456789",
  accessToken: "test-access-token",
  webhookVerifyToken: "my-verify-token",
};

function makeProvider(overrides: Partial<WhatsAppDbConfig> = {}) {
  return new WhatsAppProvider({ ...baseConfig, ...overrides });
}

describe("WhatsAppProvider", () => {
  describe("isConfigured", () => {
    it("returns true when all required fields are present", () => {
      expect(makeProvider().isConfigured()).toBe(true);
    });

    it("returns false when disabled", () => {
      expect(makeProvider({ enabled: false }).isConfigured()).toBe(false);
    });

    it("returns false when phoneNumberId is missing", () => {
      expect(makeProvider({ phoneNumberId: "" }).isConfigured()).toBe(false);
    });

    it("returns false when accessToken is missing", () => {
      expect(makeProvider({ accessToken: "" }).isConfigured()).toBe(false);
    });

    it("returns false when webhookVerifyToken is missing", () => {
      expect(makeProvider({ webhookVerifyToken: "" }).isConfigured()).toBe(false);
    });
  });

  describe("verifyWebhookChallenge", () => {
    it("returns the challenge when mode is subscribe and token matches", () => {
      const provider = makeProvider();
      expect(
        provider.verifyWebhookChallenge("subscribe", "my-verify-token", "abc123"),
      ).toBe("abc123");
    });

    it("throws when mode is not subscribe", () => {
      const provider = makeProvider();
      expect(() =>
        provider.verifyWebhookChallenge("unsubscribe", "my-verify-token", "abc123"),
      ).toThrow();
    });

    it("throws when token does not match", () => {
      const provider = makeProvider();
      expect(() =>
        provider.verifyWebhookChallenge("subscribe", "wrong-token", "abc123"),
      ).toThrow();
    });
  });

  describe("verifyPayloadSignature", () => {
    it("returns true when no appSecret is configured (skip verification)", () => {
      const provider = makeProvider();
      expect(provider.verifyPayloadSignature('{"test":1}', "sha256=anything")).toBe(true);
    });

    it("returns true for valid HMAC signature", () => {
      const { createHmac } = require("node:crypto");
      const secret = "test-app-secret";
      const body = '{"hello":"world"}';
      const sig = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
      const provider = makeProvider({ appSecret: secret });
      expect(provider.verifyPayloadSignature(body, sig)).toBe(true);
    });

    it("returns false for invalid HMAC signature", () => {
      const provider = makeProvider({ appSecret: "test-app-secret" });
      expect(provider.verifyPayloadSignature('{"hello":"world"}', "sha256=bad")).toBe(false);
    });
  });

  describe("parseWebhookNotification", () => {
    const incomingPayload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "WABAID",
          changes: [
            {
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  display_phone_number: "+15555550100",
                  phone_number_id: "123456789",
                },
                contacts: [
                  { profile: { name: "Alice" }, wa_id: "15551234567" },
                ],
                messages: [
                  {
                    from: "15551234567",
                    id: "wamid.abc123",
                    timestamp: "1717000000",
                    text: { body: "Hello agent!" },
                    type: "text",
                  },
                ],
              },
              field: "messages",
            },
          ],
        },
      ],
    };

    it("parses a text message correctly", async () => {
      const provider = makeProvider();
      const msg = await provider.parseWebhookNotification(incomingPayload as any, {});
      expect(msg).not.toBeNull();
      expect(msg?.text).toBe("Hello agent!");
      expect(msg?.senderName).toBe("Alice");
      expect(msg?.senderId).toBe("15551234567");
      expect(msg?.channelId).toBe("15551234567");
      expect(msg?.messageId).toBe("wamid.abc123");
    });

    it("returns null for non-whatsapp_business_account objects", async () => {
      const provider = makeProvider();
      const msg = await provider.parseWebhookNotification(
        { ...incomingPayload, object: "page" } as any,
        {},
      );
      expect(msg).toBeNull();
    });

    it("returns null for status update payloads (no messages array)", async () => {
      const provider = makeProvider();
      const statusPayload = {
        object: "whatsapp_business_account",
        entry: [
          {
            id: "WABAID",
            changes: [
              {
                value: {
                  messaging_product: "whatsapp",
                  metadata: { display_phone_number: "+1", phone_number_id: "123" },
                  statuses: [{ id: "msg1", status: "delivered" }],
                },
                field: "messages",
              },
            ],
          },
        ],
      };
      const msg = await provider.parseWebhookNotification(statusPayload as any, {});
      expect(msg).toBeNull();
    });

    it("deduplicates messages with the same id", async () => {
      const provider = makeProvider();
      const first = await provider.parseWebhookNotification(incomingPayload as any, {});
      expect(first).not.toBeNull();
      const second = await provider.parseWebhookNotification(incomingPayload as any, {});
      expect(second).toBeNull();
    });
  });

  describe("getWorkspaceId", () => {
    it("returns the phoneNumberId as workspace", () => {
      expect(makeProvider().getWorkspaceId()).toBe("123456789");
    });
  });

  describe("providerId", () => {
    it("is whatsapp", () => {
      expect(makeProvider().providerId).toBe("whatsapp");
    });
  });
});
