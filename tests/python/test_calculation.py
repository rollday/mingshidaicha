import unittest
from decimal import Decimal

from python.calculation import CalculationError, calculate


def periodic(disbursement, repayments, periods_per_year=12, **extra):
    return {
        "timing": "periodic",
        "periods_per_year": periods_per_year,
        "disbursements": [{"amount": str(disbursement), "period": 0}],
        "repayments": [
            {"amount": str(amount), "period": period}
            for period, amount in enumerate(repayments, 1)
        ],
        **extra,
    }


class CalculationTests(unittest.TestCase):
    def assertRate(self, actual, expected, places=2):
        self.assertIsNotNone(actual)
        self.assertAlmostEqual(float(Decimal(actual) * 100), expected, places=places)

    def test_cba_public_examples(self):
        cases = [
            (periodic("10000", ["83.33"] * 11 + ["10083.33"]), "nominal_apr", 10.00),
            (periodic("10000", ["888.49"] * 12), "nominal_apr", 12.00),
            (periodic("10000", ["836.55", "839.23", "841.92"] + ["869.88"] * 9), "nominal_apr", 6.30),
            (periodic("10000", ["891.29"] * 12), "nominal_apr", 12.60),
            (periodic("10000", ["907.31"] * 12), "nominal_apr", 16.00),
        ]
        for request, field, expected in cases:
            with self.subTest(expected=expected):
                self.assertRate(calculate(request)[field], expected)

    def test_cba_simple_one_year_example(self):
        result = calculate(periodic("10000", ["10800"], periods_per_year=1))
        self.assertRate(result["simple_apr"], 8.0)
        self.assertRate(result["nominal_apr"], 8.0)

    def test_pbc_public_examples(self):
        cases = [
            (periodic("100000", ["110000"] + ["0"] * 23), "effective_apr", 4.88),
            (periodic("1000000", ["6599.6"] * 240), "effective_apr", 5.12),
            (periodic("99000", ["8833.3"] * 12), "effective_apr", 13.58),
        ]
        for request, field, expected in cases:
            with self.subTest(expected=expected):
                # Zeros disappear when equal-time flows are combined; represent PBC1 at period 24.
                if expected == 4.88:
                    request["repayments"] = [{"amount": "110000", "period": 24}]
                self.assertRate(calculate(request)[field], expected, places=1)

    def test_amounts_must_be_decimal_strings(self):
        request = periodic("1000", ["1100"])
        request["disbursements"][0]["amount"] = 1000.0
        with self.assertRaisesRegex(CalculationError, "decimal string"):
            calculate(request)

    def test_included_fee_is_not_deducted_twice(self):
        request = periodic("1000", ["1100"], fees=[{
            "name": "origination", "amount": "100", "period": 0,
            "included_in_cashflows": True,
        }], periods_per_year=1)
        result = calculate(request)
        self.assertEqual(result["cashflows"][0]["amount"], "1000")
        self.assertRate(result["nominal_apr"], 10.0)

    def test_unknown_method_assumes_simple_only_when_available(self):
        result = calculate(periodic("1000", ["1100"], periods_per_year=1, quoted_apr="0.10"))
        comparison = result["comparison"]
        self.assertEqual(comparison["method"], "simple")
        self.assertEqual(comparison["method_basis"], "assumed_simple")
        self.assertEqual(comparison["disclosed_method"], "unknown")
        self.assertEqual(comparison["method_label"], "按单利推定")
        self.assertEqual(comparison["computed_apr"], result["simple_apr"])
        self.assertEqual(comparison["gap_pp"], "0")

        no_quote = calculate(periodic("1000", ["1100"], periods_per_year=1))["comparison"]
        self.assertIsNone(no_quote["quoted_apr"])
        self.assertEqual(no_quote["method_basis"], "assumed_simple")
        self.assertIsNotNone(no_quote["computed_apr"])
        self.assertIsNone(no_quote["gap_pp"])
        self.assertIsNone(no_quote["exceeds_tolerance"])

        # 没有标注值时无法做口径无关判定，仍回落到“待确认”。
        multi_period = calculate(periodic("1000", ["500", "600"]))
        self.assertIsNone(multi_period["simple_apr"])
        self.assertEqual(multi_period["comparison"]["method"], "simple")
        self.assertEqual(multi_period["comparison"]["method_basis"], "unavailable")
        self.assertEqual(multi_period["comparison"]["disclosed_method"], "unknown")
        self.assertEqual(multi_period["comparison"]["method_label"], "待确认")
        self.assertIsNone(multi_period["comparison"]["computed_apr"])
        self.assertIsNone(multi_period["comparison"]["gap_pp"])

        # 同一份现金流一旦给出明显偏低的标注，就可按最保守口径直接判定差异。
        bounded = calculate(periodic("1000", ["500", "600"], quoted_apr="0.10"))
        self.assertEqual(bounded["comparison"]["method_basis"], "method_invariant_bound")

    def test_unknown_method_uses_method_invariant_lower_bound(self):
        result = calculate(periodic("1000", ["100"] * 12, quoted_apr="0.12"))
        comparison = result["comparison"]
        # 12% 标注低于名义/复利/实际日期三种口径的下沿：差异与口径选择无关。
        self.assertEqual(comparison["method_basis"], "method_invariant_bound")
        self.assertEqual(comparison["status"], "complete")
        self.assertEqual(comparison["method"], "nominal")
        self.assertEqual(comparison["method_label"], "口径无关下界")
        self.assertEqual(comparison["computed_apr"], result["nominal_apr"])
        self.assertTrue(comparison["exceeds_tolerance"])
        expected = (Decimal(result["nominal_apr"]) - Decimal("0.12")) * 100
        self.assertAlmostEqual(float(comparison["gap_pp"]), float(expected), places=2)
        self.assertGreater(Decimal(comparison["gap_pp"]), Decimal("5"))

    def test_unknown_method_stays_pending_inside_grey_zone(self):
        result = calculate(periodic("1000", ["88.85"] * 12, quoted_apr="0.12"))
        comparison = result["comparison"]
        # 标注落在各口径之间（灰区）：不得升级为确认差异。
        self.assertEqual(comparison["method_basis"], "unavailable")
        self.assertEqual(comparison["status"], "unavailable")
        self.assertIsNone(comparison["computed_apr"])
        self.assertIsNone(comparison["exceeds_tolerance"])

    def test_comparison_uses_unrounded_values_and_strict_tolerance(self):
        result = calculate(periodic(
            "1000", ["1100"], periods_per_year=1,
            quoted_apr="0.095", quoted_method="simple", comparison_tolerance_pp="0.5",
        ))
        self.assertEqual(result["comparison"]["method"], "simple")
        self.assertEqual(result["comparison"]["method_basis"], "explicit")
        self.assertEqual(result["comparison"]["disclosed_method"], "simple")
        self.assertEqual(Decimal(result["comparison"]["gap_pp"]), Decimal("0.5"))
        self.assertFalse(result["comparison"]["exceeds_tolerance"])

    def test_explicit_effective_method_remains_effective(self):
        result = calculate(periodic(
            "1000", ["1100"], periods_per_year=2,
            quoted_apr="0.21", quoted_method="effective",
        ))
        comparison = result["comparison"]
        self.assertEqual(comparison["method"], "effective")
        self.assertEqual(comparison["method_basis"], "explicit")
        self.assertEqual(comparison["disclosed_method"], "effective")
        self.assertEqual(comparison["computed_apr"], result["effective_apr"])

    def test_explicit_simple_supports_regular_interest_only_with_final_principal(self):
        request = periodic("200000", ["1333.33"] * 11 + ["201333.33"], quoted_apr="0.08", quoted_method="simple")
        result = calculate(request)
        self.assertEqual(result["simple_apr"], "0.0799998")
        self.assertEqual(result["comparison"]["status"], "complete")
        self.assertEqual(result["comparison"]["gap_pp"], "-0.00002")
        self.assertFalse(result["comparison"]["exceeds_tolerance"])
        self.assertEqual(calculate({**request, "quoted_method": "unknown"})["comparison"]["status"], "unavailable")
        different_schedule = calculate(periodic("1000", ["510", "510"], quoted_apr="0.08", quoted_method="simple"))
        self.assertIsNone(different_schedule["simple_apr"])
        self.assertEqual(different_schedule["comparison"]["unavailable_reason"], "unsupported_cashflow_for_method")
        no_quote = calculate(periodic("1000", ["1080"], periods_per_year=1))["comparison"]
        self.assertIsNotNone(no_quote["computed_apr"])
        self.assertEqual(no_quote["status"], "unavailable")
        self.assertEqual(no_quote["unavailable_reason"], "missing_disclosed_apr")

    def test_unknown_dated_cashflows_do_not_invent_simple_day_count(self):
        request = {
            "timing": "dated",
            "disbursements": [{"amount": "1000", "date": "2024-01-01"}],
            "repayments": [{"amount": "1080", "date": "2024-12-31"}],
            "quoted_apr": "0.08",
        }
        result = calculate(request)
        self.assertIsNone(result["simple_apr"])
        self.assertIsNotNone(result["xirr_apr"])
        self.assertEqual(result["comparison"]["method"], "simple")
        self.assertEqual(result["comparison"]["method_basis"], "unavailable")
        self.assertEqual(result["comparison"]["disclosed_method"], "unknown")
        self.assertEqual(result["comparison"]["method_label"], "待确认")
        self.assertIsNone(result["comparison"]["computed_apr"])
        self.assertIsNone(result["comparison"]["gap_pp"])

        explicit_simple = calculate({**request, "quoted_method": "simple"})["comparison"]
        self.assertEqual(explicit_simple["method"], "simple")
        self.assertEqual(explicit_simple["method_basis"], "explicit")
        self.assertIsNone(explicit_simple["computed_apr"])

    def test_single_lump_simple_loan_is_not_reported_as_a_gap(self):
        # 1 万本金、36 期一次还 13000：单利精确 10%，口径未知时按单利推定即应判一致。
        request = periodic("10000", ["0"] * 35 + ["13000"], quoted_apr="0.10")
        result = calculate(request)
        self.assertRate(result["simple_apr"], 10.0, places=6)
        comparison = result["comparison"]
        self.assertEqual(comparison["method"], "simple")
        self.assertEqual(comparison["method_basis"], "assumed_simple")
        self.assertEqual(comparison["status"], "provisional")
        self.assertEqual(comparison["gap_pp"], "0")
        self.assertFalse(comparison["exceeds_tolerance"])

        # 同一份现金流若标注明显偏低，则按口径无关下界判定差异，且不夸大差额。
        bounded = calculate(periodic("10000", ["0"] * 35 + ["13000"], quoted_apr="0.06"))
        self.assertEqual(bounded["comparison"]["method_basis"], "method_invariant_bound")
        self.assertTrue(bounded["comparison"]["exceeds_tolerance"])
        self.assertGreater(Decimal(bounded["comparison"]["gap_pp"]), Decimal("2"))

        # 明示表写明单利时走显式分支，同样不得误报。
        explicit = calculate(periodic("10000", ["0"] * 35 + ["13000"],
                                      quoted_apr="0.10", quoted_method="simple"))
        self.assertEqual(explicit["comparison"]["method_basis"], "explicit")
        self.assertFalse(explicit["comparison"]["exceeds_tolerance"])

    def test_dated_xirr_uses_act_365(self):
        request = {
            "timing": "dated",
            "disbursements": [{"amount": "1000", "date": "2024-01-01"}],
            "repayments": [{"amount": "1080", "date": "2024-12-31"}],
            "quoted_method": "xirr",
        }
        result = calculate(request)
        self.assertRate(result["xirr_apr"], 8.0, places=5)
        self.assertIsNone(result["nominal_apr"])
        self.assertEqual(result["comparison"]["method_basis"], "explicit")
        self.assertEqual(result["comparison"]["disclosed_method"], "xirr")
        self.assertEqual(result["comparison"]["computed_apr"], result["xirr_apr"])

    def test_future_positive_disbursement_is_rejected(self):
        request = periodic("1000", ["500", "500"])
        request["repayments"] = [
            {"amount": "500", "period": 2}, {"amount": "500", "period": 3}
        ]
        request["disbursements"].append({"amount": "100", "period": 1})
        with self.assertRaisesRegex(CalculationError, "multi-root"):
            calculate(request)

    def test_missing_timing_coordinate_and_invalid_date_are_rejected(self):
        request = periodic("1000", ["1100"])
        del request["repayments"][0]["period"]
        with self.assertRaises(CalculationError) as caught:
            calculate(request)
        self.assertEqual(caught.exception.code, "INVALID_PERIOD")
        dated = {
            "timing": "dated", "disbursements": [{"amount": "1000", "date": "2024-02-30"}],
            "repayments": [{"amount": "1100", "date": "2025-01-01"}],
        }
        with self.assertRaises(CalculationError) as caught:
            calculate(dated)
        self.assertEqual(caught.exception.code, "INVALID_DATE")

    def test_no_root_for_non_outflow_schedule(self):
        request = periodic("1000", ["0"])
        with self.assertRaises(CalculationError) as caught:
            calculate(request)
        self.assertEqual(caught.exception.code, "NO_IRR_ROOT")

    def test_high_rate_expands_the_root_bracket(self):
        result = calculate(periodic("100", ["400"], periods_per_year=1))
        self.assertEqual(Decimal(result["nominal_apr"]), Decimal("3"))

    def test_periodic_data_does_not_claim_xirr(self):
        result = calculate(periodic("100", ["110"], quoted_method="xirr", quoted_apr="0.1"))
        self.assertEqual(result["comparison"]["method"], "xirr")
        self.assertEqual(result["comparison"]["method_basis"], "explicit")
        self.assertIsNone(result["comparison"]["computed_apr"])

    def test_nominal_threshold_ignores_only_solver_uncertainty(self):
        for payment in ["1100", "1130", "2000"]:
            with self.subTest(payment=payment):
                quoted = str((Decimal(payment) / Decimal("1000") - 1) - Decimal("0.005"))
                result = calculate(periodic("1000", [payment], periods_per_year=1,
                                            quoted_method="nominal", quoted_apr=quoted))
                self.assertEqual(result["comparison"]["method"], "nominal")
                self.assertEqual(result["comparison"]["method_basis"], "explicit")
                self.assertFalse(result["comparison"]["exceeds_tolerance"])

    def test_large_amounts_keep_small_fees_in_cashflows(self):
        amount = "12345678901234567890123456789012345678901234567890.12"
        request = periodic(amount, [amount], periods_per_year=1, fees=[{
            "name": "fee", "amount": "0.01", "period": 0, "included_in_cashflows": False,
        }])
        result = calculate(request)
        self.assertEqual(result["cashflows"][0]["amount"], "12345678901234567890123456789012345678901234567890.11")


if __name__ == "__main__":
    unittest.main()
