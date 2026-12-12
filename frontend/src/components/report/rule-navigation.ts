export function ruleAnchorId(ruleId: string): string {
  return `rule-${encodeURIComponent(ruleId)}`;
}

export function ruleIdFromHash(hash: string): string | null {
  const prefix = '#rule-';
  if (!hash.startsWith(prefix)) return null;

  try {
    const ruleId = decodeURIComponent(hash.slice(prefix.length));
    return ruleId.length ? ruleId : null;
  } catch {
    return null;
  }
}

export function resolveRuleHash(hash: string, ruleIds: ReadonlySet<string>): string | null {
  const ruleId = ruleIdFromHash(hash);
  return ruleId && ruleIds.has(ruleId) ? ruleId : null;
}
