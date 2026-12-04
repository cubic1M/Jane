// Plaid Link for a new bank, as /connect's button opens it (src/app/connect/link-button.tsx, which
// also repairs and replaces links and then leaves for /scanning; this page stays put).

const LINK_SCRIPT = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";

type PlaidLink = {
  create(config: {
    token: string;
    onSuccess: (publicToken: string, metadata: { institution?: { name?: string } | null }) => void;
    onExit: (error: unknown) => void;
  }): { open(): void };
};

export function loadPlaid(): Promise<PlaidLink> {
  const existing = (window as unknown as { Plaid?: PlaidLink }).Plaid;
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = LINK_SCRIPT;
    script.onload = () => resolve((window as unknown as { Plaid: PlaidLink }).Plaid);
    script.onerror = () => {
      script.remove();
      reject(new Error("Plaid Link didn't load"));
    };
    document.head.appendChild(script);
  });
}

export async function post(url: string, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    ok: response.ok,
    status: response.status,
    body: (await response.json().catch(() => ({}))) as Partial<Record<string, string>>,
  };
}

// What the server holds for this person, or null if it won't say.
export async function savedState() {
  const response = await fetch("/api/join/consent", { cache: "no-store" });
  if (!response.ok) return null;
  return (await response.json()) as { phone: string | null; finished: boolean };
}
