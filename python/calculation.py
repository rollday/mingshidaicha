"""Precision cash-flow calculations for conventional lending schedules."""

from __future__ import annotations

import re
from datetime import date
from decimal import Decimal, InvalidOperation, localcontext
from typing import Any


class CalculationError(Exception):
    def __init__(self, code: str, message: str, details: Any = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = details


_DECIMAL_RE = re.compile(r"^\d+(?:\.\d+)?$")
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
ZERO = Decimal(0)
ONE = Decimal(1)


def _decimal(value: Any, field: str, *, nonnegative: bool = False) -> Decimal:
    if not isinstance(value, str) or len(value) > 80 or not _DECIMAL_RE.fullmatch(value):
        raise CalculationError("INVALID_NUMBER", f"{field} must be a decimal string")
    try:
        number = Decimal(value.strip())
    except InvalidOperation as exc:
        raise CalculationError("INVALID_NUMBER", f"{field} is not a valid decimal") from exc
    if not number.is_finite():
        raise CalculationError("INVALID_NUMBER", f"{field} must be finite")
    if nonnegative and number < ZERO:
        raise CalculationError("INVALID_NUMBER", f"{field} must be non-negative")
    return number


def _int(value: Any, field: str, *, minimum: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise CalculationError("INVALID_PERIOD", f"{field} must be an integer >= {minimum}")
    return value


def _iso_date(value: Any, field: str) -> date:
    if not isinstance(value, str) or not _DATE_RE.fullmatch(value):
        raise CalculationError("INVALID_DATE", f"{field} must use YYYY-MM-DD")
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise CalculationError("INVALID_DATE", f"{field} is not a valid calendar date") from exc


def _fmt(value: Decimal) -> str:
    if value == ZERO:
        return "0"
    rendered = format(value, "f")
    if "." in rendered:
        rendered = rendered.rstrip("0").rstrip(".")
    return rendered


def _root(cashflows: list[tuple[int | date, Decimal]], timing: str, periods_per_year: int) -> Decimal:
    first_at, first_amount = cashflows[0]
    if first_amount <= ZERO or len(cashflows) < 2:
        raise CalculationError("NO_IRR_ROOT", "Cash flows must begin with a positive receipt and include an outflow")
    if timing == "periodic":
        offsets = [(int(at) - int(first_at), amount) for at, amount in cashflows]
    else:
        offsets = [((at - first_at).days, amount) for at, amount in cashflows]  # type: ignore[operator]

    with localcontext() as ctx:
        ctx.prec = 60

        def npv(rate: Decimal) -> Decimal:
            total = ZERO
            for offset, amount in offsets:
                exponent = (Decimal(offset) / Decimal(365) if timing == "dated"
                            else Decimal(offset))
                try:
                    total += amount / ((ONE + rate) ** exponent)
                except (InvalidOperation, OverflowError, ZeroDivisionError):
                    raise CalculationError("NO_IRR_ROOT", "Could not evaluate the cash-flow equation")
            return total

        low = Decimal("-0.999999999999999999999999999999999999")
        high = ONE
        f_low = npv(low)
        f_high = npv(high)
        while f_high < ZERO and high < Decimal("1e100"):
            high = high * 2 + ONE
            f_high = npv(high)
        if f_low == ZERO:
            return low
        if f_high == ZERO:
            return high
        if (f_low > ZERO) == (f_high > ZERO):
            raise CalculationError("NO_IRR_ROOT", "No IRR root was found in the supported rate range")
        for _ in range(500):
            mid = (low + high) / 2
            f_mid = npv(mid)
            if f_mid == ZERO:
                return mid
            if (f_mid > ZERO) == (f_low > ZERO):
                low, f_low = mid, f_mid
            else:
                high = mid
            if high - low < Decimal("1e-45") * max(ONE, abs(mid)):
                break
        return (low + high) / 2


def _build_cashflows(payload: dict[str, Any], timing: str, periods_per_year: int) -> list[tuple[int | date, Decimal]]:
    if timing not in ("periodic", "dated"):
        raise CalculationError("INVALID_TIMING", "timing must be 'periodic' or 'dated'")
    buckets: dict[int | date, Decimal] = {}

    def add(items: Any, field: str, sign: int, *, fee: bool = False) -> None:
        if not isinstance(items, list):
            raise CalculationError("INVALID_INPUT", f"{field} must be an array")
        for index, item in enumerate(items):
            label = f"{field}[{index}]"
            if not isinstance(item, dict):
                raise CalculationError("INVALID_INPUT", f"{label} must be an object")
            amount = _decimal(item.get("amount"), f"{label}.amount", nonnegative=True)
            if fee:
                if not isinstance(item.get("name"), str) or not item["name"].strip():
                    raise CalculationError("INVALID_INPUT", f"{label}.name must be a non-empty string")
                included = item.get("included_in_cashflows")
                if not isinstance(included, bool):
                    raise CalculationError("INVALID_INPUT", f"{label}.included_in_cashflows must be boolean")
            if timing == "periodic":
                if "period" not in item:
                    raise CalculationError("INVALID_PERIOD", f"{label}.period is required for periodic timing")
                at: int | date = _int(item["period"], f"{label}.period")
            else:
                if "date" not in item:
                    raise CalculationError("INVALID_DATE", f"{label}.date is required for dated timing")
                at = _iso_date(item["date"], f"{label}.date")
            if fee and included:
                continue
            buckets[at] = buckets.get(at, ZERO) + amount * sign

    add(payload.get("disbursements"), "disbursements", 1)
    add(payload.get("repayments"), "repayments", -1)
    if "fees" in payload:
        add(payload["fees"], "fees", -1, fee=True)
    cashflows = sorted(((at, amount) for at, amount in buckets.items() if amount != ZERO), key=lambda x: x[0])
    if len(cashflows) < 2:
        raise CalculationError("NO_IRR_ROOT", "At least two non-zero net cash-flow times are required")
    if cashflows[0][1] <= ZERO:
        raise CalculationError("UNSUPPORTED_CASHFLOW", "The earliest net cash flow must be a positive disbursement")
    if any(amount > ZERO for _, amount in cashflows[1:]):
        raise CalculationError("UNSUPPORTED_CASHFLOW", "Future positive disbursements create a potentially multi-root IRR")
    if timing == "periodic" and any(int(cashflows[i][0]) >= int(cashflows[i + 1][0]) for i in range(len(cashflows) - 1)):
        raise CalculationError("INVALID_PERIOD", "Cash-flow periods must be strictly increasing after combining equal times")
    if timing == "dated" and any(cashflows[i][0] >= cashflows[i + 1][0] for i in range(len(cashflows) - 1)):
        raise CalculationError("INVALID_DATE", "Cash-flow dates must be strictly increasing after combining equal times")
    return cashflows


def _periodic_simple(cashflows: list[tuple[int | date, Decimal]], periods_per_year: int) -> Decimal | None:
    first_period, receipt = cashflows[0]
    last_period, final_payment = cashflows[-1]
    if len(cashflows) > 2:
        first_due, interest_payment = cashflows[1]
        interval = int(first_due) - int(first_period)
        # Fixed interest installments with principal repaid in full at maturity.
        if final_payment != interest_payment - receipt or any(
            int(period) != int(first_period) + index * interval or
            (index < len(cashflows) - 1 and amount != interest_payment)
            for index, (period, amount) in enumerate(cashflows[1:], 1)
        ):
            return None
    years = Decimal(int(last_period) - int(first_period)) / Decimal(periods_per_year)
    cost = -sum((amount for _, amount in cashflows), ZERO)
    return cost / receipt / years


def build_comparison(quoted_raw: Any, tolerance_raw: Any, candidates: dict[str, str | None],
                     disclosed_method: str, cashflow_count: int) -> dict[str, Any]:
    """Compare the disclosed rate with every convention we can compute.
    Shared by calculate() and by the dated schedule, which learns xirr only
    after the periodic pass, and must then redo the bound decision."""
    quoted = _decimal(quoted_raw, "quoted_apr") if quoted_raw is not None else None
    tolerance = _decimal(tolerance_raw, "comparison_tolerance_pp", nonnegative=True)
    method = "simple" if disclosed_method == "unknown" else disclosed_method
    # 本次实际算出来的口径，展示与判定只说这些，不写成“四种口径都算了”。
    evaluated_methods = [key for key in ("nominal", "effective", "simple", "xirr")
                         if candidates.get(key) is not None]
    if disclosed_method == "unknown":
        # 口径未知时先做“口径无关下界”：只要最保守的一端仍与标注超出容差，
        # 差异结论就不依赖口径选择；取离标注最近的一端，绝不夸大差额。
        # 单利也是明示表常见口径，漏掉它会把合规的单利贷款误报成差异。
        invariant = [(key, Decimal(value)) for key in ("nominal", "effective", "simple", "xirr")
                     if (value := candidates.get(key)) is not None]
        bound: tuple[str, Decimal] | None = None
        # 只有真的算出至少两种口径，[最保守, 最宽松] 区间才成立；单一口径（如只算出 xirr）
        # 不能冒充“口径无关”，否则会把唯一数值说成无论哪种口径都超出容差。
        if quoted is not None and len(invariant) >= 2:
            lowest = min(value for _, value in invariant)
            highest = max(value for _, value in invariant)
            margin = tolerance + Decimal("1e-38")
            if (lowest - quoted) * 100 > margin or (quoted - highest) * 100 > margin:
                bound = min(invariant, key=lambda item: abs(item[1] - quoted))
        if bound is not None:
            method = bound[0]
            method_basis = "method_invariant_bound"
        else:
            # The existing fallback only applies to a single maturity payment.
            method_basis = "assumed_simple" if cashflow_count == 2 and candidates.get("simple") is not None else "unavailable"
    else:
        method_basis = "explicit"
    computed = candidates.get(method) if method_basis != "unavailable" else None
    computed_decimal = Decimal(computed) if computed is not None else None
    gap = (computed_decimal - quoted) * 100 if computed_decimal is not None and quoted is not None else None
    if quoted is None:
        reason = "missing_disclosed_apr"
    elif method_basis == "unavailable":
        reason = "unconfirmed_disclosed_method"
    elif computed is None:
        reason = "unsupported_cashflow_for_method"
    else:
        reason = None
    comparison: dict[str, Any] = {
        "method": method,
        "method_basis": method_basis,
        "disclosed_method": disclosed_method,
        "status": "unavailable" if reason else "provisional" if method_basis == "assumed_simple" else "complete",
        "unavailable_reason": reason,
        "quoted_apr": quoted_raw,
        "computed_apr": computed,
        "gap_pp": _fmt(gap) if gap is not None else None,
        # Account only for solver convergence uncertainty, not display rounding.
        "exceeds_tolerance": abs(gap) > tolerance + Decimal("1e-38") if gap is not None else None,
        "evaluated_methods": evaluated_methods,
    }
    if disclosed_method == "unknown":
        if method_basis == "assumed_simple":
            comparison["method_label"] = "按单利推定"
        elif method_basis == "method_invariant_bound":
            comparison["method_label"] = "口径无关下界"
        else:
            comparison["method_label"] = "待确认"
    return comparison


def _calculate(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise CalculationError("INVALID_INPUT", "payload must be an object")
    timing = payload.get("timing")
    if timing not in ("periodic", "dated"):
        raise CalculationError("INVALID_TIMING", "timing must be 'periodic' or 'dated'")
    periods_per_year = _int(payload.get("periods_per_year", 12), "periods_per_year", minimum=1)
    if timing == "dated" and "periods_per_year" in payload:
        # It is irrelevant for dated schedules, but malformed supplied values remain an input error.
        pass
    cashflows = _build_cashflows(payload, timing, periods_per_year)
    rate = _root(cashflows, timing, periods_per_year)

    result: dict[str, Any] = {"cashflows": []}
    for at, amount in cashflows:
        row = {"period": at, "amount": _fmt(amount)} if timing == "periodic" else {"date": at.isoformat(), "amount": _fmt(amount)}  # type: ignore[union-attr]
        result["cashflows"].append(row)

    if timing == "periodic":
        nominal = rate * periods_per_year
        with localcontext() as ctx:
            ctx.prec = 60
            effective = (ONE + rate) ** periods_per_year - ONE
        simple = _periodic_simple(cashflows, periods_per_year)
        result.update(period_rate=_fmt(rate), nominal_apr=_fmt(nominal), effective_apr=_fmt(effective),
                      simple_apr=_fmt(simple) if simple is not None else None, xirr_apr=None)
    else:
        result.update(period_rate=None, nominal_apr=None, effective_apr=None, simple_apr=None, xirr_apr=_fmt(rate))

    disclosed_method = payload.get("quoted_method", "unknown")
    if disclosed_method not in ("nominal", "effective", "simple", "xirr", "unknown"):
        raise CalculationError("INVALID_METHOD", "quoted_method must be nominal, effective, simple, xirr, or unknown")
    candidates = {
        "nominal": result["nominal_apr"],
        "effective": result["effective_apr"],
        "simple": result["simple_apr"],
        "xirr": result["xirr_apr"],
    }
    result["comparison"] = build_comparison(
        payload.get("quoted_apr"),
        payload.get("comparison_tolerance_pp", "0.5"),
        candidates,
        disclosed_method,
        len(cashflows),
    )
    return result


def calculate(payload: Any) -> dict[str, Any]:
    # Include aggregation, annualization and threshold comparison in the precision scope.
    with localcontext() as ctx:
        ctx.prec = 80
        return _calculate(payload)
