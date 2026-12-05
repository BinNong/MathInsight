import pytest

from app.services.manim_security import ensure_code_safe, CodeSecurityError


class TestManimSecurity:
    """Manim 代码 AST 安全分析测试"""

    def test_safe_manim_code(self):
        code = """from manim import *

class GeneratedScene(Scene):
    def construct(self):
        circle = Circle()
        self.play(Create(circle))
"""
        ensure_code_safe(code)  # should not raise

    def test_safe_math_numpy_import(self):
        code = """from manim import *
import math
import numpy as np

class GeneratedScene(Scene):
    def construct(self):
        val = math.sin(np.pi / 2)
        self.add(Text(str(val)))
"""
        ensure_code_safe(code)

    def test_import_os_blocked(self):
        code = """from manim import *
import os

class GeneratedScene(Scene):
    def construct(self):
        pass
"""
        with pytest.raises(CodeSecurityError) as exc_info:
            ensure_code_safe(code)
        assert "os" in str(exc_info.value)

    def test_import_subprocess_blocked(self):
        code = """from manim import *
from subprocess import run

class GeneratedScene(Scene):
    def construct(self):
        pass
"""
        with pytest.raises(CodeSecurityError) as exc_info:
            ensure_code_safe(code)
        assert "subprocess" in str(exc_info.value)

    def test_multiline_import_blocked(self):
        code = """from manim import *
import \\
    os

class GeneratedScene(Scene):
    def construct(self):
        pass
"""
        with pytest.raises(CodeSecurityError) as exc_info:
            ensure_code_safe(code)
        assert "os" in str(exc_info.value)

    def test_eval_blocked(self):
        code = """from manim import *

class GeneratedScene(Scene):
    def construct(self):
        x = eval("1+1")
"""
        with pytest.raises(CodeSecurityError) as exc_info:
            ensure_code_safe(code)
        assert "eval" in str(exc_info.value)

    def test_exec_blocked(self):
        code = """from manim import *

class GeneratedScene(Scene):
    def construct(self):
        exec("print(1)")
"""
        with pytest.raises(CodeSecurityError) as exc_info:
            ensure_code_safe(code)
        assert "exec" in str(exc_info.value)

    def test_open_blocked(self):
        code = """from manim import *

class GeneratedScene(Scene):
    def construct(self):
        f = open("/etc/passwd")
"""
        with pytest.raises(CodeSecurityError) as exc_info:
            ensure_code_safe(code)
        assert "open" in str(exc_info.value)

    def test_os_system_attribute_blocked(self):
        code = """from manim import *
import os

class GeneratedScene(Scene):
    def construct(self):
        os.system("ls")
"""
        with pytest.raises(CodeSecurityError) as exc_info:
            ensure_code_safe(code)
        assert "os" in str(exc_info.value) or "system" in str(exc_info.value)

    def test_builtins_eval_blocked(self):
        code = """from manim import *

class GeneratedScene(Scene):
    def construct(self):
        __builtins__["eval"]("1+1")
"""
        with pytest.raises(CodeSecurityError) as exc_info:
            ensure_code_safe(code)
        assert "dunder" in str(exc_info.value) or "eval" in str(exc_info.value)

    def test_unknown_module_blocked(self):
        code = """from manim import *
import requests

class GeneratedScene(Scene):
    def construct(self):
        pass
"""
        with pytest.raises(CodeSecurityError) as exc_info:
            ensure_code_safe(code)
        assert "requests" in str(exc_info.value)


class TestNumpyEscapeVectors:
    """白名单允许 import numpy，但 numpy 的文件/动态库/进程接口必须单独拦截。

    这些向量此前全部放行，可读取 secret_key、改写数据库甚至执行命令。
    """

    @pytest.mark.parametrize("code,keyword", [
        ('import numpy\nnumpy.loadtxt("/app/data/secret_key")', "loadtxt"),
        ('import numpy as np\nnp.load("/app/data/secret_key")', "load"),
        ('import numpy\nnumpy.memmap("/app/data/mathinsight.db", mode="r+")', "memmap"),
        ('import numpy as np\nnp.save("/app/data/x", [1])', "save"),
        ('import numpy\nnumpy.ctypeslib.load_library("libc.so.6").execl("/bin/sh", "sh", "-c", "id")', "execl"),
        ('from numpy import loadtxt\nloadtxt("/etc/passwd")', "loadtxt"),
        ('import numpy.ctypeslib', "ctypeslib"),
        ('import numpy as np\ngetattr(np, "loadtxt")("/etc/passwd")', "getattr"),
        ('import numpy as np\nnp.__class__.__bases__[0].__subclasses__()', "__subclasses__"),
        ('def f(): pass\nvars(f)', "vars"),
    ])
    def test_numpy_escape_blocked(self, code, keyword):
        with pytest.raises(CodeSecurityError) as exc_info:
            ensure_code_safe(code)
        assert keyword in str(exc_info.value)

    def test_super_init_still_allowed(self):
        """super().__init__() 是自定义场景的常见写法，不能误拦。"""
        code = """from manim import *

class GeneratedScene(Scene):
    def __init__(self, **kwargs):
        super().__init__(**kwargs)

    def construct(self):
        self.wait()
"""
        ensure_code_safe(code)
