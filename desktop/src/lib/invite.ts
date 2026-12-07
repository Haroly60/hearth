// «Приглашение» (owner 2026-12-07: «код» and «адрес» apart were unclear): one line to send to a friend, with the code
// and every address of this computer. Core tries them all and takes the one that answers (api/peers._answering).
export const makeInvite = (code: string, addresses: string[]) => `Приглашение в Hearth: ${code} ${addresses.join(" ")}`;

/** null: not an invitation (or only a part of it was copied) */
export function parseInvite(text: string): { code: string; url: string } | null {
  const words = text.split(/[\s,;]+/).filter(Boolean);
  const code = words.find((w) => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(w));
  const addresses = words.filter((w) => /^[a-z0-9.-]+:\d{2,5}$/i.test(w));
  return code && addresses.length ? { code: code.toUpperCase(), url: addresses.join(" ") } : null;
}

/** an address that works from another network: Tailscale's name or 100.64.0.0/10 */
export const fromAnywhere = (a: string) => /\.ts\.net(:|$)/.test(a) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a);
