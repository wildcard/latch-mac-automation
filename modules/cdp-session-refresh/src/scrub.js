const SECRET_MIN = 12;

export function collectSecrets(values) {
  const secrets = [];
  for (const value of values || []) {
    if (typeof value === "string" && value.length >= SECRET_MIN) secrets.push(value);
  }
  return secrets;
}

export function scrub(value, secrets) {
  const list = collectSecrets(secrets);
  const walk = (item) => {
    if (typeof item === "string") {
      for (const secret of list) {
        if (item.includes(secret)) return "[redacted]";
      }
      return item;
    }
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === "object") {
      const out = {};
      for (const [key, inner] of Object.entries(item)) {
        if (key === "value") continue;
        out[key] = walk(inner);
      }
      return out;
    }
    return item;
  };
  return walk(value);
}

export function createLogger(write, getSecrets = () => []) {
  return {
    event(name, fields = {}) {
      const secrets = typeof getSecrets === "function" ? getSecrets() : getSecrets;
      let line = JSON.stringify(scrub({ event: name, ...fields }, secrets));
      for (const secret of collectSecrets(secrets)) {
        if (line.includes(secret)) {
          line = JSON.stringify({ event: "redacted" });
          break;
        }
      }
      write(`${line}\n`);
    },
  };
}
