import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CaseModel } from '../src/case-model.ts';

type MockChunk = {
  choices: Array<{ finish_reason: string | null; delta: { content: string | null } }>;
};

type MockStream = AsyncIterable<MockChunk> & { controller: { abort(): void } };

function responseStream(content: string, finishReason: string | null = 'stop'): MockStream {
  return {
    controller: { abort() {} },
    async *[Symbol.asyncIterator]() {
      yield { choices: [{ finish_reason: finishReason, delta: { content } }] };
    },
  };
}

function modelWith(create: (call: number, signal: AbortSignal) => MockStream | Promise<MockStream>) {
  const model = new CaseModel({ apiKey: '', model: 'test-model', reasoningEffort: 'none' } as CaseModel['settings']);
  let calls = 0;
  const client = {
    chat: {
      completions: {
        create: (_request: unknown, options: { signal: AbortSignal }) => create(++calls, options.signal),
      },
    },
  };
  model.client = client as unknown as NonNullable<CaseModel['client']>;
  return { model, callCount: () => calls };
}

function json(model: CaseModel, signal = new AbortController().signal) {
  return model.json('system', 'content', signal, () => {});
}

test('locally repairable JSON is fixed before spending a retry', async () => {
  const fixture = modelWith(() => responseStream('```json\n{"ok": true,}\n```'));
  assert.deepEqual(await json(fixture.model), { ok: true });
  assert.equal(fixture.callCount(), 1);
});

test('local JSON repair only fixes formatting, never completes or joins amounts', async () => {
  const quoted = modelWith(() => responseStream('{"text":"合同"增信"费","fees":[50, ],}'));
  assert.deepEqual(await json(quoted.model), { text: '合同"增信"费', fees: [50] });
  assert.equal(quoted.callCount(), 1);
  for (const broken of ['{"pages":[{"page":1,"text":"借款金额100', '{"amount":"1" + "50"}', '{"amount":}']) {
    const fixture = modelWith(call => responseStream(call === 1 ? broken : '{"amount":"50"}'));
    assert.deepEqual(await json(fixture.model), { amount: '50' });
    assert.equal(fixture.callCount(), 2);
  }
});

test('accepts valid JSON from the first model response without retrying', async () => {
  const fixture = modelWith(() => responseStream('{"ok":true}'));

  assert.deepEqual(await json(fixture.model), { ok: true });
  assert.equal(fixture.callCount(), 1);
});

test('retries invalid JSON once and accepts valid JSON from the retry', async () => {
  const responses = ['not JSON', '{"ok":true}'];
  const fixture = modelWith(call => responseStream(responses[call - 1]!));

  assert.deepEqual(await json(fixture.model), { ok: true });
  assert.equal(fixture.callCount(), 2);
});

test('notifies a streaming caller before retry so it can clear invalid first-attempt text', async () => {
  const responses = ['not JSON', '{"ok":true}'];
  const fixture = modelWith(call => responseStream(responses[call - 1]!));
  let streamedRaw = '';
  let retryNotifications = 0;

  const result = await fixture.model.json('system', 'content', new AbortController().signal, () => {},
    delta => { streamedRaw += delta; },
    () => { retryNotifications++; streamedRaw = ''; });

  assert.deepEqual(result, { ok: true });
  assert.equal(retryNotifications, 1);
  assert.equal(streamedRaw, '{"ok":true}');
  assert.equal(fixture.callCount(), 2);
});

test('throws MODEL_INVALID_JSON after the single retry also returns invalid JSON', async () => {
  const fixture = modelWith(() => responseStream('not JSON'));

  await assert.rejects(json(fixture.model), { code: 'MODEL_INVALID_JSON' });
  assert.equal(fixture.callCount(), 2);
});

test('does not retry an incomplete model response', async () => {
  const fixture = modelWith(() => responseStream('{"ok":true}', 'length'));

  await assert.rejects(json(fixture.model), { code: 'MODEL_INCOMPLETE' });
  assert.equal(fixture.callCount(), 1);
});

test('retries a transient network failure twice before giving up', async () => {
  const fixture = modelWith(() => { throw new Error('network unavailable'); });

  await assert.rejects(json(fixture.model), { code: 'MODEL_UNAVAILABLE' });
  assert.equal(fixture.callCount(), 3);
});

test('a transient failure does not consume the JSON structure repair budget', async () => {
  // 第一次网络失败、第二次结构不对、第三次结构修好：两类预算互不侵占。
  const responses = ['network', '{}', '{"facts":{},"evidence":[],"questions":[],"conflicts":[]}'];
  const fixture = modelWith(call => {
    if (responses[call - 1] === 'network') throw new Error('network unavailable');
    return responseStream(responses[call - 1]!);
  });

  const result = await fixture.model.extract([], undefined, new AbortController().signal, () => {});
  assert.deepEqual(result.evidence, []);
  assert.equal(fixture.callCount(), 3);
});

test('does not retry after cancellation', async () => {
  const controller = new AbortController();
  const fixture = modelWith(() => {
    controller.abort();
    return responseStream('{"ok":true}');
  });

  await assert.rejects(json(fixture.model, controller.signal), { code: 'TASK_CANCELLED' });
  assert.equal(fixture.callCount(), 1);
});

test('extract spends its only retry on JSON parsing before structure validation', async () => {
  const responses = ['not JSON', '{}'];
  const fixture = modelWith(call => responseStream(responses[call - 1]!));

  await assert.rejects(fixture.model.extract([], undefined, new AbortController().signal, () => {}), { code: 'MODEL_INVALID_FIELDS' });
  assert.equal(fixture.callCount(), 2);
});

test('extract spends its only retry on structure repair and does not retry invalid JSON again', async () => {
  const responses = ['{}', 'not JSON'];
  const fixture = modelWith(call => responseStream(responses[call - 1]!));

  await assert.rejects(fixture.model.extract([], undefined, new AbortController().signal, () => {}), { code: 'MODEL_INVALID_JSON' });
  assert.equal(fixture.callCount(), 2);
});

test('extract can still complete one successful structure repair', async () => {
  const responses = ['{}', '{"facts":{},"evidence":[],"questions":[],"conflicts":[]}'];
  const fixture = modelWith(call => responseStream(responses[call - 1]!));

  const result = await fixture.model.extract([], undefined, new AbortController().signal, () => {});
  assert.deepEqual(result.evidence, []);
  assert.equal(fixture.callCount(), 2);
});

test('transcribe accepts string page numbers and harmless extra fields without retrying', async () => {
  const fixture = modelWith(() => responseStream(JSON.stringify({ pages: [{ page: '1', text: '借款 10000 元', confidence: 0.9 }] })));
  const pages = await fixture.model.transcribe([{ page: 1, data: 'AAAA' }], new AbortController().signal, () => {});
  assert.deepEqual(pages, [{ page: 1, text: '借款 10000 元' }]);
  assert.equal(fixture.callCount(), 1);
});

test('transcribe spends one retry on a missing page and then succeeds', async () => {
  const responses = [
    JSON.stringify({ pages: [{ page: 1, text: '第一页' }] }),
    JSON.stringify({ pages: [{ page: 1, text: '第一页' }, { page: 2, text: '第二页' }] }),
  ];
  const fixture = modelWith(call => responseStream(responses[call - 1]!));
  const pages = await fixture.model.transcribe([{ page: 1, data: 'AAAA' }, { page: 2, data: 'BBBB' }], new AbortController().signal, () => {});
  assert.deepEqual(pages.map(page => page.page), [1, 2]);
  assert.equal(fixture.callCount(), 2);
});

test('transcription never treats booleans, arrays or exponents as page numbers', async () => {
  for (const page of [true, [1], '1e0']) {
    const fixture = modelWith(call => responseStream(JSON.stringify({
      pages: [call === 1 ? { page, text: '错页' } : { page: '1', text: '已核对' }],
    })));
    const result = await fixture.model.transcribe([{ page: 1, data: 'AAAA' }], new AbortController().signal, () => {});
    assert.deepEqual(result, [{ page: 1, text: '已核对' }]);
    assert.equal(fixture.callCount(), 2);
  }
});

test('transcribe reports VISION_INVALID when the retry still misses a page', async () => {
  const fixture = modelWith(() => responseStream(JSON.stringify({ pages: [{ page: 1, text: '第一页' }] })));
  await assert.rejects(fixture.model.transcribe([{ page: 1, data: 'AAAA' }, { page: 2, data: 'BBBB' }], new AbortController().signal, () => {}), { code: 'VISION_INVALID' });
  assert.equal(fixture.callCount(), 2);
});

test('extraction and transcription send temperature 0 while reports stay on the model default', async () => {
  const requests: any[] = [];
  const model = new CaseModel({ apiKey: '', model: 'test-model', reasoningEffort: 'none' } as CaseModel['settings']);
  model.client = { chat: { completions: { create: async (request: any) => {
    requests.push(request);
    const body = request.messages?.[0]?.content?.includes('文档图像转录器')
      ? JSON.stringify({ pages: [{ page: 1, text: '借款 10000 元' }] })
      : JSON.stringify({ facts: {}, evidence: [], questions: [], conflicts: [] });
    return { controller: { abort() {} }, async *[Symbol.asyncIterator]() { yield { choices: [{ finish_reason: 'stop', delta: { content: body } }] }; } };
  } } } } as unknown as NonNullable<CaseModel['client']>;
  await model.extract([], undefined, new AbortController().signal, () => {});
  await model.transcribe([{ page: 1, data: 'AAAA' }], new AbortController().signal, () => {});
  await model.json('撰写报告', 'content', new AbortController().signal, () => {});
  assert.equal(requests[0]?.temperature, 0);
  assert.equal(requests[1]?.temperature, 0);
  assert.equal(requests[2]?.temperature, undefined);

  const thinking: any[] = [];
  const slow = new CaseModel({ apiKey: '', model: 'test-model', reasoningEffort: 'high' } as CaseModel['settings']);
  slow.client = { chat: { completions: { create: async (request: any) => {
    thinking.push(request);
    return { controller: { abort() {} }, async *[Symbol.asyncIterator]() { yield { choices: [{ finish_reason: 'stop', delta: { content: '{"ok":true}' } }] }; } };
  } } } } as unknown as NonNullable<CaseModel['client']>;
  await slow.json('system', 'content', new AbortController().signal, () => {}, undefined, undefined, { remaining: 0 }, undefined, 0);
  assert.equal(thinking[0]?.temperature, undefined);
});

test('an unmatched quotation may be repaired once and still needs to match the source', async () => {
  const response = (quote: string) => JSON.stringify({
    facts: {}, questions: [], conflicts: [],
    evidence: [{id: 'e', field: 'fees[0].included_in_disclosed_cost', document_id: 'doc', page: 1, quote}],
  });
  const context = [{ id: 'doc', role: 'contract' as const, pages: [{ page: 1, text: '担保费列在综合成本说明中。' }] }];
  const fixture = modelWith(call => responseStream(response(call === 1 ? '担保费没有列出。' : '担保费列在综合成本说明中。')));
  const retries: string[] = [];
  const result = await fixture.model.extract(context, undefined, new AbortController().signal, () => {}, code => retries.push(code));
  assert.equal(result.evidence[0]?.quote, '担保费列在综合成本说明中。');
  assert.deepEqual(retries, ['UNSUPPORTED_EVIDENCE']);
  assert.equal(fixture.callCount(), 2);
  const stillWrong = modelWith(() => responseStream(response('担保费没有列出。')));
  await assert.rejects(stillWrong.model.extract(context, undefined, new AbortController().signal, () => {}), { code: 'UNSUPPORTED_EVIDENCE' });
  assert.equal(stillWrong.callCount(), 2);
});

test('table markdown quote grounds against original page text and rejects altered numbers or separator lines', async () => {
  const material = {
    id: 'doc',
    role: 'disclosure' as const,
    pages: [{
      page: 1,
      text: '费用项目\n收取标准\n收取方式\n平台服务费\n每期50元\n按月另收',
      tables: ['| 费用项目 | 收取标准 | 收取方式 |\n| --- | --- | --- |\n| 平台服务费 | 每期50元 | 按月另收 |'],
    }],
  };
  const payload = (quote: string) => JSON.stringify({
    facts: {
      fees: [{ id: 'f1', name: '平台服务费', amount: '50', timing: 'per_period', contingent: false }],
    },
    evidence: [
      { id: 'e1', field: 'fees[0].amount', document_id: 'doc', page: 1, quote },
    ],
    questions: [],
    conflicts: [],
  });

  const valid = modelWith(() => responseStream(payload('| 平台服务费 | 每期50元 | 按月另收 |')));
  const result = await valid.model.extract([material], undefined, new AbortController().signal, () => {});
  assert.equal(valid.callCount(), 1);
  assert.equal(result.evidence[0]?.quote, '平台服务费\n每期50元\n按月另收');

  const altered = modelWith(() => responseStream(payload('| 平台服务费 | 每期55元 | 按月另收 |')));
  await assert.rejects(altered.model.extract([material], undefined, new AbortController().signal, () => {}), { code: 'UNSUPPORTED_EVIDENCE' });

  const separator = modelWith(() => responseStream(payload('| --- | --- | --- |')));
  await assert.rejects(separator.model.extract([material], undefined, new AbortController().signal, () => {}), { code: 'UNSUPPORTED_EVIDENCE' });
});

test('adjacent PDF cells for period 1 and fee 50 cannot become a fee of 150', async () => {
  const row = '| 服务费 | 1 | 50 |';
  const page = { page: 1, text: '项目\n期数\n金额\n服务费\n1\n50', tables: ['| 项目 | 期数 | 金额 |\n| --- | --- | --- |\n' + row] };
  const extract = (quote: string, amount: string) => {
    const fixture = modelWith(() => responseStream(JSON.stringify({
      facts: { fees: [{ id: 'a', name: '服务费', amount }] },
      evidence: [{ id: 'e', field: 'fees[0].amount', document_id: 'd', page: 1, quote }],
      questions: [], conflicts: [],
    })));
    return fixture.model.extract([{ id: 'd', role: 'contract', pages: [page] }], undefined, new AbortController().signal, () => {});
  };
  const correct = await extract(row, '50');
  assert.equal(correct.facts.fees[0]?.amount, '50');
  assert.equal(correct.evidence[0]?.quote, '服务费\n1\n50');
  assert.equal((await extract(row, '150')).facts.fees[0]?.amount, null);
  await assert.rejects(extract('| 服务费 | 150 |', '150'), { code: 'UNSUPPORTED_EVIDENCE' });
  await assert.rejects(extract('服务费150', '150'), { code: 'UNSUPPORTED_EVIDENCE' });
});
