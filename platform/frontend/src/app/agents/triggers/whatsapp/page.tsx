"use client";

import { Cable, Globe } from "lucide-react";
import { useState } from "react";
import Divider from "@/components/divider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useChatOpsStatus } from "@/lib/chatops/chatops.query";
import { useUpdateWhatsAppChatOpsConfig } from "@/lib/chatops/chatops-config.query";
import { usePublicBaseUrl } from "@/lib/config/config.query";
import { cn } from "@/lib/utils";
import { ChannelsSection } from "../_components/channels-section";
import { CollapsibleSetupSection } from "../_components/collapsible-setup-section";
import { CredentialField } from "../_components/credential-field";
import { LlmKeySetupStep } from "../_components/llm-key-setup-step";
import { SetupStep } from "../_components/setup-step";
import { useTriggerStatuses } from "../_components/use-trigger-statuses";

const WHATSAPP_DOCS_URL = "https://developers.facebook.com/docs/whatsapp/cloud-api/get-started";

export default function WhatsAppTriggerPage() {
  const { data: status } = useChatOpsStatus();
  const { mutateAsync: updateConfig, isPending } = useUpdateWhatsAppChatOpsConfig();
  const { data: publicBaseUrl } = usePublicBaseUrl();
  const { whatsapp: isActive } = useTriggerStatuses();

  const provider = status?.providers?.find((p) => p.id === "whatsapp");
  const credentials = provider?.credentials;

  const [enabled, setEnabled] = useState(credentials ? true : false);
  const [phoneNumberId, setPhoneNumberId] = useState(credentials?.phoneNumberId ?? "");
  const [accessToken, setAccessToken] = useState(credentials?.accessToken ?? "");
  const [verifyToken, setVerifyToken] = useState(credentials?.webhookVerifyToken ?? "");
  const [appSecret, setAppSecret] = useState(credentials?.appSecret ?? "");
  const [saved, setSaved] = useState(false);

  const webhookUrl = publicBaseUrl
    ? `${publicBaseUrl}/api/webhooks/chatops/whatsapp`
    : "/api/webhooks/chatops/whatsapp";

  async function handleSave() {
    await updateConfig({
      enabled,
      phoneNumberId,
      accessToken,
      webhookVerifyToken: verifyToken,
      appSecret: appSecret || undefined,
    });
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6 py-6">
      <div className="flex items-center gap-3">
        <img src="/icons/whatsapp.png" alt="WhatsApp" className="h-8 w-8" />
        <div>
          <h1 className="text-xl font-semibold">WhatsApp</h1>
          <p className="text-sm text-muted-foreground">
            Let users message your agents via WhatsApp.
          </p>
        </div>
        <span
          className={cn(
            "ml-auto rounded-full px-2.5 py-0.5 text-xs font-medium",
            isActive
              ? "bg-green-500/10 text-green-600 dark:text-green-400"
              : "bg-muted text-muted-foreground",
          )}
        >
          {isActive ? "Active" : "Not configured"}
        </span>
      </div>

      <Divider />

      <LlmKeySetupStep />

      <CollapsibleSetupSection title="WhatsApp Setup" defaultOpen>
        <SetupStep
          number={1}
          title="Create a Meta App"
          description={
            <>
              Go to{" "}
              <a
                href="https://developers.facebook.com"
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                developers.facebook.com
              </a>{" "}
              and create an app with the <strong>WhatsApp</strong> product.
              Add a test phone number to get your <strong>Phone Number ID</strong>{" "}
              and a temporary or permanent <strong>Access Token</strong>.
            </>
          }
        />

        <SetupStep
          number={2}
          title="Configure the webhook"
          description={
            <>
              In your Meta App → WhatsApp → Configuration, set the{" "}
              <strong>Webhook URL</strong> to the value below and enter any{" "}
              <strong>Verify Token</strong> you choose (same value in this form).
              Subscribe to the <strong>messages</strong> field.
            </>
          }
        >
          <CredentialField
            label="Webhook URL (copy to Meta)"
            value={webhookUrl}
            readOnly
            icon={<Globe className="h-4 w-4" />}
          />
        </SetupStep>

        <SetupStep
          number={3}
          title="Enter your credentials"
          description="Save the credentials from your Meta App dashboard."
        >
          <div className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label htmlFor="phoneNumberId">Phone Number ID</Label>
              <Input
                id="phoneNumberId"
                placeholder="1234567890"
                value={phoneNumberId}
                onChange={(e) => setPhoneNumberId(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="accessToken">Access Token</Label>
              <Input
                id="accessToken"
                type="password"
                placeholder="EAAxxxx..."
                value={accessToken}
                onChange={(e) => setAccessToken(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="verifyToken">Webhook Verify Token</Label>
              <Input
                id="verifyToken"
                placeholder="my-secret-verify-token"
                value={verifyToken}
                onChange={(e) => setVerifyToken(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Any string you chose when configuring the Meta webhook.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="appSecret">App Secret (optional)</Label>
              <Input
                id="appSecret"
                type="password"
                placeholder="Leave blank to skip signature verification"
                value={appSecret}
                onChange={(e) => setAppSecret(e.target.value)}
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <Switch
                id="enabled"
                checked={enabled}
                onCheckedChange={setEnabled}
              />
              <Label htmlFor="enabled">Enable WhatsApp integration</Label>
            </div>

            <Button
              onClick={handleSave}
              disabled={isPending || !phoneNumberId || !accessToken || !verifyToken}
              className="w-full"
            >
              {isPending ? "Saving…" : saved ? "Saved!" : "Save configuration"}
            </Button>

            <a
              href={WHATSAPP_DOCS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <Cable className="h-3 w-3" />
              WhatsApp Cloud API documentation
            </a>
          </div>
        </SetupStep>
      </CollapsibleSetupSection>

      {isActive && (
        <>
          <Divider />
          <ChannelsSection provider="whatsapp" />
        </>
      )}
    </div>
  );
}
