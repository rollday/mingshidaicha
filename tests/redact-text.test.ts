import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeRedaction, redactSensitive } from '../frontend/src/lib/redact-text.ts';

test('身份证号、手机号、银行卡号各自替换成中文占位', () => {
  // 11010519491231002X 是校验位正确的示例身份证号。
  const result = redactSensitive('借款人 11010519491231002X，电话 13812345678，卡号 6222 0212 3456 7890。');
  assert.match(result.text, /\[已隐藏身份证号\]/);
  assert.match(result.text, /\[已隐藏手机号\]/);
  assert.equal(result.counts.id_card, 1);
  assert.equal(result.counts.phone, 1);
  // 带空格的卡号不整体识别，但不允许把里面的 11 位片段误当作手机号。
  assert.equal(result.text.includes('13812345678'), false);
});

test('金额、日期、期次和超长编号都不受影响', () => {
  const text = '本金 10000.00 元，2024-01-01 放款，每期 888.49 元，共 12 期，流水号 123456789012345678901234。';
  const result = redactSensitive(text);
  assert.equal(result.text, text);
  assert.deepEqual(result.counts, { id_card: 0, phone: 0, card: 0 });
});

test('校验位不对的 18 位数字不冒充身份证号', () => {
  // 末位改成 1 后校验失败，应按银行卡号处理而不是身份证号。
  const result = redactSensitive('编号 110105194912310021');
  assert.equal(result.counts.id_card, 0);
  assert.equal(result.counts.card, 1);
  assert.match(result.text, /\[已隐藏银行卡号\]/);

  const card = redactSensitive('6222021234567890');
  assert.equal(card.counts.card, 1);
  assert.equal(card.text, '[已隐藏银行卡号]');
});

test('一句话把隐藏了什么说清楚，没命中时不谎报', () => {
  assert.equal(describeRedaction({ id_card: 1, phone: 2, card: 0 }), '已隐藏 1 个身份证号、2 个手机号。');
  assert.equal(describeRedaction({ id_card: 0, phone: 0, card: 0 }), '这段文字里没找到身份证号、手机号或银行卡号。');
});
