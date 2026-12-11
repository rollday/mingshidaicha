/**
 * 粘贴文字的一键脱敏：纯前端正则，不联网、不改动上传流程。
 * 只处理身份证号、手机号、银行卡号三类，且前后必须有明确边界，
 * 避免把 10000.00 这类金额、2024-01-01 这类日期、HT2025... 这类合同号误替换。
 */

export type RedactCounts = { id_card: number; phone: number; card: number };

const ID_CARD = /(?<![0-9A-Za-z.])(\d{17}[\dXx])(?![0-9A-Za-z.])/g;
// 手机号：连写或 3-4-4 分组（138 0000 0000 / 138-0000-0000），可带 +86 前缀，分隔符必须前后一致。
const PHONE = /(?<![0-9A-Za-z.])((?:\+?86[ \t-]?)?(?:1[3-9]\d{9}|1[3-9]\d([ \t-])\d{4}\2\d{4}))(?![0-9A-Za-z.])/g;
// 连续数字，或四位一组、中间用空格/横线的写法（6222 0212 3456 7890）。
const CARD = /(?<![0-9A-Za-z.])((?:\d{16,19})|(?:\d{4}[ \t-]\d{4}[ \t-]\d{4}[ \t-]\d{4}(?:[ \t-]\d{1,3})?))(?![0-9A-Za-z.])/g;

/** 合同号/订单号这类业务编号是纯数字很正常，不是银行卡号，不该被整段吃掉。 */
const REFERENCE_TAIL = /(?:合同|协议|借款|贷款|借据|业务|申请|放款|订单|交易|流水|凭证|保单|担保|项目|案件)(?:编?号|单号)\s*(?:为|是)?\s*[:：#]?\s*$/;

function isNonCardReference(text: string, offset: number): boolean {
  const line = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
  const clause = line.split(/[。；;，,]/).pop() ?? '';
  return REFERENCE_TAIL.test(clause.slice(-24));
}

/** 身份证第 18 位校验码 + 出生日期段，用来排除凑巧能过模 11 的纯数字串。 */
function validIdCard(value: string): boolean {
  const birth = value.slice(6, 14);
  if (!/^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(birth)) return false;
  const month = Number(birth.slice(4, 6)), day = Number(birth.slice(6, 8));
  const year = Number(birth.slice(0, 4));
  const days = new Date(year, month, 0).getDate();
  if (day < 1 || day > days) return false;
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const checks = '10X98765432';
  let total = 0;
  for (let index = 0; index < 17; index += 1) total += Number(value[index]) * weights[index]!;
  return checks[total % 11] === value[17]!.toUpperCase();
}

type Hit = { start: number; end: number; text: string; key: keyof RedactCounts };

/** 在原文上枚举匹配：偏移都是原文坐标，替换后不会因占位符变长而错位。 */
function scan(text: string, pattern: RegExp): RegExpExecArray[] {
  const matcher = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g');
  const hits: RegExpExecArray[] = [];
  for (let match = matcher.exec(text); match; match = matcher.exec(text)) {
    hits.push(match);
    if (match[0].length === 0) matcher.lastIndex += 1;
  }
  return hits;
}

export function redactSensitive(text: string): { text: string; counts: RedactCounts } {
  const counts: RedactCounts = { id_card: 0, phone: 0, card: 0 };
  const hits: (Hit & { order: number })[] = [];
  // 18 位号码可能既像身份证又像卡号：先认合法身份证，落选的自然归到卡号里。
  for (const match of scan(text, ID_CARD)) {
    if (!validIdCard(match[0])) continue;
    if (isNonCardReference(text, match.index)) continue;
    hits.push({ start: match.index, end: match.index + match[0].length, text: '[已隐藏身份证号]', key: 'id_card', order: 0 });
  }
  for (const match of scan(text, CARD)) {
    if (isNonCardReference(text, match.index)) continue;
    hits.push({ start: match.index, end: match.index + match[0].length, text: '[已隐藏银行卡号]', key: 'card', order: 1 });
  }
  for (const match of scan(text, PHONE)) {
    hits.push({ start: match.index, end: match.index + match[0].length, text: '[已隐藏手机号]', key: 'phone', order: 2 });
  }
  hits.sort((left, right) => left.start - right.start || left.order - right.order);
  let output = '';
  let cursor = 0;
  for (const hit of hits) {
    if (hit.start < cursor) continue; // 与已替换的更长号码重叠，保留更具体的那一个
    output += text.slice(cursor, hit.start) + hit.text;
    cursor = hit.end;
    counts[hit.key] += 1;
  }
  return { text: output + text.slice(cursor), counts };
}

/** 给按钮回一句人话，什么都没有时不谎报“已隐藏”。 */
export function describeRedaction(counts: RedactCounts): string {
  const parts = [
    counts.id_card ? `${counts.id_card} 个身份证号` : '',
    counts.card ? `${counts.card} 个银行卡号` : '',
    counts.phone ? `${counts.phone} 个手机号` : '',
  ].filter(Boolean);
  return parts.length ? `已隐藏 ${parts.join('、')}。` : '这段文字里没找到身份证号、手机号或银行卡号。';
}
