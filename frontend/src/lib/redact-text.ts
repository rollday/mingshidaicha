/**
 * 粘贴文字的一键脱敏：纯前端正则，不联网、不改动上传流程。
 * 只处理身份证号、手机号、银行卡号三类，且前后必须有明确边界，
 * 避免把 10000.00 这类金额、2024-01-01 这类日期误替换。
 */

export type RedactCounts = { id_card: number; phone: number; card: number };

const ID_CARD = /(?<![0-9A-Za-z])(\d{17}[\dXx])(?![0-9A-Za-z])/g;
const PHONE = /(?<![0-9])((?:\+?86[-\s]?)?1[3-9]\d{9})(?![0-9])/g;
const CARD = /(?<![0-9])(\d{16,19})(?![0-9])/g;

/** 身份证第 18 位校验码，用来区分 18 位银行卡号，避免贴错标签。 */
function validIdCard(value: string): boolean {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const checks = '10X98765432';
  let total = 0;
  for (let index = 0; index < 17; index += 1) total += Number(value[index]) * weights[index]!;
  return checks[total % 11] === value[17]!.toUpperCase();
}

export function redactSensitive(text: string): { text: string; counts: RedactCounts } {
  const counts: RedactCounts = { id_card: 0, phone: 0, card: 0 };
  let output = text.replace(ID_CARD, (match) => {
    if (!validIdCard(match)) return match;
    counts.id_card += 1;
    return '[已隐藏身份证号]';
  });
  // 先处理长号码，再处理手机号；手机号 11 位不会被 16 位以上的规则吃掉。
  output = output.replace(CARD, () => {
    counts.card += 1;
    return '[已隐藏银行卡号]';
  });
  output = output.replace(PHONE, () => {
    counts.phone += 1;
    return '[已隐藏手机号]';
  });
  return { text: output, counts };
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
