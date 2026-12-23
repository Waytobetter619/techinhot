"""Operator-only reproduction. Download the pinned module separately and review it first."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import statistics
import subprocess
import sys
import tempfile
import time

COMMIT = "9a1e09c07d468109cbe60a1b87d5036034a79d10"
HASH = "4e75adf19baea4079927aa1b6a96e709380e0b594db60c97156053d2816cdc19"
# Public publication counts by UTC day, 2026-12-15..22. Used as test
# weights only, not the authors' benchmark or their model parameters.
WEIGHTS = [108, 88, 102, 90, 31, 30, 88, 83]
SEEDS = [11, 29, 41, 67, 89]


def digest(content):
    return hashlib.sha256(content).hexdigest()


def execute():
    import resource
    resource.setrlimit(resource.RLIMIT_CPU, (40, 45))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    import torch
    torch.set_num_threads(1)
    torch.set_default_dtype(torch.float64)
    code = Path("manifold.py").read_bytes()
    if digest(code) != HASH or torch.__version__.split("+")[0] != "2.8.0":
        raise RuntimeError("Unexpected experiment input")
    import torch.fx.experimental.symbolic_shapes
    if sys.platform == "darwin":
        # Load the trusted CPU runtime before locking down the interpreter.
        import ctypes
        lib = ctypes.CDLL("/usr/lib/libsandbox.dylib")
        err = ctypes.c_char_p()
        policy = b'(version 1)(deny default)(allow sysctl-read)(allow file-read* (subpath "/System") (subpath "/usr/lib"))'
        if lib.sandbox_init(policy, 0, ctypes.byref(err)) != 0:
            raise RuntimeError(err.value)
    elif not Path("/.dockerenv").exists():
        raise RuntimeError("Use the sandbox runner")
    module = {}
    exec(compile(code, "manifold.py", "exec"), module)
    c = torch.tensor([1., 2., 3., 4.])
    trials = []
    for seed in SEEDS:
        torch.random.default_generator.manual_seed(seed)
        for scale in [1, 4]:
            w = torch.tensor(WEIGHTS, dtype=torch.float64).repeat(scale)
            x = torch.randn(len(w), len(c), requires_grad=True)
            def budget():
                return (torch.softmax(x, dim=-1) @ c * w).sum()
            ref, = torch.autograd.grad(budget(), x)
            n = module["budget_normal"](x, c, w)
            x.grad = torch.randn_like(x)
            raw = abs((x.grad * ref).sum().item())
            start = time.perf_counter_ns()
            module["project_gradient"](x, c, w)
            projection = abs((x.grad * ref).sum().item())
            target = 2.1 * sum(WEIGHTS) * scale
            before = abs(budget().item() - target)
            module["retraction"](x, c, target, w, tol=1e-7)
            elapsed = (time.perf_counter_ns() - start) / 1e6
            trials.append(dict(seed=seed, groups=len(w), normal=(n-ref).abs().max().item(),
                               raw=raw, tangent=projection, before=before, residual=abs(budget().item()-target),
                               elapsedMs=elapsed))
    print(json.dumps(dict(torch=torch.__version__, trials=trials), allow_nan=False))


def run(path, image):
    code = path.read_bytes()
    if digest(code) != HASH:
        raise SystemExit("Unreviewed source hash")
    script = Path(__file__).read_bytes()
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp).resolve()
        (root / "manifold.py").write_bytes(code)
        (root / "test.py").write_bytes(script)
        if image:
            import re
            if not re.fullmatch(r"[a-z0-9./:_-]+@sha256:[a-f0-9]{64}", image) or image.startswith("-"):
                raise SystemExit("Provide a locally prepared image pinned by digest")
            command = ["docker", "run", "--rm", "--pull=never", "--network=none", "--read-only",
                       "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user=65534:65534",
                       "--memory=768m", "--cpus=1", "--pids-limit=32", "-v", str(root)+":/case:ro",
                       "--workdir=/case", "--entrypoint=python", image, "-IB", "test.py", "--inside"]
            root.chmod(0o755)
            for f in root.iterdir():
                f.chmod(0o444)
        elif sys.platform == "darwin":
            command = [sys.executable, "-IB", str(root/"test.py"), "--inside"]
        else:
            raise SystemExit("An offline Docker image is required")
        env = dict(PATH="/usr/bin:/bin:/usr/local/bin", HOME="/nonexistent", OMP_NUM_THREADS="1",
                   MKL_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1", PYTHONDONTWRITEBYTECODE="1")
        result = subprocess.run(command, env=env, cwd=root, timeout=65, capture_output=True, text=True)
        if result.returncode:
            raise SystemExit(result.stderr[-1200:] or str(result.returncode))
        output = json.loads(result.stdout)
    values = output["trials"]
    if len(values) != 10:
        raise SystemExit("Incomplete trials")
    passed = all(0 <= v["residual"] < 1e-6 and 0 <= v["tangent"] < 1e-8 and
                 0 <= v["normal"] < 1e-9 and v["before"] > 1e-6 for v in values)
    output.update(repo="ist-daslab/rco", commit=COMMIT, file="src/manifold.py", sha256=HASH,
                  runner=digest(script), weights=WEIGHTS, machine=platform.machine(), python=sys.version.split()[0],
                  isolation=image or "macOS sandbox", medianMs=statistics.median(v["elapsedMs"] for v in values),
                  passed=passed)
    print(json.dumps(output, indent=2, allow_nan=False))
    return 0 if passed else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--inside", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--reviewed", type=Path)
    parser.add_argument("--image")
    args = parser.parse_args()
    if args.inside:
        execute()
    elif args.reviewed:
        sys.exit(run(args.reviewed, args.image))
    else:
        parser.error("Supply --reviewed with the reviewed module path")
