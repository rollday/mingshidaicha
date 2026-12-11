"""Render the existing structured audit report as a Chinese PDF in memory."""

from __future__ import annotations

import base64
from datetime import datetime, timedelta, timezone
import io
import json
import re
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.units import mm
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import HRFlowable, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

try:
    from .pdf_tools import PdfError
except ImportError:  # Support direct execution from the python directory.
    from pdf_tools import PdfError


_FONT_PATH = Path("/usr/share/fonts/truetype/arphic/uming.ttc")
# Windows hosts have no arphic package; a system CJK TrueType face keeps the
# embedded-font guarantee without adding a dependency.
_PLATFORM_FONT_PATHS = (
    Path("C:/Windows/Fonts/msyh.ttc"),
    Path("C:/Windows/Fonts/simhei.ttf"),
    Path("C:/Windows/Fonts/simsun.ttc"),
    Path("/System/Library/Fonts/STHeiti Light.ttc"),
)
_REGULAR = "Arphic-UMing"
_BOLD = _REGULAR
_FONTS_READY = False
_INK = colors.HexColor("#111A24")
_MUTED = colors.HexColor("#3A4656")
_LINE = colors.HexColor("#8A948F")
_PALE = colors.HexColor("#F3F6F9")
_BLUE = colors.HexColor("#285F91")

_METHODS = {
    "nominal": "名义年化",
    "effective": "复利年化",
    "simple": "单利年化",
    "xirr": "按实际日期年化",
    "unknown": "口径待确认",
}
_LENDER_TYPES = {
    "bank": "银行",
    "consumer_finance": "消费金融公司",
    "microloan": "小额贷款公司",
    "platform": "平台",
    "other": "其他",
    "unknown": "类型待确认",
}
_REPAY_METHODS = {
    "equal_installment": "等额本息",
    "equal_principal": "等额本金",
    "interest_only": "先息后本",
    "bullet": "到期一次还本付息",
    "schedule": "按还款计划",
    "unknown": "方式待确认",
}
_FEE_TIMING = {
    "upfront": "放款前/放款时",
    "per_period": "每期",
    "at_maturity": "到期时",
    "specific_period": "指定期次",
    "unknown": "时间待确认",
}
_PAYEE_TYPES = {
    "lender": "放贷方",
    "platform": "平台",
    "guarantor": "担保方",
    "other": "其他主体",
    "unknown": "主体待确认",
}
_RULE_NATURE = {"prohibited": "禁止性核查", "disclosure": "披露核查", "advisory": "阅读提示"}
_RULE_STATUS = {
    "triggered": "已命中",
    "not_triggered": "未命中",
    "insufficient_data": "信息不足",
    "not_applicable": "不适用",
}
# 待核实项的成因分层，与前端 RuleList 使用同一套说法。
_PENDING_GROUPS = {
    "substantive": "实质待核",
    "missing_disclosure_doc": "需补传明示表",
    "not_covered": "本次材料未覆盖",
}
_SOURCE_CATEGORIES = {
    "license": "许可与持牌名单线索",
    "registry": "企业登记公开页面",
    "penalty": "监管处罚公开页面",
}
_SOURCE_STATUS = {
    "sources_found": "检索到公开页面",
    "no_indexed_results": "未检索到相关索引页面",
    "unavailable": "本次检索未完成",
}
# 更正记录必须用中文讲清“改的是哪一项”，不能直接暴露 loan.disbursed 这类内部路径。
_FIELD_LABELS = {
    "loan.principal": "贷款本金",
    "loan.disbursed": "实际到账金额",
    "loan.start_date": "放款日期",
    "loan.period_payment": "每期还本息",
    "loan.term_periods": "还款期数",
    "loan.periods_per_year": "每年还款期数",
    "loan.nominal_apr": "合同名义年利率",
    "loan.repay_method": "还款方式",
    "disclosure.quoted_apr": "明示表标注年化",
    "disclosure.quoted_method": "明示表年化口径",
    "disclosure.present": "是否提供明示表",
    "disclosure.items_complete": "明示表栏目是否齐全",
    "disclosure.contingent_disclosed": "或有费用是否披露",
    "borrower.is_student": "借款人是否在校学生",
    "borrower.purpose": "借款用途",
    "lender.name": "放贷方名称",
    "lender.type": "放贷方类型",
    "lender.licensed": "是否持牌",
    "lender.internet_consumer_loan": "是否互联网消费贷款",
    "lender.internet_assisted": "是否互联网助贷",
    "funds_to": "资金流向",
    "marketing_phrases": "营销话术",
}
_FEE_FIELD_LABELS = {
    "name": "名称", "amount": "金额", "timing": "发生时间", "payee": "收取主体", "payee_type": "收取主体类型",
    "in_disclosure": "列在明示表", "included_in_cashflows": "是否已含在到账或还款额中",
    "included_in_disclosed_cost": "计入明示年化", "contingent": "或有费用", "period": "指定期次",
    "pricing_status": "金额是否载明",
}
_REPAYMENT_FIELD_LABELS = {"amount": "还款金额", "date": "还款日期", "period": "期次"}
_ENUM_LABELS = {
    "bank": "银行", "consumer_finance": "消费金融公司", "microloan": "小额贷款公司", "platform": "平台",
    "other": "其他", "unknown": "待确认",
    "equal_installment": "等额本息", "equal_principal": "等额本金", "interest_only": "先息后本",
    "bullet": "到期一次还本付息", "schedule": "按还款计划",
    "nominal": "名义年化", "effective": "复利年化", "simple": "单利年化", "xirr": "按实际日期年化",
    "upfront": "放款时收取", "per_period": "每期收取", "at_maturity": "到期收取", "specific_period": "指定期收取",
    "borrower": "借款人", "training_provider": "培训机构", "third_party": "第三方",
    "stated": "已写明金额", "external_unspecified": "另行签署协议、本次未载明",
}
_PREFILL_RULES = {
    "U_NET_NAMED": "原文明示从到账金额中扣除此项费用",
    "P_TOTAL_NAMED": "原文明示每期还款额已经包含此项费用",
    "U_SEPARATE_NAMED": "原文明示此项费用在实际到账之外另收",
    "N_SEPARATE_NAMED": "原文明示此项费用在每期还款之外另收",
    "A1_VERIFIED_ANNUITY": "先按本金、利率和期数独立复核每期本息，再确认此项为额外每期收费",
    "sep-explicit": "原文明示此项费用需要另行支付",
    "separate-explicit": "原文明示此项费用需要另行支付",
    "fee-included-explicit": "原文明示每期还款额已经包含此项费用",
    "net-disbursement": "原文明示已从到账净额中扣除此项费用",
}


def _find_font(system_path: Path, home: Path) -> Path | None:
    user_path = home / ".local/share/fonts/arphic/uming.ttc"
    return next((path for path in (system_path, user_path) if path.is_file()), None)


def _find_platform_font() -> Path | None:
    return next((path for path in _PLATFORM_FONT_PATHS if path.is_file()), None)


def _register_fonts() -> None:
    global _FONTS_READY
    if _FONTS_READY:
        return
    font_path = _find_font(_FONT_PATH, Path.home()) or _find_platform_font()
    if font_path is None:
        raise PdfError("PDF_FONT_MISSING", "缺少简体中文 TrueType 字体，请安装 fonts-arphic-uming 或运行 scripts/setup-pdf-font.sh。")
    try:
        pdfmetrics.registerFont(TTFont(_REGULAR, str(font_path)))
        pdfmetrics.registerFontFamily(_REGULAR, normal=_REGULAR, bold=_BOLD, italic=_REGULAR, boldItalic=_BOLD)
        _FONTS_READY = True
    except Exception as exc:
        raise PdfError("PDF_FONT_INVALID", "简体中文 TrueType 字体无法由 ReportLab 载入。") from exc


def _plain(value: Any, fallback: str = "待确认", maximum: int = 12000) -> str:
    if value is None:
        return fallback
    if isinstance(value, bool):
        text = "是" if value else "否"
    elif isinstance(value, (dict, list)):
        text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    else:
        text = str(value)
    text = "".join(character for character in text if character in "\n\t" or ord(character) >= 32)
    if len(text) > maximum:
        return text[:maximum] + "……（内容已截断）"
    return text or fallback


def _paragraph(value: Any, style: ParagraphStyle, fallback: str = "待确认", maximum: int = 12000) -> Paragraph:
    safe = escape(_plain(value, fallback=fallback, maximum=maximum)).replace("\n", "<br/>")
    return Paragraph(safe, style)


def _number(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    text = _plain(value, fallback="", maximum=100).strip()
    if not re.fullmatch(r"-?\d+(?:\.\d+)?", text):
        return None
    try:
        return Decimal(text)
    except InvalidOperation:
        return None


def _formatted_number(value: Any, places: int = 2, shift: int = 0) -> str:
    number = _number(value)
    if number is None:
        return "待确认"
    quantum = Decimal(1).scaleb(-places)
    try:
        rounded = (number * (Decimal(10) ** shift)).quantize(quantum, rounding=ROUND_HALF_UP)
        if rounded.is_zero():
            rounded = abs(rounded)
        return f"{rounded:,.{places}f}"
    except (InvalidOperation, OverflowError):
        return "待确认"


def _money(value: Any) -> str:
    return "待确认" if value is None else _formatted_number(value) + " 元"


def _percent(value: Any) -> str:
    return "待确认" if value is None else _formatted_number(value, shift=2) + "%"


def _shanghai_zone() -> Any:
    """IANA zone when the host ships tzdata; 中国无夏令时，固定 +08:00 等价。"""
    try:
        return ZoneInfo("Asia/Shanghai")
    except Exception:
        return timezone(timedelta(hours=8))


def _timestamp(value: Any) -> str:
    text = _plain(value, fallback="时间待确认", maximum=100)
    try:
        zone = _shanghai_zone()
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=zone)
        return parsed.astimezone(zone).strftime("%Y-%m-%d %H:%M")
    except (ValueError, TypeError):
        return text


def _points(value: Any) -> str:
    return "待确认" if value is None else _formatted_number(value) + " 个百分点"


def _tri(value: Any) -> str:
    return "是" if value is True else "否" if value is False else "待确认"


def _styles() -> dict[str, ParagraphStyle]:
    return {
        "title": ParagraphStyle("ReportTitle", fontName=_BOLD, fontSize=21, leading=28, textColor=_INK, spaceAfter=5, wordWrap="CJK"),
        "subtitle": ParagraphStyle("ReportSubtitle", fontName=_REGULAR, fontSize=8.5, leading=12, textColor=_MUTED, spaceAfter=9, wordWrap="CJK"),
        "section": ParagraphStyle("ReportSection", fontName=_BOLD, fontSize=13, leading=18, textColor=_INK, spaceBefore=8, spaceAfter=5, keepWithNext=1, wordWrap="CJK"),
        "subsection": ParagraphStyle("ReportSubsection", fontName=_BOLD, fontSize=10.5, leading=15, textColor=_INK, spaceBefore=5, spaceAfter=3, keepWithNext=1, wordWrap="CJK"),
        "body": ParagraphStyle("ReportBody", fontName=_REGULAR, fontSize=10.5, leading=15.5, textColor=_INK, spaceAfter=5, wordWrap="CJK", splitLongWords=1),
        "small": ParagraphStyle("ReportSmall", fontName=_REGULAR, fontSize=8, leading=11.5, textColor=_MUTED, spaceAfter=3, wordWrap="CJK", splitLongWords=1),
        "label": ParagraphStyle("ReportLabel", fontName=_BOLD, fontSize=9, leading=12.5, textColor=_MUTED, wordWrap="CJK"),
        "value": ParagraphStyle("ReportValue", fontName=_REGULAR, fontSize=9, leading=12.5, textColor=_INK, wordWrap="CJK", splitLongWords=1),
        "table_header": ParagraphStyle("ReportTableHeader", fontName=_BOLD, fontSize=8, leading=10.5, textColor=colors.white, wordWrap="CJK"),
        "callout": ParagraphStyle("ReportCallout", fontName=_REGULAR, fontSize=11, leading=16, textColor=_INK, backColor=_PALE, borderColor=_LINE, borderWidth=0.6, borderPadding=8, spaceAfter=8, wordWrap="CJK", splitLongWords=1),
    }


def _section(story: list[Any], title: str, styles: dict[str, ParagraphStyle]) -> None:
    divider = HRFlowable(width="100%", thickness=0.7, color=_LINE, spaceBefore=0, spaceAfter=7)
    divider.keepWithNext = 1
    story.extend([
        Spacer(1, 4),
        _paragraph(title, styles["section"]),
        divider,
    ])


def _data_table(headers: list[str], rows: list[list[Any]], widths: list[float], styles: dict[str, ParagraphStyle], *, repeat: bool = True) -> Table:
    matrix = [[_paragraph(header, styles["table_header"]) for header in headers]]
    for row in rows:
        matrix.append([cell if isinstance(cell, Paragraph) else _paragraph(cell, styles["value"]) for cell in row])
    table = Table(matrix, colWidths=widths, repeatRows=1 if repeat else 0, hAlign="LEFT", splitByRow=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), _BLUE),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, _PALE]),
        ("GRID", (0, 0), (-1, -1), 0.35, _LINE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    return table


def _method(value: Any) -> str:
    key = _plain(value, fallback="unknown", maximum=40)
    return _METHODS.get(key, "口径待确认")


def _evaluated_names(comparison: dict[str, Any]) -> list[str]:
    """只列本次实际算出来的口径，不把“工具支持的全部口径”说成“都算过”。"""
    keys = comparison.get("evaluated_methods")
    if not isinstance(keys, list):
        return []
    return [_METHODS[key] for key in keys if isinstance(key, str) and key in _METHODS and key != "unknown"]


def _page_ranges(pages: list[Any]) -> str:
    numbers = sorted({int(page) for page in pages if isinstance(page, int)})
    parts: list[str] = []
    start = previous = None
    for page in numbers:
        if start is None:
            start = previous = page
        elif page == previous + 1:
            previous = page
        else:
            parts.append(f"{start}" if start == previous else f"{start}–{previous}")
            start = previous = page
    if start is not None:
        parts.append(f"{start}" if start == previous else f"{start}–{previous}")
    return "、".join(parts)


def _append_facts(story: list[Any], report: dict[str, Any], styles: dict[str, ParagraphStyle]) -> None:
    facts = report.get("facts") if isinstance(report.get("facts"), dict) else {}
    borrower = facts.get("borrower") if isinstance(facts.get("borrower"), dict) else {}
    lender = facts.get("lender") if isinstance(facts.get("lender"), dict) else {}
    loan = facts.get("loan") if isinstance(facts.get("loan"), dict) else {}
    disclosure = facts.get("disclosure") if isinstance(facts.get("disclosure"), dict) else {}
    purpose = _plain(borrower.get("purpose"), maximum=300)
    if purpose == "unknown":
        purpose = "待确认"
    term = loan.get("term_periods")
    term_text = "待确认" if term is None else f"{_plain(term)} 期"
    periods = loan.get("periods_per_year")
    if periods is not None:
        term_text += f"；每年 {_plain(periods)} 期"
    lender_name = _plain(lender.get("name"), maximum=300)
    lender_type = _LENDER_TYPES.get(_plain(lender.get("type"), fallback="unknown", maximum=50), "类型待确认")
    quoted_method = _method(disclosure.get("quoted_method"))
    rows = [
        ("借款用途", purpose),
        ("是否在校学生", _tri(borrower.get("is_student"))),
        ("放贷方", f"{lender_name}（{lender_type}）"),
        ("用户确认的主体信息", f"牌照：{_tri(lender.get('licensed'))}；互联网消费贷款：{_tri(lender.get('internet_consumer_loan'))}；互联网助贷：{_tri(lender.get('internet_assisted'))}"),
        ("借款本金 / 实际到账", f"{_money(loan.get('principal'))} / {_money(loan.get('disbursed'))}"),
        ("还款方式 / 期数", f"{_REPAY_METHODS.get(_plain(loan.get('repay_method'), fallback='unknown', maximum=50), '方式待确认')}；{term_text}"),
        ("单期约定还款", _money(loan.get("period_payment"))),
        ("约定开始日期", _plain(loan.get("start_date"))),
        ("披露年化", f"{_percent(disclosure.get('quoted_apr'))}（{quoted_method}）"),
        ("披露信息状态", f"明示表：{_tri(disclosure.get('present'))}；表格栏目齐全：{_tri(disclosure.get('items_complete'))}；或有费用披露：{_tri(disclosure.get('contingent_disclosed'))}"),
        ("资金流向", {"borrower": "借款人", "training_provider": "培训机构", "third_party": "第三方", "unknown": "待确认"}.get(_plain(facts.get("funds_to"), fallback="unknown", maximum=50), "待确认")),
    ]
    _section(story, "贷款信息与相关主体", styles)
    for label, value in rows:
        safe_label = escape(_plain(label, maximum=300))
        safe_value = escape(_plain(value, maximum=12000))
        story.append(Paragraph(f"<b>{safe_label}：</b>{safe_value}", styles["body"]))


def _append_calculation(story: list[Any], report: dict[str, Any], styles: dict[str, ParagraphStyle], width: float) -> None:
    calculation = report.get("calculation")
    block: list[Any] = []
    _section(block, "成本构成明细", styles)
    if not isinstance(calculation, dict):
        error = report.get("calculation_error") if isinstance(report.get("calculation_error"), dict) else {}
        message = _plain(error.get("message"), fallback="本次材料不足或输入不完整，未生成计算结果。")
        block.append(_paragraph(message, styles["body"], maximum=1600))
        block.append(_paragraph("因此，本报告只列出已确认的事实和规则核查结果。", styles["small"]))
        story.append(KeepTogether(block))
        return

    summary = calculation.get("summary") if isinstance(calculation.get("summary"), dict) else {}
    # 有未载明金额的费用时，总和与年化都只是“仅含已知金额”的下限。
    excluded = calculation.get("excluded_unspecified_fees")
    known_only = isinstance(excluded, list) and bool(excluded)
    suffix = "（仅含已知金额）" if known_only else ""
    totals = [
        ["借款本金", _money(summary.get("principal"))],
        ["实际到账", _money(summary.get("disbursed"))],
        ["还款计划合计（另付费用单列）", _money(summary.get("total_repayment"))],
        ["另付费用合计", _money(summary.get("total_additional_fees"))],
        ["预计实际支付" + suffix, _money(summary.get("total_payment"))],
        ["借款成本（不含归还本金，仅含已知金额）" if known_only else "借款成本（不含归还本金）", _money(summary.get("total_cost"))],
    ]
    block.extend([
        Spacer(1, 7),
        _data_table(["成本项目", "金额"], totals, [width * 0.52, width * 0.48], styles),
        Spacer(1, 5),
        _paragraph("计算沿用报告中的到账、还款和费用现金流口径；已包含在到账或还款金额中的费用不会重复计入。具体费用纳入状态见费用明细。", styles["small"]),
    ])
    story.append(KeepTogether(block))


def _append_key_metrics(story: list[Any], report: dict[str, Any], styles: dict[str, ParagraphStyle], width: float) -> None:
    calculation = report.get("calculation")
    if not isinstance(calculation, dict):
        return
    results = calculation.get("calculation") if isinstance(calculation.get("calculation"), dict) else {}
    comparison = results.get("comparison") if isinstance(results.get("comparison"), dict) else {}
    summary = calculation.get("summary") if isinstance(calculation.get("summary"), dict) else {}
    excluded = calculation.get("excluded_unspecified_fees")
    known_only = isinstance(excluded, list) and bool(excluded)
    suffix = "（仅含已知金额）" if known_only else ""
    evaluated = _evaluated_names(comparison)
    method = _plain(comparison.get("method_label"), fallback=_method(comparison.get("method")), maximum=100)
    if comparison.get("method_basis") == "method_invariant_bound" and evaluated:
        method = f"按已重算口径（{'／'.join(evaluated)}）中最保守一端"
    if comparison.get("method_basis") == "assumed_simple":
        method += "（按单利推定，披露口径待确认）"
    complete = (comparison.get("status") != "unavailable" and
                comparison.get("method_basis") != "unavailable" and
                all(_number(comparison.get(key)) is not None for key in ("quoted_apr", "computed_apr", "gap_pp")) and
                isinstance(comparison.get("exceeds_tolerance"), bool))
    gap = _points(comparison.get("gap_pp"))
    if comparison.get("exceeds_tolerance") is True:
        gap += "，超过比较容差"
    elif comparison.get("exceeds_tolerance") is False:
        gap += "，未超过比较容差"
    tolerance = None
    raw_input = calculation.get("input")
    if isinstance(raw_input, dict):
        tolerance = raw_input.get("comparison_tolerance_pp")
    if tolerance is not None:
        gap += f"（工具门槛 {_points(tolerance)}）"
    if complete:
        recomputed = comparison.get("computed_apr")
    else:
        recomputed = results.get("nominal_apr")
        method = "名义年化"
        if recomputed is None:
            recomputed, method = results.get("xirr_apr"), "按实际日期年化"
        reasons = {
            "missing_disclosed_apr": "材料未提供可比较的综合融资成本年化",
            "unconfirmed_disclosed_method": "披露年化的计算口径待确认",
            "unsupported_cashflow_for_method": "当前现金流未能按披露口径重算",
        }
        reason = comparison.get("unavailable_reason") or (
            "missing_disclosed_apr" if comparison.get("quoted_apr") is None else "unconfirmed_disclosed_method"
        )
        gap = "未完成同口径比较。" + reasons.get(reason, "缺少完整比较结果")
        if reason == "unconfirmed_disclosed_method" and evaluated:
            gap += f"。本次仅重算出{'、'.join(evaluated)}，披露口径待确认"
        if reason == "unsupported_cashflow_for_method" and comparison.get("quoted_apr") is not None:
            alternatives = [label for key, label in (("nominal_apr", "名义年化"), ("effective_apr", "复利年化"), ("xirr_apr", "按实际日期年化"))
                            if _number(results.get(key)) is not None]
            if alternatives:
                gap += "。披露数值可能对应" + "、".join(alternatives) + "口径，请核对披露口径标注；这不是利率标错的认定。"
    if known_only and complete:
        # 仅含已知金额时差额只是成本下限，不能在同一格里既判“超过容差”又说“需补齐后再判”。
        gap = "当前重算仅含已知金额下限（暂不含未载明金额的费用），是否与标注存在差异需补齐收费标准后再判。"
    elif known_only:
        gap = gap.rstrip("。") + "。当前重算仅含已知金额下限（暂不含未载明金额的费用），是否与标注存在差异需补齐收费标准后再判。"
    rows = [
        ["明示年化", f"{_percent(comparison.get('quoted_apr'))}（{_method(comparison.get('disclosed_method'))}）"],
        ["按材料重算", f"{_percent(recomputed)}（{method}）" if recomputed is not None else "暂不可用"],
        ["比较差额", gap],
        ["还款计划合计（另付费用单列）", _money(summary.get("total_repayment"))],
        ["另付费用合计", _money(summary.get("total_additional_fees"))],
        ["预计实际支付" + suffix, _money(summary.get("total_payment"))],
        ["借款成本（不含还本，仅含已知金额）" if known_only else "借款成本（不含还本）", _money(summary.get("total_cost"))],
    ]
    _section(story, "核心数字", styles)
    story.append(_data_table(["项目", "结果"], rows, [width * 0.36, width * 0.64], styles, repeat=False))
    story.append(_paragraph("预计实际支付=还款计划合计+另付费用；借款成本再扣除实际到账，不包含归还本金。比较差额是本工具按已确认材料计算的提示信号；标注“仅含已知金额”时只是成本下限，不代表已确认差异。", styles["small"]))


def _append_other_rates(story: list[Any], report: dict[str, Any], styles: dict[str, ParagraphStyle], width: float) -> None:
    calculation = report.get("calculation")
    if not isinstance(calculation, dict):
        return
    results = calculation.get("calculation") if isinstance(calculation.get("calculation"), dict) else {}
    comparison = results.get("comparison") if isinstance(results.get("comparison"), dict) else {}
    rate_keys = [("nominal", "nominal_apr", "名义年化"), ("effective", "effective_apr", "复利年化"),
                 ("simple", "simple_apr", "单利年化"), ("xirr", "xirr_apr", "按实际日期年化")]
    rates = []
    for method, key, label in rate_keys:
        # The selected comparison is already shown at the start of the report.
        if (comparison.get("method") == method and
                _number(results.get(key)) == _number(comparison.get("computed_apr")) and
                (results.get(key) is not None or comparison.get("computed_apr") is None)):
            continue
        rates.append([label, _percent(results.get(key))])
    if rates:
        _section(story, "其他年化口径", styles)
        story.append(_paragraph("；".join(f"{label} {value}" for label, value in rates) + "。", styles["body"]))


def _fee_accounting(fee: dict[str, Any], excluded: bool = False) -> str:
    if fee.get("contingent") is True:
        return "或有费用，不计入常规成本"
    if fee.get("contingent") is not False:
        return "费用发生条件待确认"
    included = fee.get("included_in_cashflows")
    if included is False:
        if fee.get("pricing_status") == "external_unspecified" and fee.get("amount") is None:
            return "另收，金额未纳入本次核算"
        return "另计入现金流"
    if included is not True:
        return "计入方式待确认"
    if excluded:
        return "约定含在还款中，暂未算入估算金额"
    timing = fee.get("timing")
    if timing == "unknown" or timing is None:
        return "已计入，具体位置待确认"
    if timing == "upfront" or (timing == "specific_period" and fee.get("period") == 0):
        return "已在到账净额中扣除（不重复扣款）"
    return "已含在还款额中（不重复加收）"


def _append_fee_prefills(story: list[Any], report: dict[str, Any], styles: dict[str, ParagraphStyle]) -> None:
    prefills = report.get("fee_prefills")
    if not isinstance(prefills, list) or not prefills:
        return
    _section(story, "初始预填依据", styles)
    story.append(_paragraph("以下记录初始识别时的预填来源；当前计入方式以费用明细为准。贷款或费用信息修改后，请重新核对原文。", styles["small"]))
    facts = report.get("facts", {})
    fees = facts.get("fees", []) if isinstance(facts, dict) else []
    by_id = {str(fee.get("id")): fee for fee in fees if isinstance(fee, dict)}
    evidence = report.get("evidence", [])
    evidence_by_id = {str(item.get("id")): item for item in evidence if isinstance(item, dict)}
    labels = _document_labels(report)
    treatments = {"in_period_payment": "已含在还款额中", "deducted_from_disbursement": "已在到账净额中扣除", "separate_charge": "另计入现金流"}
    seen_quotes: set[tuple[str, Any, str]] = set()
    for prefill in prefills[:200]:
        if not isinstance(prefill, dict):
            continue
        fee_id = str(prefill.get("fee_id", ""))
        fee = by_id.get(fee_id)
        field = str(prefill.get("field", "")).rsplit(".", 1)[-1]
        status = "预填后费用已删除" if fee is None else "按原文预填" if fee.get(field) is prefill.get("value") else "预填后已修改"
        name = _plain(fee.get("name"), maximum=300) if fee else "已删除的费用"
        treatment = treatments.get(prefill.get("treatment"), "计入方式待确认")
        story.append(_paragraph(f"{name} · {status}；初始预填：{treatment}", styles["subsection"], maximum=700))
        rule = _PREFILL_RULES.get(_plain(prefill.get("rule_id"), fallback="", maximum=100), "原文出现明确的费用计入说明")
        story.append(_paragraph(f"识别依据：{rule}；说明：{_plain(prefill.get('reason'), maximum=3000)}", styles["body"], maximum=3300))
        if fee is not None:
            story.append(_paragraph(f"当前计入方式：{_fee_accounting(fee)}", styles["small"]))
        ids = prefill.get("evidence_ids", [])
        linked = [evidence_by_id[str(item)] for item in ids if str(item) in evidence_by_id] if isinstance(ids, list) else []
        shown = 0
        repeated = 0
        for item in linked[:20]:
            page = None if item.get("page") is None else _plain(item.get("page"))
            quote_text = _plain(item.get("quote"), fallback="", maximum=3000)
            key = (_doc_label(labels, item.get("document_id")), page, quote_text.strip())
            if key in seen_quotes:
                repeated += 1
                continue
            seen_quotes.add(key)
            shown += 1
            page_text = "" if page is None else f"，第 {page} 页"
            transcript = "，图像转录，待核对" if item.get("source_type") == "vision_transcript" else ""
            story.append(_paragraph(f"{_doc_label(labels, item.get('document_id'))}{page_text}{transcript} 原文：{quote_text}", styles["small"], maximum=3300))
        if not shown:
            # 同一段原文被两项费用共用时，第二次不再重复排版，但它是已展示过的，
            # 不能报成“摘录不可用”。
            story.append(_paragraph(
                "原文与前面已列出的同一材料摘录相同，见上方。" if repeated else "原文摘录暂不可用，请核对原始材料。",
                styles["small"]))



def _fallback_fee_total(fee: dict[str, Any], facts: dict[str, Any]) -> str:
    """Multiply a confirmed per-period fee by the confirmed term without a ledger.

    Only used when the full calculation is unavailable; the label makes clear
    this is an arithmetic reference, not the reconciled ledger total.
    """
    amount = _number(fee.get("amount"))
    loan = facts.get("loan") if isinstance(facts.get("loan"), dict) else {}
    term = loan.get("term_periods")
    timing = _plain(fee.get("timing"), fallback="unknown", maximum=50)
    if amount is None:
        return "金额待确认"
    if timing == "per_period" and isinstance(term, int) and not isinstance(term, bool) and 1 <= term <= 600:
        total = amount * term
        return f"{_formatted_number(total)} 元（{term} 期 × 单次金额，供参考，未完成对账）"
    if timing in ("upfront", "at_maturity"):
        return f"{_money(fee.get('amount'))}（单次收取，未完成对账）"
    return "计入方式待确认，暂无法合计"

def _append_fees(story: list[Any], report: dict[str, Any], styles: dict[str, ParagraphStyle]) -> None:
    _section(story, "费用明细", styles)
    facts = report.get("facts") if isinstance(report.get("facts"), dict) else {}
    fees = facts.get("fees") if isinstance(facts.get("fees"), list) else []
    if not fees:
        story.append(_paragraph("报告未提供已确认的费用明细。", styles["body"]))
        return
    calculation = report.get("calculation") if isinstance(report.get("calculation"), dict) else {}
    fee_totals = calculation.get("fee_totals") if isinstance(calculation.get("fee_totals"), list) else []
    totals_by_id = {str(item.get("id")): item for item in fee_totals if isinstance(item, dict) and item.get("id") is not None}
    excluded_fees = calculation.get("excluded_unspecified_fees")
    excluded_ids = {str(item.get("id")) for item in excluded_fees if isinstance(item, dict)} if isinstance(excluded_fees, list) else set()
    for fee in fees[:100]:
        if not isinstance(fee, dict):
            continue
        fee_id = str(fee.get("id", ""))
        contingent = fee.get("contingent")
        total = totals_by_id.get(fee_id, {}).get("total")
        external_unspecified = fee.get("pricing_status") == "external_unspecified" and fee.get("amount") is None
        if external_unspecified:
            total_text = "未载明（见关联协议）"
        elif contingent is False and total is not None:
            total_text = _money(total)
        elif contingent is True:
            total_text = "或有费用"
        else:
            total_text = "条件待确认"
        if contingent is False and total is None and not external_unspecified:
            # Deterministic arithmetic from confirmed facts, not a model claim:
            # a fixed per-period amount over a confirmed term has a fixed total.
            total_text = _fallback_fee_total(fee, facts)
        payee_type = _PAYEE_TYPES.get(_plain(fee.get("payee_type"), fallback="unknown", maximum=50), "主体待确认")
        timing = _FEE_TIMING.get(_plain(fee.get("timing"), fallback="unknown", maximum=50), "时间待确认")
        details = f"收取主体：{_plain(fee.get('payee'))}（{payee_type}）；发生时间：{timing}；是否或有：{_tri(contingent)}；明示表：{_tri(fee.get('in_disclosure'))}；当前计入方式：{_fee_accounting(fee, fee_id in excluded_ids)}；已计入明示成本：{_tri(fee.get('included_in_disclosed_cost'))}"
        story.append(_paragraph(
            f"{_plain(fee.get('name'), maximum=300)}：单次金额 {'未载明（见关联协议）' if external_unspecified else _money(fee.get('amount'))}；报告核算合计 {total_text}",
            styles["subsection"],
            maximum=1200,
        ))
        story.append(_paragraph(details, styles["body"], maximum=2400))
    story.append(Spacer(1, 5))
    story.append(_paragraph("或有费用单独列示，不自动计入常规成本合计；是否属于借款成本应结合合同约定、实际支付和适用规则核对。", styles["small"]))


def _append_lender_sources(story: list[Any], report: dict[str, Any], styles: dict[str, ParagraphStyle]) -> None:
    result = report.get("public_source_search")
    if not isinstance(result, dict):
        return
    _section(story, "公开来源检索线索", styles)
    story.append(_paragraph(f"检索名称：{_plain(result.get('name'))}；检索时间：{_plain(result.get('queried_at'))}", styles["small"]))
    categories = result.get("categories") if isinstance(result.get("categories"), list) else []
    official_docs = result.get("official_documents") if isinstance(result.get("official_documents"), dict) else {}
    for category in categories[:20]:
        if not isinstance(category, dict):
            continue
        kind = _plain(category.get("kind"), fallback="", maximum=40)
        label = _SOURCE_CATEGORIES.get(kind, "公开来源")
        status = _SOURCE_STATUS.get(_plain(category.get("status"), fallback="", maximum=50), "状态待确认")
        story.append(_paragraph(f"{label}：{status}", styles["subsection"]))
        for source in (category.get("sources") if isinstance(category.get("sources"), list) else [])[:10]:
            if not isinstance(source, dict):
                continue
            story.append(_paragraph(_plain(source.get("title"), maximum=300), styles["body"]))
            if source.get("url"):
                story.append(_paragraph(f"来源：{_plain(source.get('url'), maximum=2048)}", styles["small"], maximum=2200))
            if source.get("snippet"):
                story.append(_paragraph(_plain(source.get("snippet"), maximum=1800), styles["small"], maximum=2000))
            document = official_docs.get(source.get("url"))
            if isinstance(document, dict):
                story.append(_paragraph(f"官方详情：{_plain(document.get('status'))}；匹配状态：{_plain(document.get('name_match'))}；读取时间：{_plain(document.get('retrieved_at'))}", styles["small"], maximum=500))
    for limitation in (result.get("limitations") if isinstance(result.get("limitations"), list) else [])[:20]:
        story.append(_paragraph(f"检索限制：{_plain(limitation, maximum=1000)}", styles["small"]))
    story.append(_paragraph("公开索引结果仅为核实线索，不构成许可状态判断；未检索到结果不代表没有相关资质或记录。", styles["small"]))


def _append_rules(story: list[Any], report: dict[str, Any], payload: dict[str, Any], styles: dict[str, ParagraphStyle]) -> None:
    _section(story, "依据", styles)
    rules = report.get("rules") if isinstance(report.get("rules"), list) else []
    if not rules:
        story.append(_paragraph("报告中没有规则检查结果。", styles["body"]))
        return
    presentations = payload.get("rule_presentations") if isinstance(payload.get("rule_presentations"), list) else []
    presentation_by_id = {str(item.get("rule_id")): item for item in presentations if isinstance(item, dict) and item.get("rule_id") is not None}
    evidence = report.get("evidence") if isinstance(report.get("evidence"), list) else []
    evidence_by_id = {str(item.get("id")): item for item in evidence if isinstance(item, dict) and item.get("id") is not None}
    active = [rule for rule in rules if isinstance(rule, dict) and rule.get("status") in {"triggered", "insufficient_data"}]
    active.sort(key=lambda rule: (0 if rule.get("status") == "triggered" else 1, str(rule.get("rule_id", ""))))
    inactive = [rule for rule in rules if isinstance(rule, dict) and rule.get("status") in {"not_triggered", "not_applicable"}]
    if inactive:
        not_triggered = sum(1 for rule in inactive if rule.get("status") == "not_triggered")
        not_applicable = sum(1 for rule in inactive if rule.get("status") == "not_applicable")
        story.append(_paragraph(f"另有未命中 {not_triggered} 项、不适用 {not_applicable} 项，未逐项展开。", styles["small"]))
    for rule in active[:300]:
        rule_id = _plain(rule.get("rule_id"), maximum=100)
        presentation = presentation_by_id.get(rule_id, {})
        raw_status = _plain(rule.get("status"), fallback="", maximum=40)
        expected_status = _RULE_STATUS.get(raw_status)
        status = _plain(presentation.get("label"), fallback=expected_status or "状态待确认", maximum=80)
        nature = _plain(presentation.get("natureLabel"), fallback=_RULE_NATURE.get(_plain(rule.get("nature"), fallback="", maximum=40), "核查项目"), maximum=80)
        title = _plain(rule.get("title"), maximum=500)
        group = _plain(rule.get("pending_group"), fallback="", maximum=40)
        group_suffix = f"（{_PENDING_GROUPS[group]}）" if raw_status == "insufficient_data" and group in _PENDING_GROUPS else ""
        story.append(_paragraph(f"{status}{group_suffix}；{nature}；{rule_id} {title}", styles["subsection"]))
        presentation_status = _plain(presentation.get("label"), fallback=expected_status or "状态待确认", maximum=80)
        compact_status = raw_status in {"not_triggered", "not_applicable"} and presentation_status == expected_status
        if compact_status:
            continue
        level = _plain(presentation.get("levelLabel"), fallback="", maximum=80)
        fact_state = _plain(presentation.get("factLabel"), fallback="", maximum=100)
        metadata = "；".join(value for value in (level, fact_state) if value)
        if metadata:
            story.append(_paragraph(metadata, styles["small"]))
        if rule.get("reason"):
            story.append(_paragraph(rule.get("reason"), styles["body"], maximum=2400))
        if rule.get("action"):
            story.append(_paragraph(f"可以核实：{_plain(rule.get('action'), maximum=1600)}", styles["body"], maximum=1800))
        citation = rule.get("citation")
        if isinstance(citation, dict):
            source_name = _plain(citation.get("document"), maximum=500)
            article = _plain(citation.get("article"), fallback="", maximum=300)
            if source_name or article:
                story.append(_paragraph("依据：" + source_name + (f"；{article}" if article else ""), styles["body"], maximum=900))
            if citation.get("quote"):
                story.append(_paragraph(f"引文：{_plain(citation.get('quote'), maximum=2400)}", styles["small"], maximum=2600))
            verification = "来源已作官方核对" if citation.get("verification") == "official_checked" else "依据为本地材料，未作官方核对"
            detail = f"{verification}；生效日期：{_plain(citation.get('effective_date'))}"
            if citation.get("url"):
                detail += f"；来源：{_plain(citation.get('url'), maximum=2048)}"
            story.append(_paragraph(detail, styles["small"], maximum=2600))
        else:
            story.append(_paragraph("此项没有附带条款出处。", styles["small"]))
        linked: list[dict[str, Any]] = []
        for evidence_id in rule.get("evidence_ids", []) if isinstance(rule.get("evidence_ids"), list) else []:
            item = evidence_by_id.get(str(evidence_id))
            if item and item not in linked:
                linked.append(item)
        seen_excerpts: set[tuple[str, Any, Any]] = set()
        for item in linked[:20]:
            excerpt_key = (_plain(item.get("quote"), fallback="", maximum=2400), item.get("page"), item.get("source_type"))
            if excerpt_key in seen_excerpts:
                continue
            seen_excerpts.add(excerpt_key)
            page = item.get("page")
            page_text = "" if page is None else f"，第 {_plain(page)} 页"
            transcript = "，图像转录，待核对" if item.get("source_type") == "vision_transcript" else ""
            story.append(_paragraph(f"材料摘录{page_text}{transcript}：{_plain(item.get('quote'), maximum=2400)}", styles["small"], maximum=2600))


def _document_labels(report: dict[str, Any]) -> dict[str, str]:
    """Number materials by first appearance; never print a raw document id."""
    labels: dict[str, str] = {}
    uploaded = 0
    evidence = report.get("evidence") if isinstance(report.get("evidence"), list) else []
    for item in evidence:
        if not isinstance(item, dict):
            continue
        document_id = str(item.get("document_id", ""))
        if not document_id or document_id in labels:
            continue
        # 粘贴材料不占用上传材料的序号，和网页端的编号保持一致。
        if document_id == "text":
            labels[document_id] = "粘贴材料"
            continue
        uploaded += 1
        labels[document_id] = f"材料 {uploaded}"
    return labels


def _doc_label(labels: dict[str, str], document_id: Any) -> str:
    key = str(document_id or "")
    if key in ("", "None"):
        return "材料"
    if key == "text":
        return "粘贴材料"
    return labels.get(key, "上传材料")


def _field_label(field: str) -> str:
    plain = _plain(field, fallback="", maximum=300).replace("facts.", "", 1)
    if plain in _FIELD_LABELS:
        return _FIELD_LABELS[plain]
    fee = re.fullmatch(r"fees\[(\d+)\](?:\.(.+))?", plain)
    if fee:
        label = _FEE_FIELD_LABELS.get(fee.group(2) or "", fee.group(2) or "费用项目")
        return f"第 {int(fee.group(1)) + 1} 项费用 · {label}"
    repayment = re.fullmatch(r"repayments\[(\d+)\](?:\.(.+))?", plain)
    if repayment:
        label = _REPAYMENT_FIELD_LABELS.get(repayment.group(2) or "", repayment.group(2) or "还款记录")
        return f"第 {int(repayment.group(1)) + 1} 笔还款 · {label}"
    return "该项信息"


def _enum_text(value: Any) -> str | None:
    if isinstance(value, str) and value in _ENUM_LABELS:
        return _ENUM_LABELS[value]
    return None


def _describe_correction_object(value: dict[str, Any], field: str) -> str:
    """Describe a fee/repayment object in Chinese instead of dumping JSON."""
    labels = _REPAYMENT_FIELD_LABELS if "repayments" in field else _FEE_FIELD_LABELS
    pairs: list[str] = []
    for key, label in labels.items():
        if key not in value or value[key] is None:
            continue
        item = value[key]
        if isinstance(item, bool):
            shown = "是" if item else "否"
        elif isinstance(item, str):
            shown = _enum_text(item) or (_money(item) if re.fullmatch(r"-?\d+(?:\.\d+)?", item) and re.search(r"amount|principal|disbursed|payment", key) else item)
        else:
            shown = _plain(item, fallback="待确认", maximum=200)
        pairs.append(f"{label} {shown}")
    return "；".join(pairs) if pairs else "待确认"


def _correction_value(field: str, value: Any) -> str:
    if value is None:
        return "待确认"
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, dict):
        return _describe_correction_object(value, field)
    if isinstance(value, list):
        return "、".join(_correction_value(field, item) for item in value[:50]) or "无"
    text = _plain(value, fallback="空", maximum=1000)
    enum = _enum_text(text)
    if enum:
        return enum
    if re.fullmatch(r"-?\d+(?:\.\d+)?", text) and re.search(r"amount|principal|disbursed|payment", field, re.IGNORECASE):
        return _money(text)
    if re.fullmatch(r"-?\d+(?:\.\d+)?", text) and re.search(r"apr|rate|年化|利率", field, re.IGNORECASE):
        return _percent(text)
    return text


def _append_actions(story: list[Any], report: dict[str, Any], styles: dict[str, ParagraphStyle], *, title: str, start: int = 0, limit: int | None = None) -> None:
    narrative = report.get("narrative") if isinstance(report.get("narrative"), dict) else {}
    actions = narrative.get("actions") if isinstance(narrative.get("actions"), list) else []
    actions = [action for action in actions if isinstance(action, dict)]
    if limit is not None:
        actions = actions[:limit]
    else:
        actions = actions[start:]
    if not actions:
        return
    _section(story, title, styles)
    rules = report.get("rules") if isinstance(report.get("rules"), list) else []
    titles_by_id = {
        str(rule.get("rule_id")): _plain(rule.get("title"), fallback="", maximum=500)
        for rule in rules
        if isinstance(rule, dict) and rule.get("rule_id") is not None
    }
    for index, action in enumerate(actions[:100], start + 1):
        reference = action.get("rule_id")
        action_paragraph = _paragraph(f"{index}. {_plain(action.get('text'), maximum=12000)}", styles["body"], maximum=12500)
        if reference is not None:
            action_paragraph.keepWithNext = 1
        story.append(action_paragraph)
        if reference is not None:
            reference_id = _plain(reference, maximum=100)
            reference_title = titles_by_id.get(str(reference), "")
            reference_text = f"对应依据：{reference_id} {reference_title}".strip()
            story.append(_paragraph(reference_text, styles["small"], maximum=700))


def _append_report_limits(story: list[Any], report: dict[str, Any], styles: dict[str, ParagraphStyle]) -> None:
    narrative = report.get("narrative") if isinstance(report.get("narrative"), dict) else {}
    corrections = report.get("corrections") if isinstance(report.get("corrections"), list) else []
    _section(story, "更正记录与报告局限", styles)
    if corrections:
        for correction in corrections[:200]:
            if not isinstance(correction, dict):
                continue
            raw_field = _plain(correction.get("field"), maximum=300)
            before = _correction_value(raw_field, correction.get("before"))
            after = _correction_value(raw_field, correction.get("after"))
            name = correction.get("fee_name") or correction.get("fee_id")
            match = re.fullmatch(r"(?:facts\.)?fees\[(\d+)\](?:\.(.+))?", raw_field)
            if match:
                label = _FEE_FIELD_LABELS.get(match.group(2) or "", match.group(2) or "")
                if match.group(2):
                    field = f"{_plain(name, maximum=300) if name else f'费用第 {int(match.group(1)) + 1} 项'} · {label}"
                else:
                    field = _plain(name, maximum=300) if name else f"费用第 {int(match.group(1)) + 1} 项"
                    field += "（费用已删除）" if correction.get("after") is None else ""
            else:
                field = _field_label(raw_field)
                if name:
                    field = f"{_plain(name, maximum=300)} · {field}"
            story.append(_paragraph(f"信息更正：{field}：{before} → {after}", styles["small"], maximum=2400))
    limitations = narrative.get("limitations") if isinstance(narrative.get("limitations"), list) else []
    if limitations:
        for index, item in enumerate(limitations[:100], 1):
            story.append(_paragraph(f"{index}. {_plain(item, maximum=12000)}", styles["body"], maximum=13000))
    else:
        story.append(_paragraph("未提供单独的报告局限说明。", styles["body"]))
    generation = report.get("generation") if isinstance(report.get("generation"), dict) else {}
    if generation.get("mode") == "template":
        story.append(_paragraph("本报告概要由确定性规则结果生成，以完整保留费用计算与规则核查结果。", styles["small"]))
    story.append(Spacer(1, 4))
    story.append(_paragraph(report.get("disclaimer"), styles["small"], fallback="本报告基于提供材料进行事实比对，不构成法律意见或借贷建议。", maximum=1000))


def _draw_page(canvas: Any, document: Any) -> None:
    canvas.saveState()
    page_width, page_height = A4
    left, right = 17 * mm, page_width - 17 * mm
    canvas.setStrokeColor(_LINE)
    canvas.setLineWidth(0.6)
    canvas.line(left, page_height - 14 * mm, right, page_height - 14 * mm)
    canvas.setFont(_REGULAR, 8)
    canvas.setFillColor(_MUTED)
    canvas.drawString(left, page_height - 11 * mm, "明示贷查 · 贷款材料核查报告")
    canvas.line(left, 14 * mm, right, 14 * mm)
    canvas.drawString(left, 9 * mm, "明示贷查 · 基于你提供的材料，不构成法律意见")
    canvas.restoreState()


class _NumberedCanvas(Canvas):
    """Render page totals in the footer without writing report data to disk."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._saved_page_states: list[dict[str, Any]] = []

    def showPage(self) -> None:  # noqa: N802 - ReportLab Canvas API
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self) -> None:
        page_count = len(self._saved_page_states)
        page_width, _ = A4
        for page_state in self._saved_page_states:
            self.__dict__.update(page_state)
            self.setFont(_REGULAR, 8)
            self.setFillColor(_MUTED)
            self.drawRightString(page_width - 17 * mm, 9 * mm, f"第 {self._pageNumber} 页 / 共 {page_count} 页")
            super().showPage()
        super().save()


def _validate(payload: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    if not isinstance(payload, dict) or not isinstance(payload.get("report"), dict):
        raise PdfError("INVALID_REPORT", "报告数据格式不正确。")
    report = payload["report"]
    if not isinstance(report.get("title"), str) or not report["title"].strip() or len(report["title"]) > 300:
        raise PdfError("INVALID_REPORT", "报告标题缺失或过长。")
    if not isinstance(report.get("generated_at"), str) or len(report["generated_at"]) > 100:
        raise PdfError("INVALID_REPORT", "报告生成时间格式不正确。")
    for key, maximum in (("fee_prefills", 200), ("rules", 300), ("evidence", 2000), ("corrections", 200), ("fees", 100)):
        values = report.get(key, [])
        if key == "fees":
            facts = report.get("facts") if isinstance(report.get("facts"), dict) else {}
            values = facts.get("fees", [])
        if not isinstance(values, list) or len(values) > maximum:
            raise PdfError("INVALID_REPORT", f"报告中的 {key} 数据格式不正确。")
    if not isinstance(report.get("facts"), dict) or not isinstance(report.get("conclusion"), dict):
        raise PdfError("INVALID_REPORT", "报告缺少事实或结论部分。")
    if not isinstance(report.get("narrative"), dict):
        raise PdfError("INVALID_REPORT", "报告缺少摘要和局限说明。")
    return report, payload


def create_report_pdf(payload: Any) -> bytes:
    """Return a searchable, font-embedded PDF without writing report data to disk."""
    report, export_data = _validate(payload)
    _register_fonts()
    styles = _styles()
    buffer = io.BytesIO()
    document = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=17 * mm,
        rightMargin=17 * mm,
        topMargin=20 * mm,
        bottomMargin=19 * mm,
        title=_plain(report.get("title"), maximum=300),
        author="明示贷查",
        subject="基于材料生成的贷款核查报告",
    )
    width = document.width
    generation = report.get("generation") if isinstance(report.get("generation"), dict) else {}
    mode_label = "规则模板" if generation.get("mode") == "template" else "AI 撰写"
    story: list[Any] = [
        _paragraph(report.get("title"), styles["title"], maximum=300),
        _paragraph(f"生成时间：{_timestamp(report.get('generated_at'))}；生成方式：{mode_label}", styles["subtitle"]),
    ]
    facts = report.get("facts") if isinstance(report.get("facts"), dict) else {}
    loan = facts.get("loan") if isinstance(facts.get("loan"), dict) else {}
    lender = facts.get("lender") if isinstance(facts.get("lender"), dict) else {}
    identity = []
    if lender.get("name"):
        identity.append(_plain(lender.get("name"), maximum=300))
    if loan.get("principal") is not None:
        identity.append(f"本金 {_money(loan.get('principal'))}")
    if loan.get("term_periods") is not None:
        identity.append(f"{_plain(loan.get('term_periods'))} 期")
    if identity:
        story.append(_paragraph("贷款身份：" + " · ".join(identity), styles["subtitle"]))
    if report.get("synthetic_sample") is True:
        story.append(_paragraph("模拟数据样例；不含真实个人信息；非实际核查结果", styles["small"]))

    conclusion = report.get("conclusion") if isinstance(report.get("conclusion"), dict) else {}
    narrative = report.get("narrative") if isinstance(report.get("narrative"), dict) else {}
    summary = _plain(narrative.get("summary"), fallback=_plain(conclusion.get("summary"), maximum=12000), maximum=12000)
    summary_label = "AI 概要" if generation.get("mode") != "template" else "核查概要"
    story.append(_paragraph(summary_label, styles["section"], maximum=100))
    story.append(_paragraph(summary, styles["callout"], maximum=12500))
    counts = conclusion.get("counts") if isinstance(conclusion.get("counts"), dict) else {}
    # 待核实只数“实质待核”；缺件与未覆盖单列说明，与前端 RuleList/VerdictCard 口径一致。
    pending_groups = {"substantive": 0, "missing_disclosure_doc": 0, "not_covered": 0}
    report_rules = report.get("rules")
    if isinstance(report_rules, list):
        for rule in report_rules:
            if not isinstance(rule, dict) or rule.get("status") != "insufficient_data":
                continue
            group = rule.get("pending_group")
            pending_groups[group if group in pending_groups else "substantive"] += 1
    grouped = any(pending_groups.values())
    count_labels = (
        ("确认问题", "confirmed_issues"),
        ("待核实", "pending_checks"),
        ("阅读提示", "advisory_hints"),
    )
    count_text = []
    for label, key in count_labels:
        value = pending_groups["substantive"] if key == "pending_checks" and grouped else counts.get(key)
        if _number(value) == 0:
            continue
        count_text.append(f"{label}：{_plain(value, fallback='待确认')}")
    extras = []
    if pending_groups["missing_disclosure_doc"]:
        extras.append(f"另 {pending_groups['missing_disclosure_doc']} 项需补传《综合融资成本明示表》")
    if pending_groups["not_covered"]:
        extras.append(f"{pending_groups['not_covered']} 项本次材料未覆盖")
    if extras:
        # 只有真的印了“待核实：N”才好说“不计入上面”，否则直接陈述。
        has_pending_label = any(text.startswith("待核实：") for text in count_text)
        count_text.append("、".join(extras) + ("，不计入上面待核实" if has_pending_label else ""))
    if count_text:
        story.append(_paragraph("；".join(count_text), styles["small"]))

    calculation = report.get("calculation") if isinstance(report.get("calculation"), dict) else {}
    excluded_fees = calculation.get("excluded_unspecified_fees")
    if isinstance(excluded_fees, list) and excluded_fees:
        names = "、".join(_plain(item.get("name"), maximum=120) for item in excluded_fees if isinstance(item, dict) and item.get("name"))
        story.append(_paragraph(
            f"注意：当前重算年化未包含合同提及但未载明金额的费用（{names}）。真实综合成本大概率高于当前数值，签字前请务必索要关联收费协议补充核查。",
            styles["callout"],
            maximum=1200,
        ))
    omitted_pages = report.get("omitted_visual_pages")
    if isinstance(omitted_pages, list) and omitted_pages:
        noticed = []
        for item in omitted_pages:
            if not isinstance(item, dict) or not isinstance(item.get("omitted_pages"), list):
                continue
            noticed.append(f"第 {_plain(item.get('document_index'), maximum=10)} 份材料第 {_page_ranges(item['omitted_pages'])} 页")
        if noticed:
            # 首页只点名最多 2 份材料，其余汇总一句，防止多份缺页把首页挤爆；附录保留全部明细。
            if len(noticed) <= 2:
                text = f"注意：{'；'.join(noticed)}未纳入本次抽取与核查，完整说明见附录局限。"
            else:
                text = (f"注意：{'、'.join(noticed[:2])}等 {len(noticed)} 份材料有未识别图像页，"
                        "未纳入本次抽取与核查，完整页码见附录局限。")
            story.append(_paragraph(text, styles["small"], maximum=800))

    _append_key_metrics(story, report, styles, width)
    _append_actions(story, report, styles, title="先做什么", limit=5)
    # 第 1 页只放结论、核心数字与前几条优先动作；其余内容进附录，避免首页被细则淹没。
    story.append(PageBreak())
    story.append(_paragraph("附录：费用明细、规则依据与更正记录", styles["section"], maximum=100))
    story.append(_paragraph("本页起为支撑第 1 页结论的完整明细：核算过程、费用账目、规则依据、原文摘录与更正记录。", styles["small"]))
    _append_calculation(story, report, styles, width)
    _append_actions(story, report, styles, title="其余核实建议", start=5)
    _append_fees(story, report, styles)
    _append_fee_prefills(story, report, styles)
    _append_rules(story, report, export_data, styles)
    _append_other_rates(story, report, styles, width)
    _append_facts(story, report, styles)
    _append_lender_sources(story, report, styles)
    _append_report_limits(story, report, styles)
    document.build(story, onFirstPage=_draw_page, onLaterPages=_draw_page, canvasmaker=_NumberedCanvas)
    return buffer.getvalue()


def generate_report_pdf(payload: Any) -> dict[str, str]:
    """Worker entry point: base64 is used only for the existing JSON worker protocol."""
    pdf_bytes = create_report_pdf(payload)
    return {"pdf_base64": base64.b64encode(pdf_bytes).decode("ascii")}
