"""数值积分收敛：精确值不可得时不得伪造零误差。"""
import pytest
import scipy.integrate

from app.services.calculus_service import CalculusService


class TestNumericalIntegrationConvergence:
    def test_errors_are_none_when_exact_value_unavailable(self, monkeypatch):
        """符号积分与 quad 回退都失败时，误差必须是 None。

        写成 0 会让收敛图画出一条「完美收敛」的假曲线，属于教学错误。
        """
        def boom(*args, **kwargs):
            raise RuntimeError("quad unavailable")

        monkeypatch.setattr(scipy.integrate, "quad", boom)

        # exp(x**3) 无初等原函数，sympy 返回未求值积分（is_real 为 None），会走 quad 回退
        result = CalculusService.numerical_integration_convergence(
            func_str="exp(x**3)", a=0.0, b=1.0, n_values=[4, 8]
        )

        assert result['exact_value'] is None
        for method in result['methods'].values():
            for entry in method['errors']:
                assert entry['error'] is None

    def test_errors_are_numeric_when_exact_value_available(self):
        result = CalculusService.numerical_integration_convergence(
            func_str="x**2", a=0.0, b=1.0, n_values=[4, 8]
        )

        assert result['exact_value'] is not None
        for method in result['methods'].values():
            for entry in method['errors']:
                assert isinstance(entry['error'], float)
