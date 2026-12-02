import type { AcpTransformer } from "@getpaseo/plugin/server/acp";

function failureMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const detail = (error as Error & { data?: unknown }).data;
  return typeof detail === "string" && detail.length > 0 && !error.message.includes(detail)
    ? `${error.message}: ${detail}`
    : error.message;
}

// Grok reports rejected model or reasoning selections in the ACP error data field, which the
// generic adapter otherwise drops, leaving only "Invalid params".
export function createConfigErrorTransformer(): AcpTransformer {
  return {
    async configure(change, context) {
      if (change.target !== "model" && change.target !== "thinking") return "pass";
      try {
        await context.apply(change);
        return "handled";
      } catch (error) {
        throw new Error(failureMessage(error));
      }
    },
  };
}
