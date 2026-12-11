import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeRedaction, redactSensitive } from '../frontend/src/lib/redact-text.ts';

test('身份证号、手机号、银行卡号各自替换成中文占位', () => {
  // 11010519491231002X 是校验位正确的示例身份证号。
  const result = redactSensitive('借款人 11010519491231002X，电话 13812345678，卡号 6222021234567890。');
  assert.match(result.text, /\[已隐藏身份证号\]/);
  assert.match(result.text, /\[已隐藏手机号\]/);
  assert.match(result.text, /\[已隐藏银行卡号\]/);
  assert.deepEqual(result.counts, { id_card: 1, phone: 1, card: 1 });
});

test('四位分组的卡号也要隐藏，别把整串原样发出去', () => {
  const result = redactSensitive('收款卡 6222 0212 3456 7890，备用 6222-0212-3456-7890-123。');
  assert.equal(result.counts.card, 2);
  assert.equal(/6222/.test(result.text), false);
  assert.equal(result.text.split('[已隐藏银行卡号]').length - 1, 2);
});

test('金额、日期、期次、合同号和超长编号都不受影响', () => {
  const text = '本金 10000.00 元，2024-01-01 放款，每期 888.49 元，共 12 期，合同号 HT2025110112345678，流水号 123456789012345678901234。';
  const result = redactSensitive(text);
  assert.equal(result.text, text);
  assert.deepEqual(result.counts, { id_card: 0, phone: 0, card: 0 });
});

test('校验位或出生日期不成立的 18 位数字不冒充身份证号', () => {
  // 出生日期段 00000000 明显不成立，只能当普通长数字处理。
  const zero = redactSensitive('编号 000000000000000001');
  assert.equal(zero.counts.id_card, 0);
  const wrongCheck = redactSensitive('编号 110105194912310021');
  assert.equal(wrongCheck.counts.id_card, 0);
  assert.equal(wrongCheck.counts.card, 1);
  assert.match(wrongCheck.text, /\[已隐藏银行卡号\]/);
});

test('合同编号这类业务编号原样保留，手机号分组写法也要隐藏', () => {
  // rollday 原句：纯数字合同编号不是银行卡号，同句里的真手机号仍然要隐藏。
  const result = redactSensitive('合同编号：2026121100123456。手机号：138 0000 0000。');
  assert.match(result.text, /合同编号：2026121100123456/);
  assert.equal(result.counts.card, 0);
  assert.equal(result.counts.phone, 1);
  assert.match(result.text, /\[已隐藏手机号\]/);

  for (const phone of ['138-0000-0000', '+86 138 0000 0000']) {
    const grouped = redactSensitive(`联系电话 ${phone}。`);
    assert.equal(grouped.counts.phone, 1, phone);
    assert.doesNotMatch(grouped.text, /0000/, phone);
  }

  // 同一句里“合同编号 + 银行卡号”：前者放行、后者照旧隐藏。
  const mixed = redactSensitive('合同编号：2026121100123456。银行卡号：6222021234567890。');
  assert.match(mixed.text, /合同编号：2026121100123456/);
  assert.equal(mixed.text.includes('6222021234567890'), false);
  assert.equal(mixed.counts.card, 1);

  const natural = redactSensitive('贷款合同编号为 2026121100123456，银行卡号为 6222021234567890，手机号是 138 0000 0000。');
  assert.equal(natural.text, '贷款合同编号为 2026121100123456，银行卡号为 [已隐藏银行卡号]，手机号是 [已隐藏手机号]。');
  assert.deepEqual(natural.counts, { id_card: 0, phone: 1, card: 1 });
});

test('一句话把隐藏了什么说清楚，没命中时不谎报', () => {
  assert.equal(describeRedaction({ id_card: 1, phone: 2, card: 0 }), '已隐藏 1 个身份证号、2 个手机号。');
  assert.equal(describeRedaction({ id_card: 0, phone: 0, card: 0 }), '这段文字里没找到身份证号、手机号或银行卡号。');
});
