/**
 * 前端专用的业务事实校验：零依赖，字段、枚举、范围与 src/domain.ts 的 caseFactsSchema 对齐。
 *
 * 为什么不用 zod：确认页原来运行期 import 服务端 schema，把整个 zod（约 140 kB）拖进了
 * 前端包。这里只做“确认页提交前把关 + 完整 JSON 应用”这一件事，规则由单测与 schema 对齐。
 * 若服务端字段有变更，两边要一起改：tests/validate-facts.test.ts 会对比同一批输入。
 */
import type { CaseFacts } from '../types/audit.ts';

export type FactsIssue = { path: string[]; message: string };
export type FactsValidation =
  | { success: true; data: CaseFacts }
  | { success: false; error: { issues: FactsIssue[] } };

class FactsError extends Error {
  readonly path: string[];
  constructor(path: string[], message: string) {
    super(message);
    this.path = path;
  }
}

function fail(path: string[], message: string): never {
  throw new FactsError(path, message);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** 严格对象：拒绝多余键，缺字段交给各字段默认值处理。 */
function strict(value: unknown, path: string[], keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) fail(path, '必须是对象');
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) fail([...path, key], '不认识的字段');
  }
  return value;
}

function text(value: unknown, path: string[], max: number, min = 0): string {
  if (typeof value !== 'string') fail(path, '必须是文字');
  if ((value as string).length > max) fail(path, `不能超过 ${max} 个字`);
  if ((value as string).length < min) fail(path, '不能为空');
  return value as string;
}

function decimalString(value: unknown, path: string[]): string {
  if (typeof value !== 'string') fail(path, '金额和利率必须是字符串');
  if ((value as string).length > 80) fail(path, '数字太长');
  if (!/^\d+(?:\.\d+)?$/.test(value as string)) fail(path, '必须是非负十进制字符串，例如 "10000" 或 "0.12"');
  return value as string;
}

const nullableMoney = (value: unknown, path: string[]): string | null =>
  value === undefined || value === null ? null : decimalString(value, path);

const nullableBool = (value: unknown, path: string[]): boolean | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') fail(path, '只能是 true、false 或留空');
  return value;
};

const nullableInt = (value: unknown, path: string[], min: number, max: number): number | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value)) fail(path, '必须是整数');
  if ((value as number) < min || (value as number) > max) fail(path, `必须在 ${min} 到 ${max} 之间`);
  return value as number;
};

const int = (value: unknown, path: string[], min: number, max: number): number => {
  const parsed = nullableInt(value, path, min, max);
  if (parsed === null) fail(path, '不能为空');
  return parsed as number;
};

function oneOf<T extends string>(value: unknown, path: string[], allowed: readonly T[], fallback?: T): T {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || !allowed.includes(value as T)) fail(path, `只能是 ${allowed.join(' / ')}`);
  return value as T;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** 必填日期：服务端 repayments[].date 是 optional 而非 nullable，null 会被拒。 */
function dateString(value: unknown, path: string[]): string {
  if (typeof value !== 'string' || !DATE.test(value)) fail(path, '日期必须是 YYYY-MM-DD');
  return value;
}
const nullableDate = (value: unknown, path: string[]): string | null =>
  value === undefined || value === null ? null : dateString(value, path);

const LENDER_TYPES = ['bank', 'consumer_finance', 'microloan', 'platform', 'other', 'unknown'] as const;
const REPAY_METHODS = ['equal_installment', 'equal_principal', 'interest_only', 'bullet', 'schedule', 'unknown'] as const;
const FEE_TIMINGS = ['upfront', 'per_period', 'at_maturity', 'specific_period', 'unknown'] as const;
const PAYEE_TYPES = ['lender', 'platform', 'guarantor', 'other', 'unknown'] as const;
const QUOTED_METHODS = ['nominal', 'effective', 'simple', 'xirr', 'unknown'] as const;
const FUNDS_TO = ['borrower', 'training_provider', 'third_party', 'unknown'] as const;
const PRICING_STATUS = ['stated', 'external_unspecified', 'unknown'] as const;

const BORROWER_KEYS = ['is_student', 'purpose'] as const;
const LENDER_KEYS = ['name', 'type', 'licensed', 'internet_consumer_loan', 'internet_assisted'] as const;
const LOAN_KEYS = ['principal', 'disbursed', 'term_periods', 'periods_per_year', 'repay_method', 'period_payment', 'nominal_apr', 'start_date'] as const;
const REPAYMENT_KEYS = ['amount', 'period', 'date'] as const;
const FEE_KEYS = ['id', 'name', 'amount', 'timing', 'period', 'payee', 'payee_type', 'in_disclosure', 'included_in_cashflows', 'included_in_disclosed_cost', 'contingent', 'pricing_status'] as const;
const DISCLOSURE_KEYS = ['present', 'quoted_apr', 'quoted_method', 'items_complete', 'contingent_disclosed'] as const;
const ROOT_KEYS = ['borrower', 'lender', 'loan', 'repayments', 'fees', 'disclosure', 'funds_to', 'marketing_phrases'] as const;

function array(value: unknown, path: string[], max: number): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(path, '必须是数组');
  if ((value as unknown[]).length > max) fail(path, `最多 ${max} 项`);
  return value as unknown[];
}

function build(raw: Record<string, unknown>): CaseFacts {
  const borrowerRaw = raw.borrower === undefined
    ? {}
    : strict(raw.borrower, ['borrower'], BORROWER_KEYS);
  const borrower = {
    is_student: nullableBool(borrowerRaw.is_student, ['borrower', 'is_student']),
    purpose: borrowerRaw.purpose === undefined ? 'unknown' : text(borrowerRaw.purpose, ['borrower', 'purpose'], 300),
  };

  const lenderRaw = raw.lender === undefined ? {} : strict(raw.lender, ['lender'], LENDER_KEYS);
  const lender = {
    name: lenderRaw.name === undefined || lenderRaw.name === null ? null : text(lenderRaw.name, ['lender', 'name'], 300),
    type: oneOf(lenderRaw.type, ['lender', 'type'], LENDER_TYPES, 'unknown'),
    licensed: nullableBool(lenderRaw.licensed, ['lender', 'licensed']),
    internet_consumer_loan: nullableBool(lenderRaw.internet_consumer_loan, ['lender', 'internet_consumer_loan']),
    internet_assisted: nullableBool(lenderRaw.internet_assisted, ['lender', 'internet_assisted']),
  };

  const loanRaw = raw.loan === undefined ? {} : strict(raw.loan, ['loan'], LOAN_KEYS);
  const loan = {
    principal: nullableMoney(loanRaw.principal, ['loan', 'principal']),
    disbursed: nullableMoney(loanRaw.disbursed, ['loan', 'disbursed']),
    term_periods: nullableInt(loanRaw.term_periods, ['loan', 'term_periods'], 1, 600),
    periods_per_year: loanRaw.periods_per_year === undefined ? 12 : int(loanRaw.periods_per_year, ['loan', 'periods_per_year'], 1, 366),
    repay_method: oneOf(loanRaw.repay_method, ['loan', 'repay_method'], REPAY_METHODS, 'unknown'),
    period_payment: nullableMoney(loanRaw.period_payment, ['loan', 'period_payment']),
    nominal_apr: nullableMoney(loanRaw.nominal_apr, ['loan', 'nominal_apr']),
    start_date: nullableDate(loanRaw.start_date, ['loan', 'start_date']),
  };

  const repayments = array(raw.repayments, ['repayments'], 600).map((item, index) => {
    const path = ['repayments', String(index)];
    const entry = strict(item, path, REPAYMENT_KEYS);
    return {
      amount: decimalString(entry.amount, [...path, 'amount']),
      ...(entry.period === undefined ? {} : { period: int(entry.period, [...path, 'period'], 1, 12000) }),
      ...(entry.date === undefined ? {} : { date: dateString(entry.date, [...path, 'date']) }),
    };
  });

  const fees = array(raw.fees, ['fees'], 50).map((item, index) => {
    const path = ['fees', String(index)];
    const entry = strict(item, path, FEE_KEYS);
    const amount = nullableMoney(entry.amount, [...path, 'amount']);
    const pricing = entry.pricing_status === undefined
      ? {}
      : { pricing_status: oneOf(entry.pricing_status, [...path, 'pricing_status'], PRICING_STATUS) };
    return {
      id: text(entry.id, [...path, 'id'], 80, 1),
      name: text(entry.name, [...path, 'name'], 300),
      amount,
      timing: oneOf(entry.timing, [...path, 'timing'], FEE_TIMINGS, 'unknown'),
      period: nullableInt(entry.period, [...path, 'period'], 0, 600),
      payee: entry.payee === undefined || entry.payee === null ? null : text(entry.payee, [...path, 'payee'], 300),
      payee_type: oneOf(entry.payee_type, [...path, 'payee_type'], PAYEE_TYPES, 'unknown'),
      in_disclosure: nullableBool(entry.in_disclosure, [...path, 'in_disclosure']),
      included_in_cashflows: nullableBool(entry.included_in_cashflows, [...path, 'included_in_cashflows']),
      included_in_disclosed_cost: nullableBool(entry.included_in_disclosed_cost, [...path, 'included_in_disclosed_cost']),
      contingent: nullableBool(entry.contingent, [...path, 'contingent']),
      ...pricing,
    };
  });

  const disclosureRaw = raw.disclosure === undefined ? {} : strict(raw.disclosure, ['disclosure'], DISCLOSURE_KEYS);
  const disclosure = {
    present: nullableBool(disclosureRaw.present, ['disclosure', 'present']),
    quoted_apr: nullableMoney(disclosureRaw.quoted_apr, ['disclosure', 'quoted_apr']),
    quoted_method: oneOf(disclosureRaw.quoted_method, ['disclosure', 'quoted_method'], QUOTED_METHODS, 'unknown'),
    items_complete: nullableBool(disclosureRaw.items_complete, ['disclosure', 'items_complete']),
    contingent_disclosed: nullableBool(disclosureRaw.contingent_disclosed, ['disclosure', 'contingent_disclosed']),
  };

  const marketing = array(raw.marketing_phrases, ['marketing_phrases'], 30)
    .map((phrase, index) => text(phrase, ['marketing_phrases', String(index)], 300));

  return {
    borrower, lender, loan, repayments, fees, disclosure,
    funds_to: oneOf(raw.funds_to, ['funds_to'], FUNDS_TO, 'unknown'),
    marketing_phrases: marketing,
  } as CaseFacts;
}

/** 与服务端 caseFactsSchema 同语义：缺省补默认值、拒绝多余键、非法金额给出中文原因。 */
export function validateCaseFacts(input: unknown): FactsValidation {
  try {
    if (!isRecord(input)) fail([], '整体必须是 JSON 对象');
    return { success: true, data: build(strict(input, [], ROOT_KEYS)) };
  } catch (caught) {
    if (caught instanceof FactsError) {
      return { success: false, error: { issues: [{ path: caught.path, message: caught.message }] } };
    }
    throw caught;
  }
}
