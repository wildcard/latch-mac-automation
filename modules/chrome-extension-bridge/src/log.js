// Logger that redacts registered secrets from every message. Cookie values and the extension token must never be logged.
export function makeLogger(out = console.log) {
  const secrets = new Set();
  const redact = (text) => {
    let s = String(text);
    for (const secret of secrets) if (secret && s.includes(secret)) s = s.split(secret).join("[redacted]");
    return s;
  };
  const log = (...args) => {
    try {
      out(new Date().toISOString(), ...args.map((a) => redact(typeof a === "string" ? a : JSON.stringify(a))));
    } catch {}
  };
  log.addSecret = (value) => { if (typeof value === "string" && value.length >= 8) secrets.add(value); };
  log.redact = redact;
  return log;
}

// Host and path only: query strings and fragments can carry codes or tokens.
export function safeUrl(u) {
  try {
    const p = new URL(u);
    return p.host + p.pathname;
  } catch {
    return "";
  }
}
