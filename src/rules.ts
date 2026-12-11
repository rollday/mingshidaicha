import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CaseFacts, Evidence, LoanResult, RuleResult } from './domain.ts';
import {defaultRuleLevel,gradeRule,type RuleNature} from '../shared/rule-policy.ts';
import { comparisonStatus, evaluatedMethodNames, unavailableComparisonLabels, unsupportedDisclosureHint } from '../shared/apr-comparison.ts';

type Citation = NonNullable<RuleResult['citation']>;
type RuleDefinition = {
  id: string;
  title: string;
  nature:RuleNature;
  default_level:RuleResult['default_level'];
  effective_date: string | null;
  citation: Citation | null;
};

const regulationData = JSON.parse(
  readFileSync(resolve('data/regulations.json'), 'utf8'),
) as { rules: RuleDefinition[] };
const rules = new Map(regulationData.rules.map((rule) => [rule.id, rule]));
for(const rule of rules.values()){
  if(!['prohibited','disclosure','advisory'].includes(rule.nature) || rule.default_level!==defaultRuleLevel(rule.nature))throw new Error(`Invalid rule grading metadata: ${rule.id}`);
}

function evidenceIds(evidence: Evidence[], fields: string[]): string[] {
  const wanted = fields.map((field) => field.toLowerCase());
  return [...new Set(evidence
    .filter((item) => typeof item.id === 'string' && item.id.length > 0)
    .filter((item) => wanted.some((field) => item.field.toLowerCase().includes(field)))
    .map((item) => item.id))];
}

function result(
  id: string,
  status: RuleResult['status'],
  reason: string,
  action: string,
  ids: string[] = [],
  pendingGroup?: RuleResult['pending_group'],
): RuleResult {
  const definition = rules.get(id);
  if (!definition) throw new Error(`Missing regulation data for ${id}`);
  return {
    rule_id: id,
    title: definition.title,
    status,
    ...gradeRule(definition.nature,status),
    reason,
    action,
    citation: definition.citation,
    evidence_ids: ids,
    ...(status === 'insufficient_data' && pendingGroup ? { pending_group: pendingGroup } : {}),
  };
}

function temporalStatus(
  id: string,
  facts: CaseFacts,
  asOf: string,
  ids: string[],
): RuleResult | null {
  const definition = rules.get(id);
  if (!definition?.effective_date) return null;
  const start = facts.loan.start_date;
  if (!start) {
    return result(id, 'insufficient_data', '贷款发生日期未知，无法判断该规则是否适用。', '补充贷款合同或放款日期。', ids, 'substantive');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    return result(id, 'insufficient_data', '贷款日期或核查日期格式无效，无法判断规则适用期间。', '核对并补充有效日期。', ids, 'substantive');
  }
  if (asOf < definition.effective_date) {
    return result(id, 'not_applicable', `核查日期早于规则施行日 ${definition.effective_date}。`, '无需按该项新规判断；可按业务发生时有效的规定另行核查。', ids);
  }
  if (start < definition.effective_date) {
    return result(id, 'not_applicable', `贷款发生于规则施行日 ${definition.effective_date} 之前，不直接套用该项新规。`, '如需判断存量业务，请核对当时有效的规定及过渡安排。', ids);
  }
  return null;
}

const disclosureFields = ['disclosure', '明示', '综合融资成本', '息费'];
const feeFields = ['fee', '费用', '息费', '增信', '担保'];
const marketingPatterns = [
  /零利息|无利息|免利息|零息|免息|无息/,
  /百分之百通过|100\s*%\s*通过|包过|必过/,
  /不查征信|不看征信|无视征信/,
  /无门槛|零门槛/,
];

export function evaluateRules(
  facts: CaseFacts,
  resultValue: LoanResult | null,
  evidence: Evidence[],
  options?: { as_of?: string },
): RuleResult[] {
  const asOf = options?.as_of ?? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const dateSensitive = ['R01', 'R02', 'R03', 'R04', 'R05', 'R06', 'R07', 'R10'];
  const temporal = new Map<string, RuleResult>();
  for (const id of dateSensitive) {
    const ids = evidenceIds(evidence, id === 'R06' || id === 'R07' ? ['student', '学生', 'lender', '放贷'] : disclosureFields.concat(feeFields));
    const status = temporalStatus(id, facts, asOf, ids);
    if (status) temporal.set(id, status);
  }

  const output: RuleResult[] = [];
  // 只有“明示表是否提供/是否完整未知”才算缺件；明示表给了但缺年化数值，属于实质待核。
  const disclosureDocUnknown = facts.disclosure.present === null || facts.disclosure.items_complete === null;
  const push = (id: string, status: RuleResult['status'], reason: string, action: string, fields = disclosureFields,
    pendingGroup?: RuleResult['pending_group']) => {
    const dated=temporal.get(id);
    // A known false constituent cannot become a suspected issue merely because
    // another (irrelevant) input, such as the start date, remains unknown.
    const decisive=status==='not_applicable' || status==='not_triggered'&&dated?.status!=='not_applicable';
    output.push(!decisive&&dated ? dated : result(id,status,reason,action,evidenceIds(evidence,fields),pendingGroup));
  };

  // 合同约定“另行签署协议”但本次材料未载明金额的正常费用：不阻断核算，但必须算作披露缺项。
  // 金额一经补填（amount 非空）就不再是“未载明”，否则会把已核实的费用继续报成缺项。
  const externalUnspecified = facts.fees.filter(fee => fee.contingent === false
    && fee.pricing_status === 'external_unspecified' && fee.amount === null);
  const externalNames = externalUnspecified.slice(0, 3).map(fee => fee.name).join('、');

  // R01 的红色命中只能是“有证据确认明示表缺失或漏项”。明示表已提供且未见缺项时，
  // 仅存在另签协议的未载明费用只能转实质待核，不能凭收费方式反推明示表缺项。
  push('R01', facts.disclosure.present === false || facts.disclosure.items_complete === false
    ? 'triggered'
    : externalUnspecified.length
      ? 'insufficient_data'
      : facts.disclosure.present === true && facts.disclosure.items_complete === true
        ? 'not_triggered'
        : 'insufficient_data',
  facts.disclosure.present === false || facts.disclosure.items_complete === false
    ? '现有事实明确显示综合融资成本明示表缺失或项目不完整。'
    : externalUnspecified.length
      ? `现有材料中有 ${externalUnspecified.length} 项已约定收费（${externalNames}）只指向另行签署的协议、本次未载明收费标准；需结合《综合融资成本明示表》核实是否已列明该项标准。`
      : facts.disclosure.present === true && facts.disclosure.items_complete === true
        ? '现有事实标记明示表存在且项目完整；本规则未发现明确缺项。'
        : '明示表是否存在或项目是否完整未知，不能据此视为合规。',
  '核对明示表是否列明本金、各息费项目、收取方式、标准、主体及年化综合成本。', disclosureFields,
  externalUnspecified.length ? 'substantive' : disclosureDocUnknown ? 'missing_disclosure_doc' : 'substantive');

  const comparison = resultValue?.calculation.comparison;
  const status = comparisonStatus(comparison);
  const assumed = status === 'provisional';
  const invariantBound = comparison?.method_basis === 'method_invariant_bound';
  const exceeds = status === 'complete' ? comparison?.exceeds_tolerance : null;
  // 有未载明金额的正常费用时，重算只覆盖已知现金流：既不能说“一致”，也不能说“已确认差异”。
  const excludedUnspecifiedNames = (resultValue?.excluded_unspecified_fees?.length
    ? resultValue.excluded_unspecified_fees.map(fee => fee.name)
    : externalUnspecified.map(fee => fee.name)).filter(Boolean).slice(0, 3);
  const hasExcludedUnspecified = (resultValue?.excluded_unspecified_fees?.length ?? 0) > 0 || externalUnspecified.length > 0;
  const evaluatedNames = evaluatedMethodNames(comparison, resultValue?.calculation).join('、');
  if (hasExcludedUnspecified) {
    push('R02', 'insufficient_data',
      `合同另有未载明金额的正常费用（${excludedUnspecifiedNames.join('、')}）未纳入重算，当前结果仅反映已知现金流的成本下限；年化是否存在差异需补齐该费用标准后再判定。`,
      '索取另行签署的收费协议，补齐收费标准与收取方式后重新核对年化。', disclosureFields, 'substantive');
  } else {
    push('R02', exceeds === true ? 'triggered' : exceeds === false ? 'not_triggered' : 'insufficient_data',
      invariantBound && exceeds === true
        ? `在已重算的${evaluatedNames || '多个'}口径中，即使按最保守一端仍与标注相差超过项目容差（原披露口径仍建议核实）。`
        : assumed && comparison?.exceeds_tolerance === true
          ? '按单利推定的重算差额超过项目容差；原披露口径未确认，须核实后才能判断是否真正存在差异。'
          : assumed && comparison?.exceeds_tolerance === false
            ? '按单利推定的重算差额未超过项目容差；原披露口径仍需确认。'
            : exceeds === true
              ? '同口径自算值与标注值的差异超过本项目设置的容差；该阈值不是违法认定标准。'
              : exceeds === false
                ? '同口径重算值与披露值的差异未超过本项目设置的容差。'
                : (() => {
                  const hint = comparison && resultValue ? unsupportedDisclosureHint({ ...comparison,
                    nominal_apr: resultValue.calculation.nominal_apr, effective_apr: resultValue.calculation.effective_apr,
                    xirr_apr: resultValue.calculation.xirr_apr }) : null;
                  if (hint) return hint;
                  if (comparison?.unavailable_reason === 'unconfirmed_disclosed_method' && evaluatedNames) {
                    return `本次仅重算出${evaluatedNames}，披露口径待确认，暂不能判断差异。`;
                  }
                  return comparison?.unavailable_reason ? unavailableComparisonLabels[comparison.unavailable_reason] + '，暂不能判断差异。'
                    : '缺少完整的同口径比较结果，暂不能判断差异。';
                })(),
      '核实实际到账和还款安排，并明确明示表采用的年化口径。', disclosureFields, 'substantive');
  }

  const normalFees = facts.fees.filter((fee) => fee.contingent === false);
  const undisclosedNormal = normalFees.filter((fee) => fee.in_disclosure === false);
  const unknownNormalDisclosure = facts.fees.some(fee => fee.contingent === null) || normalFees.some((fee) => fee.in_disclosure === null);
  // R03 的禁止性构成要件是“已确认未列入明示表”。只有 in_disclosure === false 才算确认；
  // 只在另签协议中定价、明示表情况未确认的费用，只能转实质待核，不能直接判红。
  push('R03', undisclosedNormal.length
    ? 'triggered'
    : externalUnspecified.length || unknownNormalDisclosure || facts.disclosure.items_complete !== true
      ? 'insufficient_data'
      : 'not_triggered',
  undisclosedNormal.length
    ? `已确认 ${undisclosedNormal.length} 项正常履约费用未列入明示表。`
    : externalUnspecified.length
      ? externalUnspecified.every(fee => fee.in_disclosure === true)
        ? `明示表已列 ${externalUnspecified.length} 项正常履约费用，但收费标准只在另行签署的协议中约定，本次材料未载明，需索取该协议核对。`
        : `有 ${externalUnspecified.length} 项正常履约费用只在另行签署的协议中约定，本次材料未载明其金额或标准，需核对明示表是否列明该项及收费标准。`
      : unknownNormalDisclosure || facts.disclosure.items_complete !== true
        ? '正常履约费用的披露情况或费用清单完整性未知。'
        : '已知正常履约费用均列入明示表，或明示项目完整且未发现缺项。',
  '逐项核对利息、分期费及其他正常履约费用的披露。', feeFields.concat(disclosureFields),
  externalUnspecified.length ? 'substantive' : disclosureDocUnknown ? 'missing_disclosure_doc' : 'substantive');

  const enhancementFees = normalFees.filter((fee) => fee.payee_type === 'guarantor' || /增信|担保/.test(fee.name));
  const omittedEnhancement = enhancementFees.filter((fee) => fee.included_in_disclosed_cost === false);
  const unknownEnhancement = facts.fees.some(fee => fee.contingent === null) || enhancementFees.some((fee) => fee.included_in_disclosed_cost === null);
  // 只在另行签署协议中定价的增信费用：已确认计入披露成本就不再是问题；只有尚未确认才转实质待核。
  const externalEnhancement = externalUnspecified.filter(fee =>
    (fee.payee_type === 'guarantor' || /增信|担保|保证保险/.test(fee.name)) && fee.included_in_disclosed_cost !== true);
  push('R04', omittedEnhancement.length
    ? 'triggered'
    : externalEnhancement.length || unknownEnhancement || facts.disclosure.items_complete !== true
      ? 'insufficient_data'
      : 'not_triggered',
  omittedEnhancement.length
    ? `已确认 ${omittedEnhancement.length} 项正常增信费用未计入披露的综合融资成本。`
    : externalEnhancement.length
      ? `已确认 ${externalEnhancement.length} 项增信费用只在另行签署的协议中约定，本次材料未载明其金额或标准，是否计入披露的综合融资成本待核实。`
      : unknownEnhancement || facts.disclosure.items_complete !== true
        ? '是否存在或是否计入正常增信费用未知。'
        : '已知正常增信费用均已计入，或完整披露事实未显示该项缺失。',
  '核对担保、保证保险等正常增信费用是否纳入综合融资成本计算。', feeFields.concat(disclosureFields),
  externalEnhancement.length ? 'substantive' : disclosureDocUnknown ? 'missing_disclosure_doc' : 'substantive');

  // A known platform fee does not cease to be a fee because its amount or
  // disclosure status is unknown. An explicitly zero amount is not a charge.
  const directPlatformFees = normalFees.filter((fee) => fee.payee_type === 'platform' && (fee.amount === null || /[1-9]/.test(fee.amount)));
  const platformOrThirdPartyClue = normalFees.some((fee) => fee.payee_type === 'platform' || fee.payee_type === 'guarantor');
  if (!['bank', 'consumer_finance'].includes(facts.lender.type)) {
    push('R05', facts.lender.type === 'unknown' ? 'insufficient_data' : 'not_applicable',
      facts.lender.type === 'unknown' ? '放贷主体类型未知，且字段不足以确认是否属于互联网助贷。' : '当前类型无法确认属于该通知适用或参照执行的主体范围。',
      '核实放贷主体及业务合作模式后再判断平台收费规则。', feeFields, 'substantive');
  } else if (facts.lender.internet_assisted === false) {
    push('R05', 'not_applicable', '已确认不属于商业银行互联网助贷业务。', '按实际业务模式核实其他收费要求。', feeFields);
  } else if (facts.lender.internet_assisted === true && directPlatformFees.length) {
    push('R05', 'triggered', '已确认属于商业银行互联网助贷业务，且存在平台向借款人直接收取的正常履约收费项目；收费金额和是否列在明示表中分别核对。', '向贷款人核实平台收费安排及费用收取依据。', feeFields);
  } else if (facts.lender.internet_assisted === true && facts.disclosure.items_complete === true && facts.fees.every(fee => fee.contingent === true || fee.contingent === false && fee.payee_type !== 'unknown')) {
    push('R05', 'not_triggered', '已确认的完整费用清单未显示平台直接收费。', '保留费用清单和实际扣款记录。', feeFields);
  } else if (directPlatformFees.length) {
    push('R05', 'insufficient_data', '发现平台收款的正常费用，但当前事实不能证明该贷款属于商业银行互联网助贷业务；不据此断言违规。', '核实业务是否属于商业银行互联网助贷，并核对平台收费主体与资金流。', feeFields, 'substantive');
  } else if (facts.lender.type === 'bank' && facts.lender.internet_assisted === null && !platformOrThirdPartyClue) {
    // 银行直贷、材料中没有任何平台或第三方收款线索：这是“本次材料未覆盖”，
    // 不该和“已露出疑点但缺证据”并列刷屏。
    push('R05', 'insufficient_data', '银行直贷材料中未见平台或第三方收款线索，本次材料未覆盖该类收费。', '如合同另有平台或第三方收费，请补充相关协议后再核对。', feeFields, 'not_covered');
  } else {
    push('R05', 'insufficient_data', '当前字段不能确认商业银行互联网助贷业务适用性，也不能排除平台直接收费。', '核实业务模式及平台是否向借款人直接收取息费。', feeFields, 'substantive');
  }

  const studentConditions = [facts.lender.type === 'microloan', facts.borrower.is_student === true, facts.lender.internet_consumer_loan === true];
  const studentHasFalse = facts.lender.type !== 'unknown' && facts.lender.type !== 'microloan'
    || facts.borrower.is_student === false || facts.lender.internet_consumer_loan === false;
  const onlineClue = facts.lender.internet_consumer_loan === null && evidence.some(item =>
    /(?:internet_consumer_loan|loan|lender|贷款|借款)/i.test(item.field) && /线上|在线|网络申请|互联网|\bAPP\b/i.test(item.quote)
    && !/(?:未|不|非|没有|禁止)(?:通过|使用|采用|在线|线上|互联网|网络|APP)/i.test(item.quote));
  push('R06', studentHasFalse ? 'not_triggered' : studentConditions.every(Boolean) ? 'triggered' : 'insufficient_data',
    studentHasFalse
      ? '小额贷款公司、在校学生、互联网消费贷款三个条件至少一个已明确不成立。'
      : studentConditions.every(Boolean)
        ? '三个条件均明确为真：放贷主体为小额贷款公司、借款人为在校学生、贷款为互联网消费贷款。'
        : onlineClue
          ? '材料存在线上或互联网办理线索，但仍需核实其是否为互联网消费贷款；三项条件未全部确认。'
          : '三项适用条件中至少一项未知；不得把未知条件当作成立或不成立。',
    '核实放贷主体、在校身份及贷款产品属性；该提示不替代个案法律判断。', ['学生', 'student', '放贷', '贷款', 'lender', 'loan'], 'substantive');

  push('R07', facts.borrower.is_student === false ? 'not_applicable' : facts.borrower.is_student === null ? 'insufficient_data' : facts.lender.licensed === false ? 'triggered' : facts.lender.licensed === true ? 'not_triggered' : 'insufficient_data',
    facts.borrower.is_student===false?'已确认借款人不是在校学生，不套用本条针对大学生信贷服务的资质核查。':facts.borrower.is_student===null?'借款人是否为在校学生未知，无法判断本条资质核查的适用性。':facts.lender.licensed === false
    ? '用户确认的信息将主体资质标记为否，命中本项核查条件；本系统未据此完成官方资质核验或作出违法结论。'
      : facts.lender.licensed === true
        ? '用户确认的信息将主体资质标记为是；本系统未进行牌照联网核验。'
        : '主体资质未知；未查到公开信息不能等同于未获批准，不据此认定存在资质问题。',
    '通过监管部门官方渠道核验主体名称、业务范围及适用许可。', ['资质', 'licensed', '放贷', 'lender'], 'substantive');

  const purpose = facts.borrower.purpose.toLowerCase();
  const targetPurpose = /培训|教育|求职|就业|美容|医美|整形/.test(purpose);
  const directThirdParty = facts.funds_to === 'training_provider' || facts.funds_to === 'third_party';
  push('R08', targetPurpose && directThirdParty
    ? 'triggered'
    : targetPurpose && facts.funds_to === 'unknown' || purpose === 'unknown'
      ? 'insufficient_data'
      : !targetPurpose ? 'not_applicable' : 'not_triggered',
  targetPurpose && directThirdParty
    ? '用途涉及培训、求职或美容，且资金流向服务提供方或其他第三方；仅作风险提示，不作违法判断。'
    : targetPurpose && facts.funds_to === 'unknown' || purpose === 'unknown'
      ? '用途或资金去向信息不足，无法判断场景特征。'
      : !targetPurpose ? '未识别到培训、求职或美容类用途特征。' : '虽识别到相关用途，但现有事实显示资金未直接支付给第三方。',
  '核实合同用途、资金支付路径及实际服务；该场景提示的官方依据待核实。', ['用途', 'purpose', '资金', 'funds'], 'substantive');

  const matchingPhrases = facts.marketing_phrases.filter((phrase) => marketingPatterns.some((pattern) => pattern.test(phrase)));
  const marketingMaterial = facts.marketing_phrases.length > 0 || evidenceIds(evidence, ['营销', 'marketing']).length > 0;
  push('R09', matchingPhrases.length ? 'triggered' : marketingMaterial ? 'not_triggered' : 'not_applicable',
    matchingPhrases.length
      ? `营销文本命中需人工核验的绝对化或低门槛话术（${matchingPhrases.length} 项）；仅作蓝色提示，不作违法判断。`
      : marketingMaterial
        ? '已提供营销文本，未命中当前确定性提示词；这不代表营销内容整体合规。'
        : '本次未提供营销宣传页面或话术材料，未纳入话术核查。',
    marketingMaterial
      ? '人工核对原始营销页面、适用对象和宣传上下文，注意核实实际综合年化成本与费用明细。'
      : '如后续拿到营销页面、宣传截图或话术，再补充核查。',
    ['营销', 'marketing'], marketingMaterial ? 'substantive' : undefined);

  const contingentFees = facts.fees.filter((fee) => fee.contingent === true);
  push('R10', facts.disclosure.contingent_disclosed === false
    ? 'triggered'
    : facts.disclosure.contingent_disclosed === true
      ? 'not_triggered'
      : contingentFees.length
        ? 'insufficient_data'
        : 'insufficient_data',
  facts.disclosure.contingent_disclosed === false
    ? '当前事实标记或有成本未披露；完整明示表没有或有成本行时也按此默认，请核对材料。'
    : facts.disclosure.contingent_disclosed === true
      ? '事实标记或有成本披露完整；本规则未发现明确缺失。'
      : '或有成本披露情况未知；或有费用不作为正常履约费用触发红色费用提示。',
  '逐项核对正常还款之外、满足合同约定条件时才产生的或有成本、收取标准及收取主体。', feeFields.concat(disclosureFields),
  disclosureDocUnknown && !contingentFees.length ? 'missing_disclosure_doc' : 'substantive');

  return output;
}
