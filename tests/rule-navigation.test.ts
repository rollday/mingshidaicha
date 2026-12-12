import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveRuleHash, ruleAnchorId, ruleIdFromHash } from '../frontend/src/components/report/rule-navigation.ts';

test('rule anchors round-trip encoded ids and reject malformed fragments', () => {
  assert.equal(ruleAnchorId('R03'), 'rule-R03');
  assert.equal(ruleAnchorId('R/03'), 'rule-R%2F03');
  assert.equal(ruleIdFromHash('#rule-R03'), 'R03');
  assert.equal(ruleIdFromHash(`#${ruleAnchorId('R/03')}`), 'R/03');
  assert.equal(ruleIdFromHash('#report-rules'), null);
  assert.equal(ruleIdFromHash('#rule-%E0%A4%A'), null);
});

test('navigation resolves only rules in the report', () => {
  const ruleIds = new Set(['R02', 'R03']);
  assert.equal(resolveRuleHash('#rule-R03', ruleIds), 'R03');
  assert.equal(resolveRuleHash('#rule-R99', ruleIds), null);
  assert.equal(resolveRuleHash('#process-rule-R03', ruleIds), null);
});
