import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CaseModel } from '../src/case-model.ts';
import { AppError } from '../src/errors.ts';
import { config } from '../src/config.ts';
import { isSimulatedLender, LenderSearchService } from '../src/lender-search.ts';
import { evaluateRules } from '../src/rules.ts';
import { caseFactsSchema } from '../src/domain.ts';

const stub = () => new CaseModel({ ...config, apiKey: 'test' });
const signal = () => new AbortController().signal;

test('一次性 429 与网络错误会退避重试，且只重试一次', async () => {
  for (const code of ['MODEL_RATE_LIMIT', 'MODEL_UNAVAILABLE']) {
    const model = stub();
    let calls = 0;
    (model as unknown as { jsonOnce: () => Promise<unknown> }).jsonOnce = async () => {
      calls += 1;
      if (calls === 1) throw new AppError(code, '暂时不可用', 502);
      return { ok: true };
    };
    const retries: number[] = [];
    const result = await model.json('s', 'u', signal(), () => {}, undefined, () => retries.push(calls));
    assert.deepEqual(result, { ok: true });
    assert.equal(calls, 2, code);
    assert.equal(retries.length, 1, code);
  }
});

test('连续失败只发两次请求，非可重试错误立即抛出', async () => {
  const model = stub();
  let calls = 0;
  (model as unknown as { jsonOnce: () => Promise<unknown> }).jsonOnce = async () => {
    calls += 1;
    throw new AppError('MODEL_UNAVAILABLE', '暂时不可用', 502);
  };
  await assert.rejects(() => model.json('s', 'u', signal(), () => {}), (error: unknown) => error instanceof AppError && error.code === 'MODEL_UNAVAILABLE');
  assert.equal(calls, 2);

  const invalid = stub();
  let invalidCalls = 0;
  (invalid as unknown as { jsonOnce: () => Promise<unknown> }).jsonOnce = async () => {
    invalidCalls += 1;
    throw new AppError('MODEL_INVALID_INPUT', '参数错误', 400);
  };
  await assert.rejects(() => invalid.json('s', 'u', signal(), () => {}), (error: unknown) => error instanceof AppError && error.code === 'MODEL_INVALID_INPUT');
  assert.equal(invalidCalls, 1);
});

test('模拟或占位机构名称不发起公共检索', async () => {
  for (const name of ['虚构示例金融机构', '模拟测试小额贷款公司', 'Demo Lender', 'Sample Bank']) {
    assert.equal(isSimulatedLender(name), true, name);
    let called = 0;
    const service = new LenderSearchService({ timeout: 1_000 }, async () => { called += 1; return {}; });
    const result = await service.search(name, signal());
    assert.equal(called, 0, name);
    assert(result.limitations[0]!.includes('未发起公开检索'));
    assert(result.categories.every(category => category.error_code === 'SEARCH_SIMULATED_LENDER'));
  }
  assert.equal(isSimulatedLender('某某消费金融股份有限公司'), false);
});

test('或有成本规则的说明与行动不含逾期、挪用字样', () => {
  // 给出放款日期，避免 R10 被“贷款发生日期未知”的时效兜底替换掉，测的才是规则本身。
  const facts = caseFactsSchema.parse({
    loan: { start_date: '2026-09-01' },
    fees: [{ id: 'f1', name: '服务费', amount: '80', contingent: false, timing: 'per_period' }],
  });
  const rules = evaluateRules(facts, null, []);
  const rule = rules.find(item => item.rule_id === 'R10');
  assert(rule);
  for (const text of [rule!.reason, rule!.action]) {
    assert(!text.includes('逾期'), text);
    assert(!text.includes('挪用'), text);
  }
  // 行动提示必须仍指向“满足合同约定条件才产生”的或有成本，
  // 不能收窄成还款方式或资金用途变化。
  assert.equal(rule!.action, '逐项核对正常还款之外、满足合同约定条件时才产生的或有成本、收取标准及收取主体。');
});
