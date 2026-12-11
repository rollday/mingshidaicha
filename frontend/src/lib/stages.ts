/**
 * 处理阶段的中文名：上传页的加载提示和处理记录面板共用一份。
 * 每个阶段有短名（“上传材料”）和进行时（“正在上传材料”）两种写法。
 */
const STAGES: Record<string, readonly [short: string, doing: string]> = {
  upload: ['上传材料', '正在上传材料'],
  parse_pdf: ['读取 PDF 文本', '正在读取 PDF'],
  read_images: ['识别图片内容', '正在读取页面图像'],
  extract_case: ['抽取并对齐事实', '正在提取材料信息'],
  prepare_review: ['准备核对信息', '正在准备信息核对'],
  calculate: ['生成现金流并核算', '正在计算借款成本'],
  check_rules: ['对照检查项', '正在检查规则'],
  write_report: ['撰写报告', '正在整理报告'],
  search_sources: ['检索公开来源', '正在检索公开来源'],
  search_license: ['检索许可与机构信息', '正在检索许可与机构信息'],
  search_registry: ['检索企业登记信息', '正在检索企业登记信息'],
  search_penalty: ['检索监管处罚信息', '正在检索监管处罚信息'],
  read_official_source: ['读取公开来源', '正在读取公开来源'],
};

/** 短名，用于“上传材料…”这类标题。 */
export function stageShortName(stage: string): string {
  return STAGES[stage]?.[0] ?? '处理材料';
}

/** 进行时，用于工具栏状态；未知阶段直接显示原始阶段名，方便排查。 */
export function stageName(stage: string): string {
  return STAGES[stage]?.[1] ?? stage;
}
