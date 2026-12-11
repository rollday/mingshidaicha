import type { CaseExtraction, CaseFacts, Evidence, SourceMaterial } from './domain.ts';

type Method = CaseFacts['disclosure']['quoted_method'];
type Rate = { value: string; method: Method; quote: string };
type RateSource = Rate & { material: SourceMaterial; page: number };

// Table cells and clauses put the basis word either before the label
// ("正常履约名义年化综合融资成本12%") or after it in parentheses
// ("年化综合融资成本（单利）12%"). Both keep the same three capture groups.
const totalLabel = '(?:年化综合(?:融资|资金)?成本(?:率)?|综合(?:融资|资金)?成本\\s*(?:[（(]?年化(?:利率)?[）)]?|率)|综合年化(?:利率|成本(?:率)?)|(?:明示|披露)(?:综合融资成本)?年化(?:利率)?)';
const annualTotalBefore = new RegExp('((?:名义|复利|有效年化|有效|单利|XIRR|按实际日期年化)?)\\s*(?:正常履约|按合同约定)?\\s*' + totalLabel +
  '\\s*[:：]?\\s*(\\d{1,6}(?:\\.\\d{1,18})?)\\s*%(.*)$', 'i');
const annualTotalParen = new RegExp('(?:正常履约|按合同约定)?\\s*' + totalLabel +
  '\\s*[:：]?\\s*\\((名义|复利|单利|XIRR)\\)\\s*(\\d{1,6}(?:\\.\\d{1,18})?)\\s*%(.*)$', 'i');
const englishTotal = /^disclosed\s+(?:(nominal|effective|simple|xirr)\s+)?annual\s+total\s+financing\s+cost\s*:\s*(\d{1,6}(?:\.\d{1,18})?)\s*%(.*)$/i;
const annual = /(?:贷款利息\s*)?年化(?:利率)?\s*[:：]?\s*(?:\((名义|复利|单利|XIRR)\)\s*)?(\d{1,6}(?:\.\d{1,18})?)\s*%(.*)$/i;
const tableTitle = /^\s*(?:个人(?:消费)?贷款)?综合(?:融资|资金)成本明示表\s*$/m;
const rateFields = new Set(['disclosure.quoted_apr', 'disclosure.quoted_method']);

function canonicalMethod(label: string): Method {
  if (/^(?:nominal|名义)/i.test(label)) return 'nominal';
  if (/^(?:effective|复利|有效年化|有效)/i.test(label)) return 'effective';
  if (/^(?:simple|单利)/i.test(label)) return 'simple';
  if (/^(?:xirr|按实际日期年化)/i.test(label)) return 'xirr';
  return 'unknown';
}

const normalize = (value: string) => value.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') || '0';
/** Move the decimal point left so "12.00" percent becomes the stored decimal "0.12". */
function shiftLeft(value: string, places: number): string {
  const [whole = '', fraction = ''] = value.split('.');
  const padded = whole.padStart(places, '0');
  const cut = padded.length - places;
  return normalize((padded.slice(0, cut) || '0') + '.' + padded.slice(cut) + fraction);
}
/** Split one text line into sentences so a clause buried mid-line is still read. */
function clauses(line: string): string[] {
  // A joined label/value pair from a PDF table must stay intact.
  if (line.includes('\n')) return [line];
  const parts = line.split(/[。；;]/).map(part => part.trim()).filter(Boolean);
  return parts.length ? parts : [line];
}

function monthlyPair(annual: string, monthly: string): boolean {
  const parts = [annual, monthly].map(value => value.split('.'));
  const precision = Math.max(...parts.map(([, fraction]) => fraction?.length ?? 0));
  const scale = ([whole, fraction = '']: string[]) => ({
    value: BigInt(whole! + fraction.padEnd(precision, '0')),
    unit: 10n ** BigInt(precision - fraction.length),
  });
  const a = scale(parts[0]!), m = scale(parts[1]!);
  if (!a.value || !m.value) return false; // A pair of zeros establishes no conversion convention.
  const difference = a.value - 12n * m.value;
  return 2n * (difference < 0n ? -difference : difference) <= a.unit + 12n * m.unit;
}

/** 剩余文本里还有没有“综合融资成本/年化”这类标签，决定要不要继续找第二个年化。 */
const nextRateHint = /综合(?:融资|资金)?成本|年化|总成本|APR/i;

const normalizeForMatch = (value: string) => value.normalize('NFKC').replace(/[*【】\[\]]/g, '').replace(/\s+/g, ' ').trim();

/**
 * 取原文最靠前的那一处年化。不能按正则数组顺序取第一个命中：同一行里先出现
 * “（单利）12%”、后出现普通写法时，无锚点的模式会匹配到后面的数字，把前面的丢掉。
 * Rate.quote 一律回填未归一化的原分句，避免半角标点污染引文。
 */
function parseMatch(text: string, patterns: RegExp[], source: string = text): { rate: Rate; trailing: string } | null {
  const clean = normalizeForMatch(text);
  const matched = patterns
    .map((pattern, order) => {
      const match = clean.match(pattern);
      return match ? { match, order, index: match.index ?? 0 } : null;
    })
    .filter((item): item is { match: RegExpMatchArray; order: number; index: number } => item !== null)
    .sort((left, right) => left.index - right.index || left.order - right.order);
  if (!matched.length) return null;
  const [, before = '', percent = '', trailing = ''] = matched[0]!.match;
  const after = trailing.match(/^\s*[,、(（]?\s*(?:按)?(名义|复利|有效年化|单利|XIRR|按实际日期年化)/i)?.[1]
    ?? trailing.match(/^\s*[（(][^）)]*[,，、;；]\s*(名义|复利|有效年化|单利|XIRR)(?:口径|计息|年化)?[^）)]*[）)]/i)?.[1] ?? '';
  const stated = canonicalMethod(before || after);
  const monthly = trailing.match(/^\s*\(\s*月利率\s*[:：]?\s*(\d{1,6}(?:\.\d{1,18})?)\s*%\s*\)/)?.[1];
  const [whole, fraction = ''] = percent.split('.');
  const decimals = fraction.length + 2;
  const digits = BigInt(whole! + fraction).toString().padStart(decimals + 1, '0');
  const tail = digits.slice(-decimals).replace(/0+$/, '');
  return {
    rate: {
      value: digits.slice(0, -decimals) + (tail ? '.' + tail : ''),
      method: stated === 'unknown' && monthly && monthlyPair(percent, monthly) ? 'nominal' : stated,
      quote: source,
    },
    trailing,
  };
}

function parseRate(quote: string, patterns: RegExp[]): Rate | null {
  return parseMatch(quote, patterns)?.rate ?? null;
}

/** 同一分句里可能并排写多个综合年化（“⋯12%，⋯18%”），必须全部收集后再判冲突。 */
function parseAllRates(quote: string, patterns: RegExp[]): Rate[] {
  const rates: Rate[] = [];
  let segment = quote;
  for (let guard = 0; guard < 8 && segment.trim(); guard += 1) {
    // 每一段都从原文头部之后的剩余文本继续找，但引文始终回填原始分句。
    const parsed = parseMatch(segment, patterns, quote);
    if (!parsed) break;
    rates.push(parsed.rate);
    const rest = parsed.trailing;
    // 没有前进或后面不再出现年化标签就停，避免把“12%，另有服务费”读成两个年化。
    if (!rest.trim() || rest.length >= normalizeForMatch(segment).length || !nextRateHint.test(rest)) break;
    segment = rest;
  }
  return rates;
}

// PDF tables split a label and its value across lines. Join a standalone rate
// line to the label line above it, keeping the exact source span as the quote.
function rateLines(pageText: string): { text: string; start: number }[] {
  const lines = pageText.split('\n').map(line => line.replace(/\r$/, ''));
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) { starts.push(offset); offset += line.length + 1; }
  const labelOnly = new RegExp('^[\\s*【】\\[\\]]*(?:(?:正常履约|按合同约定)\\s*)?(?:(?:名义|复利|有效年化|有效|单利|XIRR|按实际日期年化)\\s*)?' + totalLabel + '\\s*[:：]?\\s*$', 'i');
  const rateLine = /^\s*\d{1,6}(?:\.\d{1,18})?\s*%/;
  const out: { text: string; start: number }[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    out.push({ text: line, start: starts[index]! });
    if (index + 1 < lines.length && labelOnly.test(line.normalize('NFKC')) && rateLine.test(lines[index + 1]!)) {
      out.push({ text: line + '\n' + lines[index + 1], start: starts[index]! });
    }
  }
  return out;
}

/** 只在原文真的写了口径词时才认定口径；同时出现两种说法视为未标注。 */
function methodInText(text: string): Method {
  const clean = text.normalize('NFKC');
  const found: Method[] = [];
  if (/XIRR|按实际日期年化/i.test(clean)) found.push('xirr');
  if (/单利/.test(clean)) found.push('simple');
  if (/复利|有效年化/.test(clean)) found.push('effective');
  if (/名义/.test(clean)) found.push('nominal');
  return found.length === 1 ? found[0]! : 'unknown';
}

/** 有其它正常费用时，单纯的“贷款利率/利息”不能当作综合融资成本年化。 */
function pureInterestWording(quote: string): boolean {
  return !/综合|融资成本|资金成本|明示|总成本|APR/i.test(quote)
    && /贷款|借款|执行|合同|利息/.test(quote) && /利率|利息/.test(quote);
}

/** Use source lines for an aggregate APR and its method, even if the model omitted them. */
export function groundDisclosedRate(extraction: CaseExtraction, materials: SourceMaterial[]): void {
  const totals: RateSource[] = [], interestOnly: RateSource[] = [];
  const potentialNormalFees = extraction.facts.fees.some(fee => fee.contingent !== true && !/^0+(?:\.0+)?$/.test(fee.amount ?? ''));
  for (const material of materials) {
    for (const page of material.pages) {
      for (const line of rateLines(page.text)) {
        for (const clause of clauses(line.text)) {
          // 同一分句里可能并排多个年化，全部收集后交给 values.size 统一判冲突。
          for (const total of parseAllRates(clause, [annualTotalBefore, annualTotalParen, englishTotal])) {
            totals.push({ ...total, material, page: page.page });
          }
        }
      }
      if (potentialNormalFees || !tableTitle.test(page.text)) continue;
      const none = /^(?:其他息费|其他费用)\s*\n\s*无\s*$/m.test(page.text);
      const singleMaturity = /到期日?一次性偿还本金[^。]{0,130}及利息[^。]{0,85}合计/.test(page.text) &&
        !/^(?:其他息费|其他费用|[^\n]*服务费|[^\n]*担保费|[^\n]*扣费)\s*$/m.test(page.text);
      if (!none && !singleMaturity) continue;
      const row = page.text.match(/^贷款利息[^\S\n]*\n[^\n]+/m)?.[0];
      const rate = row && parseRate(row, [annual]);
      if (rate) interestOnly.push({ ...rate, material, page: page.page });
    }
  }

  // A verified model quotation may join a label and value split by a PDF line break.
  const modelRateEvidence = extraction.evidence.filter(item => rateFields.has(item.field.replace(/^facts\./, '')));
  for (const item of modelRateEvidence) {
    const material = materials.find(source => source.id === item.document_id);
    if (!material || item.page === null) continue;
    for (const clause of clauses(item.quote)) {
      for (const rate of parseAllRates(clause, [annualTotalBefore, annualTotalParen, englishTotal])) {
        totals.push({ ...rate, material, page: item.page });
      }
    }
  }
  const candidates = totals.length ? totals : interestOnly;
  const values = new Set(candidates.map(item => item.value));
  const methods = new Set(candidates.map(item => item.method).filter(method => method !== 'unknown'));
  const quote = values.size === 1 ? candidates[0] : undefined;
  const hadRate = extraction.facts.disclosure.quoted_apr !== null;
  // Third-level check: the pattern may miss an unusual wording, but the model
  // still quoted the exact percentage from the same source. Keep it rather than
  // erasing a value the reader can see in the material.
  let preserved: Evidence[] = [];
  let kept: string | null = null;
  let keptMethod: Method = 'unknown';
  if (!quote && values.size === 0 && hadRate) {
    const target = normalize(extraction.facts.disclosure.quoted_apr!);
    const hit = modelRateEvidence.find(item => [...item.quote.normalize('NFKC').matchAll(/(\d{1,6}(?:\.\d{1,18})?)\s*%/g)]
      .some(match => shiftLeft(match[1]!, 2) === target));
    // 材料里另有正常费用时，把“贷款利率 12%”当成综合融资成本年化会漏掉全部费用。
    if (hit && !(potentialNormalFees && pureInterestWording(hit.quote))) {
      preserved = [hit];
      kept = extraction.facts.disclosure.quoted_apr;
      // 兜底保留的数值同样要能追到原文口径；原文没写就落回 unknown，不沿用模型猜测。
      keptMethod = methodInText(hit.quote);
    }
  }
  const method: Method = quote ? (methods.size === 1 ? [...methods][0]! : 'unknown') : kept !== null ? keptMethod : 'unknown';
  extraction.facts.disclosure.quoted_apr = quote?.value ?? kept;
  extraction.facts.disclosure.quoted_method = quote || kept !== null ? method : 'unknown';
  const preservedIds = new Set(preserved.map(item => item.id));
  const removed = new Set(modelRateEvidence.filter(item => !preservedIds.has(item.id)).map(item => item.id));
  extraction.evidence = extraction.evidence.filter(item => !removed.has(item.id));
  for (const conflict of extraction.conflicts) conflict.evidence_ids = conflict.evidence_ids.filter(id => !removed.has(id));
  const addEvidence = (field: string, item: RateSource) => {
    let id = 'disclosed-rate-' + (field.endsWith('method') ? 'method' : 'value');
    while (extraction.evidence.some(existing => existing.id === id)) id += '-source';
    const evidence: Evidence = { id, field, document_id: item.material.id, page: item.page, quote: item.quote };
    if (item.material.vision) evidence.source_type = 'vision_transcript';
    extraction.evidence.push(evidence);
  };
  if (quote) {
    addEvidence('disclosure.quoted_apr', quote);
    const methodSource = candidates.find(item => item.method === method);
    if (method !== 'unknown' && methodSource) addEvidence('disclosure.quoted_method', methodSource);
  }
  if (values.size > 1 || (!quote && hadRate && kept === null)) {
    extraction.questions.push({ field: 'disclosure.quoted_apr', question: '请核对材料中披露的综合融资成本年化及其适用范围。' });
  }
  if ((quote || kept !== null) && method === 'unknown' && !extraction.questions.some(question => question.field === 'disclosure.quoted_method')) {
    extraction.questions.push({ field: 'disclosure.quoted_method', question: '材料中的这项年化采用什么计算口径？' });
  }
}
