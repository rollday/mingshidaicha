import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pymupdf as fitz

from python.pdf_tools import PdfError
from python.report_pdf import _find_font, _register_fonts, create_report_pdf


FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "report-pdf-sample.json"


def sample_payload():
    report = json.loads(FIXTURE.read_text(encoding="utf-8"))
    presentations = [
        {"rule_id": "R02", "label": "已命中", "natureLabel": "披露核查", "levelLabel": "披露需核对", "factLabel": "按当前确认信息可判定"},
        {"rule_id": "R04", "label": "信息不足", "natureLabel": "禁止性核查", "levelLabel": "待核实", "factLabel": "待补充必要信息"},
        {"rule_id": "R10", "label": "场景提示", "natureLabel": "阅读提示", "levelLabel": "阅读提示", "factLabel": "按当前确认信息可判定"},
        {"rule_id": "R19", "label": "未命中", "natureLabel": "披露核查", "levelLabel": "", "factLabel": "按当前确认信息可判定"},
    ]
    return {"report": report, "conclusion_label": "披露需核对", "rule_presentations": presentations}


class ReportPdfTests(unittest.TestCase):
    def test_font_selection_prefers_system_then_user_and_reports_missing(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            system = home / "system" / "uming.ttc"
            user = home / ".local/share/fonts/arphic/uming.ttc"
            self.assertIsNone(_find_font(system, home))
            user.parent.mkdir(parents=True)
            user.touch()
            self.assertEqual(_find_font(system, home), user)
            system.parent.mkdir()
            system.touch()
            self.assertEqual(_find_font(system, home), system)

    def test_missing_and_invalid_font_errors_are_preserved(self):
        with patch("python.report_pdf._FONTS_READY", False), patch("python.report_pdf._find_font", return_value=None), \
                patch("python.report_pdf._find_platform_font", return_value=None):
            with self.assertRaises(PdfError) as error:
                _register_fonts()
            self.assertEqual(error.exception.code, "PDF_FONT_MISSING")
            self.assertIn("scripts/setup-pdf-font.sh", str(error.exception))
        with tempfile.TemporaryDirectory() as directory:
            invalid_font = Path(directory) / "uming.ttc"
            invalid_font.write_bytes(b"not a font")
            with patch("python.report_pdf._FONTS_READY", False), patch("python.report_pdf._find_font", return_value=invalid_font), \
                    patch("python.report_pdf._find_platform_font", return_value=None):
                with self.assertRaises(PdfError) as error:
                    _register_fonts()
                self.assertEqual(error.exception.code, "PDF_FONT_INVALID")

    def test_pdf_embeds_uming_and_preserves_chinese_digits_separators_and_report_sections(self):
        pdf = create_report_pdf(sample_payload())
        self.assertTrue(pdf.startswith(b"%PDF-"))
        document = fitz.open(stream=pdf, filetype="pdf")
        text = "\n".join(page.get_text() for page in document)
        self.assertIn("贷款材料核查报告", text)
        self.assertIn("生成时间：2026-10-29 09:00", text)
        self.assertNotIn("2026-10-29T09:00", text)
        self.assertIn("核查概要", text)
        self.assertIn("用于测试生成的虚构报告", text)
        self.assertIn("虚构示例金融机构", text)
        self.assertIn("10.60%", text)
        self.assertIn("借款成本", text)
        self.assertIn("模拟披露口径核对", text)
        self.assertIn("虚构示例规则说明", text)
        self.assertIn("报告局限", text)
        self.assertIn("不构成法律意见或借贷建议", text)
        self.assertIn("非实际核查结果", text)
        self.assertIn("中文·项目符号•数字12345，百分比12.5%", text)
        self.assertNotIn("身份证号码", text)
        fonts = document[0].get_fonts(full=True)
        embedded = [document.extract_font(font[0]) for font in fonts if font[2] == "TrueType"]
        # Linux 用 arphic-uming；Windows 无该字体时回退系统中文 TrueType 字面，
        # 两者都必须真正内嵌进 PDF，不能只声明不嵌。
        self.assertTrue(any(font_data for _, _, _, font_data in embedded))
        from python.report_pdf import _find_font, _FONT_PATH
        if _find_font(_FONT_PATH, Path.home()) is not None:
            self.assertTrue(any("UMingCN" in font_name and font_data for font_name, _, _, font_data in embedded))
        document.close()

    def test_fee_prefills_preserve_initial_reason_evidence_and_current_changes(self):
        payload = sample_payload()
        report = payload["report"]
        fee = report["facts"]["fees"][0]
        fee.update({"included_in_cashflows": False, "contingent": False})
        report["fee_prefills"] = [{
            "fee_id": fee["id"], "field": "fees[0].included_in_cashflows", "value": True,
            "treatment": "in_period_payment", "rule_id": "fee-included-explicit",
            "reason": "管理费明确包含在每期还款总额中。", "evidence_ids": ["prefill-original"],
        }, {
            "fee_id": "deleted-fee", "field": "fees[1].included_in_cashflows", "value": False,
            "treatment": "separate_charge", "rule_id": "separate-explicit",
            "reason": "该费用需要另行支付。", "evidence_ids": [],
        }]
        report["evidence"].append({"id": "prefill-original", "document_id": "contract", "page": 3,
                                   "quote": "每期还款金额含管理费。<script>原文标签</script>"})
        report["corrections"].append({"field": "fees[0].included_in_cashflows", "fee_id": fee["id"],
                                      "fee_name": fee["name"], "before": True, "after": False})
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        text = "\n".join(page.get_text() for page in document)
        self.assertIn("初始预填依据", text)
        self.assertIn("管理费明确包含在每期还款总额中", text)
        self.assertIn("每期还款金额含管理费", text)
        self.assertIn("<script>原文标签</script>", text)
        self.assertIn("预填后已修改", text)
        self.assertIn("预填后费用已删除", text)
        self.assertIn("当前计入方式：另计入现金流", text)
        self.assertNotIn("已计入现金流：", text)
        self.assertIn("是 → 否", text)
        document.close()

    def test_unchanged_fee_prefill_displays_initial_disbursement_treatment(self):
        payload = sample_payload()
        fee = payload["report"]["facts"]["fees"][0]
        fee.update({"included_in_cashflows": True, "contingent": False, "timing": "upfront"})
        payload["report"]["fee_prefills"] = [{
            "fee_id": fee["id"], "field": "fees[9].included_in_cashflows", "value": True,
            "treatment": "deducted_from_disbursement", "rule_id": "net-disbursement",
            "reason": "原始到账净额已扣除服务费。", "evidence_ids": [],
        }]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        text = "\n".join(page.get_text() for page in document)
        self.assertIn("按原文预填", text)
        self.assertIn("已在到账净额中扣除（不重复扣款）", text)
        document.close()

    def test_long_chinese_content_flows_across_pages_with_page_numbers(self):
        payload = sample_payload()
        report = copy.deepcopy(payload["report"])
        report["narrative"]["limitations"] = [
            f"模拟跨页限制第 {index} 项：本段说明当前材料、确认事实和公开来源存在的演示性限制；不能据此作出法律结论。"
            for index in range(1, 71)
        ] + ["模拟末尾局限标记：本句用于验证最后一页的内容没有被截断。"]
        payload["report"] = report
        pdf = create_report_pdf(payload)
        document = fitz.open(stream=pdf, filetype="pdf")
        self.assertGreater(document.page_count, 1)
        final_page = document[-1].get_text()
        self.assertIn("模拟末尾局限标记", final_page)
        self.assertIn(f"第 {document.page_count} 页", final_page)
        document.close()

    def test_invalid_report_data_is_rejected(self):
        with self.assertRaises(PdfError) as error:
            create_report_pdf({"report": {"title": ""}})
        self.assertEqual(error.exception.code, "INVALID_REPORT")

    def test_assumed_simple_basis_is_clearly_labeled(self):
        payload = sample_payload()
        payload["report"]["calculation"]["calculation"]["comparison"]["method_basis"] = "assumed_simple"
        payload["report"]["calculation"]["calculation"]["comparison"]["method_label"] = "按单利推定"
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        text = "\n".join(page.get_text() for page in document)
        self.assertIn("按单利推定", text)
        self.assertIn("披露口径待确认", text)
        document.close()

    def test_ai_success_is_labeled_as_ai_summary(self):
        payload = sample_payload()
        payload["report"]["generation"] = {"mode": "ai", "error_code": None}
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        first_page = document[0].get_text()
        self.assertIn("AI 概要", first_page)
        self.assertIn("生成方式：AI 撰写", first_page)
        document.close()

    def test_first_page_highlights_comparison_cost_and_actions_without_conflating_fees(self):
        document = fitz.open(stream=create_report_pdf(sample_payload()), filetype="pdf")
        first_page = document[0].get_text()
        self.assertIn("10.60%", first_page)
        self.assertIn("核心数字", first_page)
        self.assertIn("预计实际支付", first_page)
        self.assertIn("还款计划合计", first_page)
        self.assertIn("另付费用单列", first_page)
        self.assertIn("预计实际支付", first_page)
        self.assertIn("10,880.00", first_page)
        self.assertIn("先做什么", first_page)
        self.assertIn("核对模拟披露方式与还款计划", first_page)
        full_text = "\n".join(page.get_text() for page in document)
        self.assertIn("信息不足不等于已发现问题", full_text)
        self.assertIn("另有未命中 1 项、不适用 0 项，未逐项展开", full_text)
        self.assertNotIn("模拟未命中项目", full_text)
        self.assertIn("表格栏目齐全", full_text)
        self.assertNotIn("错误代码", full_text)
        document.close()

    def test_pricing_status_correction_is_written_in_chinese(self):
        payload = sample_payload()
        payload["report"]["corrections"] = [
            {"field": "facts.fees[0].pricing_status", "before": "待确认",
             "after": "external_unspecified", "fee_name": "委托担保费"},
            {"field": "facts.fees[0].pricing_status", "before": "external_unspecified",
             "after": "stated", "fee_name": "委托担保费"},
        ]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        text = "\n".join(page.get_text() for page in document)
        document.close()
        self.assertIn("委托担保费 · 金额是否载明：待确认 → 另行签署协议、本次未载明", text)
        self.assertIn("另行签署协议、本次未载明 → 已写明金额", text)
        for raw in ("pricing_status", "external_unspecified", "stated"):
            self.assertNotIn(raw, text)

    def test_short_actions_keep_their_rule_reference_on_the_same_page(self):
        payload = sample_payload()
        payload["report"]["narrative"]["actions"] = [
            {"rule_id": "R02", "text": f"模拟核实动作编号{index:02d}。"}
            for index in range(1, 26)
        ]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        page_texts = [page.get_text() for page in document]
        for index in range(1, 26):
            marker = f"模拟核实动作编号{index:02d}。"
            page = next(text for text in page_texts if marker in text)
            self.assertIn("对应依据：R02", page.split(marker, 1)[1])
        document.close()

    def test_missing_fields_message_is_chinese_and_fee_total_has_arithmetic_fallback(self):
        payload = sample_payload()
        report = payload["report"]
        report["calculation"] = None
        report["calculation_error"] = {"code": "MISSING_FIELDS",
                                       "message": "缺少完成核算所需的已确认字段，请补充或核对后重新计算。"}
        report["facts"]["loan"]["term_periods"] = 24
        report["facts"]["fees"] = [{"id": "f1", "name": "服务费", "amount": "120", "timing": "per_period",
                                    "contingent": False, "payee": "某机构", "payee_type": "lender",
                                    "in_disclosure": True, "included_in_cashflows": None,
                                    "included_in_disclosed_cost": True}]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        text = "\n".join(page.get_text() for page in document)
        document.close()
        self.assertNotIn("Required confirmed loan fields are missing", text)
        self.assertIn("缺少完成核算所需的已确认字段", text)
        self.assertIn("2,880.00", text)
        self.assertIn("未完成对账", text)


    def test_appendix_starts_on_page_two_and_first_page_stays_a_summary(self):
        document = fitz.open(stream=create_report_pdf(sample_payload()), filetype="pdf")
        first_page = document[0].get_text()
        second_page = document[1].get_text()
        document.close()
        self.assertIn("核心数字", first_page)
        self.assertNotIn("附录：费用明细、规则依据与更正记录", first_page)
        self.assertIn("附录：费用明细、规则依据与更正记录", second_page)

    def test_excluded_unspecified_fee_is_flagged_on_the_first_page(self):
        payload = sample_payload()
        report = payload["report"]
        report["facts"]["fees"] = [{
            "id": "guarantee", "name": "委托担保费", "amount": None, "timing": "per_period", "period": None,
            "payee": "某担保公司", "payee_type": "guarantor", "in_disclosure": None,
            "included_in_cashflows": False, "included_in_disclosed_cost": None,
            "contingent": False, "pricing_status": "external_unspecified",
        }]
        report["calculation"]["excluded_unspecified_fees"] = [
            {"id": "guarantee", "name": "委托担保费", "payee": "某担保公司"},
        ]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        first_page = document[0].get_text()
        whole = "\n".join(page.get_text() for page in document)
        document.close()
        self.assertIn("未包含合同提及但未载明金额的费用（委托担保费）", first_page)
        # 中文按字断行，跨行不影响语义；比对前去掉换行与空格。
        compact = first_page.replace("\n", "").replace(" ", "")
        self.assertIn("真实综合成本大概率高于当前数值，签字前请务必索要关联收费协议补充核查。", compact)
        self.assertIn("未载明（见关联协议）", whole)
        self.assertIn("另收，金额未纳入本次核算", whole)

    def test_omitted_visual_pages_are_noted_on_the_first_page_and_in_the_appendix(self):
        payload = sample_payload()
        report = payload["report"]
        report["omitted_visual_pages"] = [{
            "document_id": "doc-scan", "document_index": 1, "total_visual_pages": 13,
            "transcribed_pages": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], "omitted_pages": [13],
        }]
        report["narrative"]["limitations"] = [
            "第 1 份扫描材料共 13 页需图像识别，本次仅识别前 12 页，第 13 页未纳入抽取与核查；请补传剩余页面或拆分后复核。",
        ]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        first_page = document[0].get_text()
        whole = "\n".join(page.get_text() for page in document)
        document.close()
        self.assertIn("第 13 页", first_page)
        self.assertIn("完整说明见附录局限", first_page)
        self.assertIn("第 13 页未纳入抽取与核查", whole.replace("\n", ""))

    def test_known_only_comparison_reports_a_floor_instead_of_a_tolerance_breach(self):
        payload = sample_payload()
        report = payload["report"]
        report["calculation"]["excluded_unspecified_fees"] = [
            {"id": "guarantee", "name": "委托担保费", "payee": "某担保公司"},
        ]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        first_page = document[0].get_text().replace("\n", "")
        document.close()
        # 已知金额只是下限：不能同一格里既判“超过比较容差”又说“需补齐后再判”。
        self.assertIn("当前重算仅含已知金额下限（暂不含未载明金额的费用），是否与标注存在差异需补齐收费标准后再判", first_page)
        self.assertNotIn("超过比较容差", first_page)
        # 标签不能出现两层括号。
        self.assertIn("借款成本（不含还本，仅含已知金额）", first_page)
        self.assertNotIn("借款成本（不含还本）（仅含已知金额）", first_page)

    def test_first_page_names_at_most_two_scanned_documents(self):
        payload = sample_payload()
        report = payload["report"]
        report["omitted_visual_pages"] = [{
            "document_id": f"doc-{index}", "document_index": index, "total_visual_pages": 13,
            "transcribed_pages": list(range(1, 13)), "omitted_pages": [13],
        } for index in range(1, 5)]
        report["narrative"]["limitations"] = [
            f"第 {index} 份扫描材料共 13 页需图像识别，本次仅识别前 12 页，第 13 页未纳入抽取与核查；请补传剩余页面或拆分后复核。"
            for index in range(1, 5)
        ]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        first_page = document[0].get_text().replace("\n", "").replace(" ", "")
        whole = "\n".join(page.get_text() for page in document).replace("\n", "").replace(" ", "")
        document.close()
        self.assertIn("第1份材料第13页", first_page)
        self.assertIn("第2份材料第13页", first_page)
        self.assertNotIn("第3份材料", first_page)
        self.assertIn("等4份材料有未识别图像页", first_page)
        # 附录保留全部明细，首页只做 2 份上限。
        self.assertIn("第3份扫描材料", whole)
        self.assertIn("第4份扫描材料", whole)

    def test_pending_counts_follow_substantive_group_and_list_suffixes(self):
        payload = sample_payload()
        report = payload["report"]
        report["conclusion"]["counts"] = {
            "confirmed_issues": 0, "pending_checks": 3, "advisory_hints": 0,
            "not_triggered": 0, "not_applicable": 0,
        }
        report["rules"] = [
            {"rule_id": "R02", "title": "披露年化口径", "status": "insufficient_data",
             "pending_group": "substantive", "reason": "明示表未写年化", "action": "核对口径"},
            {"rule_id": "R01", "title": "明示表要素", "status": "insufficient_data",
             "pending_group": "missing_disclosure_doc", "reason": "未见表", "action": "补传"},
            {"rule_id": "R04", "title": "增信费用", "status": "insufficient_data",
             "pending_group": "missing_disclosure_doc", "reason": "未见表", "action": "补传"},
        ]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        first_page = document[0].get_text()
        whole = "\n".join(page.get_text() for page in document)
        document.close()
        # 待核实只数实质待核，缺件单列，不能把 3 项都算成疑点。
        self.assertIn("待核实：1", first_page)
        self.assertNotIn("待核实：3", first_page)
        self.assertIn("另 2 项需补传《综合融资成本明示表》", first_page)
        self.assertIn("（实质待核）", whole)
        self.assertIn("（需补传明示表）", whole)

    def test_corrections_use_chinese_field_names_and_never_dump_json(self):
        payload = sample_payload()
        report = payload["report"]
        report["corrections"] = [
            {"field": "fees[0].included_in_cashflows", "fee_name": "模拟服务费",
             "before": True, "after": False},
            {"field": "loan.disbursed", "before": "10000", "after": "9500"},
            {"field": "disclosure.quoted_method", "before": "effective", "after": "nominal"},
            {"field": "fees[1]", "fee_name": "模拟平台费",
             "before": {"name": "模拟平台费", "amount": "30", "timing": "upfront", "payee_type": "platform",
                        "included_in_cashflows": True, "contingent": False},
             "after": None},
        ]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        text = "\n".join(page.get_text() for page in document)
        document.close()
        self.assertIn("模拟服务费 · 是否已含在到账或还款额中：是 → 否", text)
        self.assertIn("实际到账金额：10,000.00 元 → 9,500.00 元", text)
        self.assertIn("明示表年化口径：复利年化 → 名义年化", text)
        self.assertIn("收取主体类型 平台", text)
        self.assertIn("（费用已删除）", text)
        for raw in ("loan.disbursed", "included_in_cashflows", "quoted_method", '"name"', "{'name'", "effective"):
            self.assertNotIn(raw, text)
        self.assertNotIn("in_period_payment", text)

    def test_prefill_evidence_is_labelled_by_material_and_deduplicated(self):
        payload = sample_payload()
        report = payload["report"]
        quote = "模拟合同摘录：每期还款金额含服务费。"
        document_id = "53a869b9-544d-4c1e-9df2-0f2b1a7c1111"
        report["evidence"] = [
            {"id": "e1", "field": "fees[0].included_in_cashflows", "document_id": document_id, "page": 2, "quote": quote},
            {"id": "e2", "field": "fees[0].included_in_cashflows", "document_id": document_id, "page": 2, "quote": quote},
            {"id": "e3", "field": "fees[0].included_in_cashflows", "document_id": "text", "page": 1, "quote": "粘贴材料里的服务费说明。"},
        ]
        report["fee_prefills"] = [
            {"fee_id": report["facts"]["fees"][0]["id"], "field": "fees[0].included_in_cashflows", "value": True,
             "treatment": "in_period_payment", "rule_id": "P_TOTAL_NAMED", "reason": "原文写明每期还款额含服务费。",
             "evidence_ids": ["e1", "e2", "e3"]},
        ]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        text = "\n".join(page.get_text() for page in document)
        document.close()
        self.assertEqual(text.count("每期还款金额含服务费"), 1)
        self.assertIn("材料 1，第 2 页 原文：", text)
        self.assertIn("粘贴材料，第 1 页 原文：", text)
        self.assertIn("识别依据：原文明示每期还款额已经包含此项费用；说明：原文写明每期还款额含服务费。", text)
        self.assertNotIn("53a869b9", text)
        self.assertNotIn("P_TOTAL_NAMED", text)

    def test_shared_quote_across_prefills_is_not_reported_missing(self):
        payload = sample_payload()
        report = payload["report"]
        quote = "同一段费用条款：服务费与担保费均在还款额之外另收。"
        report["evidence"] = [
            {"id": "e1", "field": "fees[0].included_in_cashflows", "document_id": "doc-a", "page": 1, "quote": quote},
            {"id": "e2", "field": "fees[1].included_in_cashflows", "document_id": "doc-a", "page": 1, "quote": quote},
        ]
        report["fee_prefills"] = [
            {"fee_id": report["facts"]["fees"][0]["id"], "field": "fees[0].included_in_cashflows", "value": False,
             "treatment": "separate_charge", "rule_id": "N_SEPARATE_NAMED", "reason": "第一条费用。", "evidence_ids": ["e1"]},
            {"fee_id": report["facts"]["fees"][1]["id"], "field": "fees[1].included_in_cashflows", "value": False,
             "treatment": "separate_charge", "rule_id": "N_SEPARATE_NAMED", "reason": "第二条费用。", "evidence_ids": ["e2"]},
        ]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        text = "\n".join(page.get_text() for page in document)
        document.close()
        # 原文只排一次，但第二项费用不能因此被说成“摘录不可用”。
        self.assertEqual(text.count(quote), 1)
        self.assertIn("原文与前面已列出的同一材料摘录相同，见上方。", text)
        self.assertNotIn("原文摘录暂不可用", text)

    def test_pasted_material_does_not_shift_upload_numbers(self):
        payload = sample_payload()
        report = payload["report"]
        report["evidence"] = [
            {"id": "t", "field": "fees[0].included_in_cashflows", "document_id": "text", "page": 1, "quote": "粘贴材料里的服务费说明。"},
            {"id": "u", "field": "fees[0].included_in_cashflows", "document_id": "53a869b9-544d-4c1e-9df2-0f2b1a7c2222", "page": 2, "quote": "上传材料里的服务费说明。"},
        ]
        report["fee_prefills"] = [
            {"fee_id": report["facts"]["fees"][0]["id"], "field": "fees[0].included_in_cashflows", "value": True,
             "treatment": "in_period_payment", "rule_id": "P_TOTAL_NAMED", "reason": "两份材料互相印证。", "evidence_ids": ["t", "u"]},
        ]
        document = fitz.open(stream=create_report_pdf(payload), filetype="pdf")
        text = "\n".join(page.get_text() for page in document)
        document.close()
        self.assertIn("粘贴材料，第 1 页 原文：", text)
        self.assertIn("材料 1，第 2 页 原文：", text)
        self.assertNotIn("材料 2，第 2 页 原文：", text)


if __name__ == "__main__":
    unittest.main()
